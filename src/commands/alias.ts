import { loadContext, type ClientContext } from '../context';
import { mergeDotfileConfig } from '../dotfile';
import { controlUrl, hostUrl, timedFetch } from '../endpoint';
import { printCommandHelp, usageLine, wantsHelp } from '../usage';
import type { Dispatch } from '../dispatch';
import type { AliasesResponse, ApiError } from '../types';

export async function run(dispatch: Dispatch): Promise<number> {
  if (wantsHelp(dispatch.params)) {
    printCommandHelp('alias');
    return 0;
  }

  const remove = dispatch.params.some(isDeleteFlag);
  const names = dispatch.params.filter((param) => !isDeleteFlag(param));
  const [name] = names;
  if (names.length > 1 || name?.startsWith('-') === true || (remove && name === undefined)) {
    process.stderr.write(`${usageLine('alias')}\n`);
    return 2;
  }

  try {
    const ctx = loadContext(process.cwd(), dispatch.hashOverride);
    if (name === undefined) {
      await list(ctx);
    } else if (remove) {
      await request(ctx, 'DELETE', name);
      forget(ctx, (alias) => alias === name);
      process.stdout.write(`alias removed: ${name}\n`);
    } else {
      await request(ctx, 'PUT', name);
      if (ctx.host === ctx.dotfile.host) {
        mergeDotfileConfig(ctx.dotfileDir, { alias: name });
      }
      process.stdout.write(`${hostUrl(ctx.base, name)}\n`);
    }
    return 0;
  } catch (error) {
    process.stderr.write(`alias failed: ${(error as Error).message}\n`);
    return 1;
  }
}

function isDeleteFlag(param: string): boolean {
  return param === '-d' || param === '--delete';
}

/** Drop the alias recorded in `.plandrop` when it matches, so `upload` stops linking to it. */
function forget(ctx: ClientContext, matches: (alias: string) => boolean): void {
  const { alias, host } = ctx.dotfile;
  if (ctx.host === host && alias !== undefined && matches(alias)) {
    mergeDotfileConfig(ctx.dotfileDir, { alias: undefined });
  }
}

async function list(ctx: ClientContext): Promise<void> {
  const res = await request(ctx, 'GET');
  const { aliases } = (await res.json()) as Partial<AliasesResponse>;
  if (!Array.isArray(aliases)) {
    throw new Error('unexpected response from control plane');
  }
  // The recorded alias may have been removed from another copy of `.plandrop`.
  forget(ctx, (alias) => !aliases.includes(alias));
  if (aliases.length === 0) {
    process.stdout.write('no aliases\n');
    return;
  }
  process.stdout.write(aliases.map((alias) => `${hostUrl(ctx.base, alias)}\n`).join(''));
}

/** Call the host's alias routes; any response but success throws its reason. */
async function request(ctx: ClientContext, method: string, name?: string): Promise<Response> {
  const suffix = name === undefined ? '' : `/${encodeURIComponent(name)}`;
  const credentials = Buffer.from(`${ctx.host}:${ctx.passphrase}`).toString('base64');
  const res = await timedFetch(controlUrl(ctx.base, `/api/hosts/${ctx.host}/aliases${suffix}`), {
    method,
    headers: { Authorization: `Basic ${credentials}` },
  });
  if (res.ok) {
    return res;
  }
  if (res.status === 401) {
    throw new Error('401 (wrong passphrase)');
  }
  const reason = await errorReason(res);
  if (reason !== undefined) {
    throw new Error(reason);
  }
  // The alias routes explain every 404 in JSON, so a bare one has no such route.
  throw new Error(
    res.status === 404
      ? 'this server does not support aliases; update it'
      : `control plane responded ${res.status}`,
  );
}

async function errorReason(res: Response): Promise<string | undefined> {
  try {
    const { error } = (await res.json()) as Partial<ApiError>;
    return typeof error === 'string' ? error : undefined;
  } catch {
    return undefined;
  }
}
