import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadContext } from '../src/context';
import { writeDotfile } from '../src/dotfile';

const HOST = 'aaaaaaaaaaaaaaaa';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'plandrop-ctx-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('shareLabel', () => {
  const base = { domain: 'https://plandrop.example.com', host: HOST, passphrase: 'p' };

  it('is the host without an alias, and the alias with one', () => {
    writeDotfile(dir, base);
    expect(loadContext(dir, undefined).shareLabel).toBe(HOST);
    writeDotfile(dir, { ...base, alias: 'docs' });
    expect(loadContext(dir, undefined)).toMatchObject({ host: HOST, shareLabel: 'docs' });
  });

  it('ignores the alias when a hash override names another host', () => {
    writeDotfile(dir, { ...base, alias: 'docs' });
    expect(loadContext(dir, 'bbbbbbbbbbbbbbbb').shareLabel).toBe('bbbbbbbbbbbbbbbb');
  });
});
