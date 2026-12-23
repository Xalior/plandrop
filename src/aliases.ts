import { readdir, readlink, stat, symlink, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Mutex } from './mutex';

// One DNS label: lowercase letters, digits and inner hyphens, 63 chars at most.
const ALIAS_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Serialises alias edits in-process: taking over a dead alias is an unlink
 * then a symlink, and a second request between the two could lose its link.
 */
const lock = new Mutex();

export type AddAliasResult = 'added' | 'exists' | 'taken';

export function isAliasName(name: string): boolean {
  return ALIAS_PATTERN.test(name);
}

/**
 * The host label an alias points at, or undefined when `name` is absent or is
 * not a symlink. A trailing slash is dropped, so links made by hand with
 * `ln -s <label>/ <alias>` match their host.
 */
async function aliasTarget(hostsDir: string, name: string): Promise<string | undefined> {
  try {
    return (await readlink(join(hostsDir, name))).replace(/\/+$/, '');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // EINVAL: the path exists but is not a symlink.
    if (code === 'ENOENT' || code === 'EINVAL') {
      return undefined;
    }
    throw error;
  }
}

/** Every alias of `host`, sorted. */
export async function listAliases(hostsDir: string, host: string): Promise<string[]> {
  const entries = await readdir(hostsDir, { withFileTypes: true });
  const aliases: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() && (await aliasTarget(hostsDir, entry.name)) === host) {
      aliases.push(entry.name);
    }
  }
  return aliases.sort();
}

/**
 * Point `alias` at `host` with a relative symlink beside the host directories,
 * which Apache's VirtualDocumentRoot follows. A name in use by another host is
 * 'taken'; an alias with a target that is gone is free to claim.
 */
export function addAlias(hostsDir: string, host: string, alias: string): Promise<AddAliasResult> {
  return lock.run(async () => {
    const path = join(hostsDir, alias);
    const target = await aliasTarget(hostsDir, alias);
    if (target === host) {
      return 'exists';
    }
    if (target !== undefined && !(await resolves(path))) {
      await unlink(path);
    }
    try {
      await symlink(host, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        return 'taken';
      }
      throw error;
    }
    return 'added';
  });
}

/** Remove `alias` if it belongs to `host`. Resolves true if it was removed. */
export function removeAlias(hostsDir: string, host: string, alias: string): Promise<boolean> {
  return lock.run(async () => {
    if ((await aliasTarget(hostsDir, alias)) !== host) {
      return false;
    }
    await unlink(join(hostsDir, alias));
    return true;
  });
}

/** Remove every alias of `host`. */
export async function removeAllAliases(hostsDir: string, host: string): Promise<void> {
  for (const alias of await listAliases(hostsDir, host)) {
    await removeAlias(hostsDir, host, alias);
  }
}

async function resolves(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}
