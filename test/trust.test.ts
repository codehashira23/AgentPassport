import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findProblems } from '../src/checks.ts';
import { rankCandidates } from '../src/discovery.ts';
import { Network } from '../src/network.ts';
import { reputationOf, score } from '../src/reputation.ts';
import { scriptedThink } from '../src/skills.ts';
import type { Agent, Receipt } from '../src/types.ts';
import { LESSON, refusedWith, setupTeam } from './helpers.ts';

const receipt = (overrides: Partial<Receipt> = {}): Receipt => ({
  id: 'r', kind: 'work', agentId: 'a', agentOwnerId: 'oa', skill: 'quiz', taskId: 't', clientOwnerId: 'c1', clientEstablished: true,
  hiredBy: 'discovery', passed: true, reasons: [], outputHash: null, at: 0, signature: '', ...overrides,
});
const quizScore = (...receipts: Receipt[]) => reputationOf('a', ['quiz'], receipts).bySkill.quiz;

test('the reputation formula matches the documented table', () => {
  assert.equal(score(0, 0), 20);
  assert.equal(score(5, 0), 60);
  assert.equal(score(5, 1), 46.2);
  assert.equal(score(0, 1), 12.5);
});

test('work that could be staged counts for nothing, good or bad', () => {
  for (const staged of [{ clientOwnerId: 'oa' }, { clientEstablished: false }, { hiredBy: 'direct' as const }]) {
    assert.equal(quizScore(receipt(staged)), 20);
    assert.equal(quizScore(receipt({ ...staged, passed: false })), 20);
  }
});

test('repeat passes for one client are worth less each time', () => {
  assert.equal(quizScore(receipt(), receipt()), score(1.5, 0));
  assert.equal(quizScore(receipt(), receipt({ clientOwnerId: 'c2' })), score(2, 0));
});

const agent = (name: string, overrides: Partial<Agent> = {}): Agent => ({
  agentId: name, ownerId: `o-${name}`, name, skills: ['quiz'], permissions: ['write:quiz'], capacity: 2, publicKey: '',
  verifiedSkills: ['quiz'], testAttempts: {}, status: 'active', pausedBy: null, ...overrides,
});
const rank = (agents: Agent[], reputation: Record<string, number> = {}) =>
  rankCandidates(agents, {
    skill: 'quiz', involvedOwnerIds: ['client'], excludedAgentIds: ['excluded'],
    reputation: (a) => reputation[a.agentId] ?? 20, load: (a) => (a.agentId === 'busy' ? 2 : 0),
  });

test('discovery ranks by reputation and prefers specialists', () => {
  assert.equal(rank([agent('low'), agent('high')], { high: 60 })[0].name, 'high');
  assert.equal(rank([agent('general', { verifiedSkills: ['quiz', 'check'] }), agent('special')])[0].name, 'special');
});

test('discovery filters out everyone who may not do the job, with a reason', () => {
  const results = rank([
    agent('paused', { status: 'paused' }), agent('untested', { verifiedSkills: [] }), agent('forbidden', { permissions: [] }),
    agent('insider', { ownerId: 'client' }), agent('excluded'), agent('busy'), agent('other', { skills: ['check'] }),
  ]);
  assert.ok(results.every((r) => !r.eligible && r.reason.length > 0));
});

test('research checks reject invented quotes and accept lesson text containing "$&"', () => {
  const good = scriptedThink('research', { lesson: LESSON.lesson }) as { facts: { term: string; quote: string }[] };
  assert.deepEqual(findProblems('research', good, { lesson: LESSON.lesson }), []);
  const invented = structuredClone(good);
  invented.facts[0].quote = 'Evaporation is something I made up entirely.';
  assert.equal(findProblems('research', invented, { lesson: LESSON.lesson }).length, 1);
  const facts = [{ term: '$& sign', quote: 'The $& sign is a pattern in code.' }, ...good.facts.slice(0, 3)];
  assert.deepEqual(findProblems('quiz', scriptedThink('quiz', { facts }), { facts }), []);
});

test('checks survive junk output', () => {
  for (const junk of [null, 1, 'x', [], {}, { facts: [null, 1, {}, []] }, { questions: [null, {}, 1, 2] }, { answers: 'x' }]) {
    assert.ok(findProblems('research', junk, { lesson: LESSON.lesson }).length > 0);
    assert.ok(findProblems('quiz', junk, { facts: [{ term: 'a', quote: 'a' }] }).length > 0);
    assert.ok(findProblems('check', junk, {}, { questions: [{ prompt: '', options: [], answer: 0 }] }).length > 0);
  }
});

test('the checker never receives the answers', async () => {
  const { world, client, vera } = await setupTeam();
  let seen: any;
  vera.think = (skill, input) => { seen = input; return scriptedThink(skill, input); };
  const task = await world.runTask(client, LESSON);
  assert.equal(task.status, 'done');
  assert.ok(seen.questions.length > 0 && seen.questions.every((q: object) => !('answer' in q)));
});

test('replaying the log rebuilds the same network, and an altered receipt is caught', async () => {
  const { world, client, network, hubKeys, history } = await setupTeam();
  await world.runTask(client, LESSON);
  const rebuilt = new Network({ hubKeys, history: history() });
  assert.deepEqual(rebuilt.snapshot(), network.snapshot());
  const altered = history();
  altered.find((e) => e.type === 'step.finished')!.data.receipt.agentOwnerId = 'owner_x';
  assert.throws(() => new Network({ hubKeys, history: altered }), /was altered/);
});

test('an agent that accepts work and goes silent fails the step, but not while a person has it paused', async () => {
  let now = Date.now();
  const { network, client, ada } = await setupTeam(() => now);
  const taskId = await client.postTask(LESSON);
  await client.request('hire', { taskId });
  await ada.act();
  network.setAgentStatus(ada.id, 'paused', 'testing');
  now += 200_000;
  network.expireSteps();
  assert.equal(network.reputationOf(ada.id).overall, 20);
  network.setAgentStatus(ada.id, 'active', 'testing');
  network.expireSteps();
  assert.equal(network.reputationOf(ada.id).overall, 20);
  now += 200_000;
  network.expireSteps();
  assert.equal(network.reputationOf(ada.id).overall, 12.5);
});

test('new owners cannot use discovery or review work they did not buy', async () => {
  const { world, ada } = await setupTeam();
  const stranger = await world.addOwner('Stranger', { established: false });
  await assert.rejects(stranger.postTask(LESSON), refusedWith('not-established'));
  await assert.rejects(stranger.request('review', { agentId: ada.id, taskId: 'x', stars: 5, text: 'wow' }), refusedWith('no-shared-work'));
});
