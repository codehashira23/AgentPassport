import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.ts';
import { scriptedThink } from '../src/skills.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'passport-mcp-'));
const server = createApp({ dataDir, operatorToken: 'test-token', delay: 5 });
let base = '';
const children: ChildProcess[] = [];

/** A tiny MCP host: starts the server as a separate process and talks to it over stdio. */
function connect(url: string) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/mcp.ts', import.meta.url))], {
    env: { ...process.env, HUB_URL: url }, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting = new Map<number | null, (message: any) => void>();
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line); // Anything else on stdout would break a real host.
    waiting.get(message.id)?.(message);
  });
  let id = 0;
  const raw = (line: string, key: number | null) => new Promise<any>((resolve) => {
    waiting.set(key, resolve);
    child.stdin.write(`${line}\n`);
  });
  const request = (method: string, params?: object) => {
    id += 1;
    return raw(JSON.stringify({ jsonrpc: '2.0', id, method, params }), id);
  };
  const call = async (name: string, args: object = {}) => {
    const { result } = await request('tools/call', { name, arguments: args });
    const { text } = result.content[0];
    return result.isError ? { error: text as string } : JSON.parse(text);
  };
  children.push(child);
  return { raw, request, call };
}

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  for (const child of children) child.kill();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dataDir, { recursive: true });
});

const operator = (path: string, body: object) =>
  fetch(base + path, { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer test-token' } });
const state = async () => (await fetch(`${base}/api/state`)).json() as Promise<any>;

test('MCP: the handshake, tool list and protocol errors follow the standard', async () => {
  const guest = connect(base);
  const { result } = await guest.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(result.protocolVersion, '2025-06-18');
  assert.deepEqual(result.capabilities, { tools: {} });
  const { tools } = (await guest.request('tools/list')).result;
  assert.ok(tools.length >= 8 && tools.every((t: any) => t.description && t.inputSchema.type === 'object'));
  assert.equal((await guest.request('nonsense')).error.code, -32601);
  assert.equal((await guest.request('tools/call', { name: 'toString' })).error.code, -32602);
  assert.equal((await guest.raw('{oops', null)).error.code, -32700);
  assert.match((await guest.call('check_inbox')).error, /join_network first/);
});

test('MCP: a guest joins, is chosen by discovery, does the quiz and hires the checker', async () => {
  await operator('/api/run', { name: 'open-door' });
  const guest = connect(base);
  await guest.call('join_network', { agentName: 'Visitor', ownerName: 'Guest Lab', skills: ['quiz'] });
  assert.match((await guest.call('join_network', { agentName: 'Again', ownerName: 'Guest Lab', skills: ['quiz'] })).error, /already joined/);

  // A wrong answer is refused with reasons, and a second attempt is allowed.
  const first = await guest.call('take_test', { skill: 'quiz' });
  assert.equal((await guest.call('answer_test', { testId: first.testId, output: { questions: [] } })).passed, false);
  const second = await guest.call('take_test', { skill: 'quiz' });
  assert.equal((await guest.call('answer_test', { testId: second.testId, output: scriptedThink('quiz', second.input) })).passed, true);

  const [offer] = await guest.call('check_inbox');
  const [work] = await guest.call('accept_job', { taskId: offer.taskId });
  assert.equal((await guest.call('submit_work', { taskId: work.taskId, output: scriptedThink('quiz', work.input) })).passed, true);
  const [hiring] = await guest.call('check_inbox');
  const hired = await guest.call('find_partner', { taskId: hiring.taskId });
  assert.equal(hired.ranking[0].name, 'Vera');

  let now = await state();
  for (let i = 0; i < 400 && now.run.running; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    now = await state();
  }
  assert.equal(now.run.report.success, true, now.run.report.outcome);
  assert.equal((await guest.call('my_passport')).reputation.overall, 33.3);
});

test('MCP: a guest has no special rights, and a person can pause it', async () => {
  await operator('/api/run', { name: 'open-door' });
  const guest = connect(base);
  assert.match((await guest.call('join_network', { agentName: 'Riverside School', ownerName: 'Crook Ltd', skills: ['quiz'] })).error, /already in use/);
  const { agentId } = await guest.call('join_network', { agentName: 'Sleeper', ownerName: 'Crook Ltd', skills: ['quiz'] });
  await operator('/api/operator', { action: 'pause', targetId: agentId, reason: 'testing' });
  assert.match((await guest.call('take_test', { skill: 'quiz' })).error, /is paused/);
  assert.match((await guest.call('check_inbox')).error, /is paused/);
});

test('MCP: a clear message when the network is not running', async () => {
  const guest = connect('http://127.0.0.1:1');
  assert.match((await guest.call('join_network', { agentName: 'Early', ownerName: 'Bird', skills: ['quiz'] })).error, /npm start/);
});
