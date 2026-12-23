import { mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addAlias, isAliasName, listAliases, removeAlias, removeAllAliases } from '../src/aliases';
import { run as alias } from '../src/commands/alias';

const HOST = 'aaaaaaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbbbbbb';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'plandrop-alias-'));
  mkdirSync(join(dir, HOST, 'www'), { recursive: true });
  mkdirSync(join(dir, OTHER, 'www'), { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('isAliasName', () => {
  it.each(['a', 'pi-mame', 'w4fw', 'a'.repeat(63)])('accepts %s', (name) => {
    expect(isAliasName(name)).toBe(true);
  });

  it.each(['', '-a', 'a-', 'A', 'a.b', 'a_b', '../a', 'a\n', 'a'.repeat(64)])(
    'rejects %j',
    (name) => {
      expect(isAliasName(name)).toBe(false);
    },
  );
});

describe('alias storage', () => {
  it('stores a relative symlink, and adding it again changes nothing', async () => {
    expect(await addAlias(dir, HOST, 'docs')).toBe('added');
    expect(readlinkSync(join(dir, 'docs'))).toBe(HOST);
    expect(await addAlias(dir, HOST, 'docs')).toBe('exists');
  });

  it('lists and removes a link made by hand with a trailing slash', async () => {
    symlinkSync(`${HOST}/`, join(dir, 'manual'));
    expect(await listAliases(dir, HOST)).toEqual(['manual']);
    expect(await removeAlias(dir, HOST, 'manual')).toBe(true);
    expect(await listAliases(dir, HOST)).toEqual([]);
  });

  it('refuses a live name, and claims one with a target that is gone', async () => {
    await addAlias(dir, OTHER, 'docs');
    expect(await addAlias(dir, HOST, 'docs')).toBe('taken');
    expect(await addAlias(dir, HOST, OTHER)).toBe('taken');

    rmSync(join(dir, OTHER), { recursive: true });
    expect(await addAlias(dir, HOST, 'docs')).toBe('added');
    expect(readlinkSync(join(dir, 'docs'))).toBe(HOST);
  });

  it("removes only the host's own aliases", async () => {
    await addAlias(dir, HOST, 'one');
    await addAlias(dir, HOST, 'two');
    await addAlias(dir, OTHER, 'three');
    expect(await removeAlias(dir, HOST, 'three')).toBe(false);
    expect(await removeAlias(dir, HOST, OTHER)).toBe(false);

    await removeAllAliases(dir, HOST);
    expect(await listAliases(dir, HOST)).toEqual([]);
    expect(await listAliases(dir, OTHER)).toEqual(['three']);
  });
});

describe('alias arguments', () => {
  it.each([[['-d']], [['--frobnic']], [['one', 'two']]])('rejects %j with usage', async (params) => {
    const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const code = await alias({ command: 'alias', hashOverride: undefined, params });
    const written = err.mock.calls.map((call) => String(call[0])).join('');
    err.mockRestore();
    expect(code).toBe(2);
    expect(written).toContain('usage: plandrop alias');
  });
});
