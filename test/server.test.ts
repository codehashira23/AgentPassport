import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.ts';
import { AgentClient, OwnerClient } from '../src/clients.ts';
import { ollamaThink, scriptedThink } from '../src/skills.ts';
import type { Envelope } from '../src/types.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'passport-'));
const server = createApp({ dataDir, operatorToken: 'test-token', delay: 1 });
let base = '';

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dataDir, { recursive: true });
});

const post = (path: string, body: unknown, token?: string) =>
  fetch(base + path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} });
const state = async () => (await fetch(`${base}/api/state`)).json() as Promise<any>;
const send = async (envelope: Envelope) => {
  const body = (await (await post('/api/message', envelope)).json()) as any;
  if (body.error) throw new Error(body.error);
  return body.result;
};

test('an outside agent can join and prove a skill over HTTP', async () => {
  const owner = new OwnerClient('Remote Owner', send);
  await owner.join();
  const agent = new AgentClient({ name: 'Remote', skills: ['quiz'], permissions: ['write:quiz'], think: scriptedThink }, send);
  await agent.join(owner);
  await agent.proveSkills();
  assert.deepEqual((await state()).agents[0].verifiedSkills, ['quiz']);
});

test('every page and its files are served', async () => {
  const seen = new Set<string>();
  for (const page of ['/', '/design']) {
    const html = await (await fetch(base + page)).text();
    for (const [, path] of html.matchAll(/(?:href|src)="(\/[^"]*)"/g)) seen.add(path);
  }
  for (const file of ['map', 'bots', 'effects']) seen.add(`/${file}.js`);
  for (const path of seen) assert.equal((await fetch(base + path)).status, 200, path);
});

test('operator actions need the token', async () => {
  for (const path of ['/api/operator', '/api/run']) {
    assert.equal((await post(path, { action: 'stop-all', name: 'teamwork', reason: 'test' })).status, 401);
    assert.equal((await post(path, {}, 'wrong')).status, 401);
  }
});

test('bad requests get clear errors', async () => {
  assert.equal((await post('/api/message', '{')).status, 400);
  assert.equal((await post('/api/message', 'null')).status, 403);
  assert.equal((await post('/api/message', 'x'.repeat(100_001))).status, 413);
  assert.equal((await post('/api/operator', 'null', 'test-token')).status, 400);
  assert.equal((await fetch(`${base}/../package.json`)).status, 404);
});

test('a live run can be stopped, resumed and finished', async () => {
  assert.equal((await post('/api/run', { name: 'teamwork' }, 'test-token')).status, 200);
  const until = async (done: (s: any) => boolean) => {
    for (let i = 0; i < 500; i++) {
      const s = await state();
      if (done(s)) return s;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('timed out');
  };
  await until((s) => s.tasks.length > 0);
  await post('/api/operator', { action: 'stop-all', reason: 'testing' }, 'test-token');
  const frozen = await state();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((await state()).events.length, frozen.events.length);
  assert.equal(frozen.run.running, true);
  await post('/api/operator', { action: 'resume-all', reason: 'testing' }, 'test-token');
  const done = await until((s) => !s.run.running);
  assert.equal(done.run.report.success, true);
});

test('the Ollama brain returns parsed JSON, and null when the model writes something else', async () => {
  const { createServer } = await import('node:http');
  const replies = ['{"facts":[]}', 'Sure! Here you go'];
  const fake = createServer((_request, response) => response.end(JSON.stringify({ message: { content: replies.shift() } })));
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const think = ollamaThink('fake', `http://127.0.0.1:${(fake.address() as AddressInfo).port}`);
  assert.deepEqual(await think('research', { lesson: 'x' }), { facts: [] });
  assert.equal(await think('research', { lesson: 'x' }), null);
  fake.closeAllConnections();
  fake.close();
});
