import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createDemo } from '../src/demo.ts';

const server = createDemo({ delay: 1, maxRooms: 2 });
let base = '';
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

async function visit() {
  const cookie = (await fetch(`${base}/`)).headers.get('set-cookie')!.split(';')[0];
  const call = (path: string, body?: unknown, token = cookie.split('=')[1]) =>
    fetch(base + path, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, headers: { cookie, authorization: `Bearer ${token}` } });
  return { call, state: async () => (await call('/api/state')).json() as Promise<any> };
}

test('public demo: each visitor runs and controls only their own network', async () => {
  const [one, two] = [await visit(), await visit()];
  assert.equal((await one.call('/api/run', { name: 'teamwork' })).status, 200);
  while ((await one.state()).run.running) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await one.state()).run.report.success, true);
  assert.equal((await two.state()).agents.length, 0);
  assert.equal((await two.call('/api/run', { name: 'teamwork' }, 'wrong')).status, 401);
});

test('public demo: no cookie means no network, and the least recently used one makes room', async () => {
  assert.equal((await fetch(`${base}/api/state`)).status, 403);
  const [one, two, three] = [await visit(), await visit(), await visit()];
  await one.call('/api/run', { name: 'teamwork' });
  await two.state();
  await one.state();
  await three.state(); // Two is dropped, not one.
  assert.ok((await one.state()).run.name);
  await two.state();
  await three.state(); // Now one is dropped, even in the middle of a run.
  assert.equal((await one.state()).run.name, null);
});
