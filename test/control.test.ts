import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareSync } from 'bcryptjs';
import { describe, expect, inject, it } from 'vitest';
import { httpRequest, type HttpResult } from './helpers/http';

const { controlPort, apachePort, domain, dataDir, authFile } = inject('stack');

interface Created {
  host: string;
  passphrase: string;
}

async function create(): Promise<Created> {
  const res = await httpRequest({
    port: controlPort,
    method: 'POST',
    path: '/api/hosts',
    hostHeader: domain,
  });
  expect(res.status).toBe(201);
  return JSON.parse(res.body.toString()) as Created;
}

describe('control plane create', () => {
  it('mints a host + passphrase, makes the dir, and writes a verifiable entry', async () => {
    const { host, passphrase } = await create();

    expect(host).toMatch(/^[a-z2-7]{16}$/);
    expect(passphrase).toMatch(/^[A-Za-z0-9_-]{22}$/);

    expect(existsSync(join(dataDir, 'hosts', host, 'www'))).toBe(true);

    const entry = hostEntry(host);
    expect(entry).toBeDefined();
    const hash = entry?.slice(host.length + 1) ?? '';
    expect(hash.startsWith('$2b$')).toBe(true);
    expect(compareSync(passphrase, hash)).toBe(true);
  });

  it('yields distinct hosts on repeated create', async () => {
    const first = await create();
    const second = await create();
    expect(first.host).not.toBe(second.host);
  });

  it('end-to-end: the returned creds authorize a WebDAV PUT to Apache', async () => {
    const { host, passphrase } = await create();
    const put = await httpRequest({
      port: apachePort,
      method: 'PUT',
      path: '/index.html',
      hostHeader: `${host}.${domain}`,
      auth: { user: host, pass: passphrase },
      body: '<h1>end to end</h1>',
    });
    expect(put.status).toBe(201);
  });
});

function rotate(host: string, pass: string): Promise<HttpResult> {
  return httpRequest({
    port: controlPort,
    method: 'POST',
    path: `/api/hosts/${host}/rotate`,
    hostHeader: domain,
    auth: { user: host, pass },
  });
}

function remove(host: string, pass: string): Promise<HttpResult> {
  return httpRequest({
    port: controlPort,
    method: 'DELETE',
    path: `/api/hosts/${host}`,
    hostHeader: domain,
    auth: { user: host, pass },
  });
}

function davPut(host: string, pass: string): Promise<HttpResult> {
  return httpRequest({
    port: apachePort,
    method: 'PUT',
    path: '/index.html',
    hostHeader: `${host}.${domain}`,
    auth: { user: host, pass },
    body: '<h1>x</h1>',
  });
}

describe('control plane rotate', () => {
  it('issues a new passphrase; old WebDAV creds fail, new ones work (no reload)', async () => {
    const { host, passphrase: oldPass } = await create();

    const res = await rotate(host, oldPass);
    expect(res.status).toBe(200);
    const { passphrase: newPass } = JSON.parse(res.body.toString()) as { passphrase: string };
    expect(newPass).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newPass).not.toBe(oldPass);

    // Apache re-reads htpasswd per request: the new passphrase authorizes
    // immediately and the old one is rejected, with no container reload.
    expect((await davPut(host, oldPass)).status).toBe(401);
    expect((await davPut(host, newPass)).status).toBe(201);
  });

  it("rejects a wrong passphrase with 401 and leaves this host's entry unchanged", async () => {
    const { host, passphrase } = await create();
    // Scope to THIS host's line only: sibling test files mutate other entries
    // in the shared htpasswd concurrently, so whole-file byte-identity races.
    const before = hostEntry(host);
    expect(before).toBeDefined();
    const res = await rotate(host, 'not-the-passphrase');
    expect(res.status).toBe(401);
    expect(hostEntry(host)).toBe(before);
    // The real passphrase still works.
    expect(await verifyStillValid(host, passphrase)).toBe(true);
  });
});

describe('control plane remove', () => {
  it('deletes the host dir and entry on correct creds', async () => {
    const { host, passphrase } = await create();
    const res = await remove(host, passphrase);
    expect(res.status).toBe(204);
    expect(existsSync(join(dataDir, 'hosts', host))).toBe(false);
    expect(readFileSync(authFile, 'utf8').includes(`${host}:`)).toBe(false);
  });

  it('rejects wrong creds with 401 and removes nothing', async () => {
    const { host, passphrase } = await create();
    const res = await remove(host, 'not-the-passphrase');
    expect(res.status).toBe(401);
    expect(existsSync(join(dataDir, 'hosts', host, 'www'))).toBe(true);
    expect(readFileSync(authFile, 'utf8').includes(`${host}:`)).toBe(true);
    // Untouched: the real passphrase still authorizes.
    expect((await davPut(host, passphrase)).status).toBe(201);
  });
});

function aliasCall(method: string, creds: Created, alias?: string): Promise<HttpResult> {
  return httpRequest({
    port: controlPort,
    method,
    path: `/api/hosts/${creds.host}/aliases${alias === undefined ? '' : `/${alias}`}`,
    hostHeader: domain,
    auth: { user: creds.host, pass: creds.passphrase },
  });
}

function read(label: string): Promise<HttpResult> {
  return httpRequest({ port: apachePort, method: 'GET', path: '/', hostHeader: `${label}.${domain}` });
}

describe('control plane aliases', () => {
  it('serves the host content under the alias until it is removed', async () => {
    const creds = await create();
    await davPut(creds.host, creds.passphrase);

    expect((await aliasCall('PUT', creds, 'ctl-serve')).status).toBe(201);
    const served = await read('ctl-serve');
    expect(served.status).toBe(200);
    expect(served.body.toString()).toBe('<h1>x</h1>');
    const listed = await aliasCall('GET', creds);
    expect(JSON.parse(listed.body.toString())).toEqual({ aliases: ['ctl-serve'] });

    expect((await aliasCall('DELETE', creds, 'ctl-serve')).status).toBe(204);
    expect((await read('ctl-serve')).status).toBe(404);
    expect((await read(creds.host)).status).toBe(200);
  });

  it('refuses writes through an alias', async () => {
    const creds = await create();
    await aliasCall('PUT', creds, 'ctl-readonly');
    const put = await httpRequest({
      port: apachePort,
      method: 'PUT',
      path: '/index.html',
      hostHeader: `ctl-readonly.${domain}`,
      auth: { user: creds.host, pass: creds.passphrase },
      body: 'x',
    });
    expect(put.status).toBe(401);
  });

  it('refuses wrong creds, bad names, and names held by another host', async () => {
    const owner = await create();
    const other = await create();
    await aliasCall('PUT', owner, 'ctl-held');

    for (const method of ['GET', 'PUT', 'DELETE']) {
      const alias = method === 'GET' ? undefined : 'ctl-held';
      expect((await aliasCall(method, { ...owner, passphrase: 'wrong' }, alias)).status).toBe(401);
    }
    expect((await aliasCall('PUT', other, 'ctl-held')).status).toBe(409);
    expect((await aliasCall('PUT', other, owner.host)).status).toBe(409);
    expect((await aliasCall('DELETE', other, 'ctl-held')).status).toBe(404);
    expect((await aliasCall('PUT', other, '..%2Fescape')).status).toBe(400);
    const listed = await aliasCall('GET', owner);
    expect(JSON.parse(listed.body.toString())).toEqual({ aliases: ['ctl-held'] });
  });

  it('removes the aliases with the host', async () => {
    const creds = await create();
    await aliasCall('PUT', creds, 'ctl-swept');
    expect((await remove(creds.host, creds.passphrase)).status).toBe(204);
    expect(lstatSync(join(dataDir, 'hosts', 'ctl-swept'), { throwIfNoEntry: false })).toBeUndefined();
  });
});

/** The shared htpasswd line for one host, or undefined. Scopes assertions to a
 *  single tenant so they don't race sibling test files editing other entries. */
function hostEntry(host: string): string | undefined {
  return readFileSync(authFile, 'utf8')
    .split('\n')
    .find((line) => line.startsWith(`${host}:`));
}

async function verifyStillValid(host: string, pass: string): Promise<boolean> {
  return (await rotate(host, pass)).status === 200;
}
