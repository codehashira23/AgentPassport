import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentClient } from '../src/clients.ts';
import { canonical, createEnvelope, createKeys, ownerIdOf } from '../src/identity.ts';
import { Network } from '../src/network.ts';
import { refusedWith, setup, setupTeam } from './helpers.ts';

test('canonical JSON ignores key order', () => {
  assert.equal(canonical({ b: 1, a: [{ d: 1, c: null }] }), canonical({ a: [{ c: null, d: 1 }], b: 1 }));
});

test('changing any signed field breaks the signature', () => {
  const { network } = setup();
  const keys = createKeys();
  const real = createEnvelope(ownerIdOf(keys.publicKey), keys, 'join', { name: 'Real' });
  assert.throws(() => network.handle({ ...real, payload: { name: 'Fake' } }), refusedWith('bad-signature'));
  assert.throws(() => network.handle({ ...real, timestamp: real.timestamp + 1 }), refusedWith('bad-signature'));
  network.handle(real);
});

test('malformed messages are refused, not crashed on', () => {
  const { network } = setup();
  for (const bad of [null, 'x', [], {}, { senderId: 'a', publicKey: 'b', action: 'c', nonce: 'd', signature: 'e', timestamp: 1, payload: null }]) {
    assert.throws(() => network.handle(bad), refusedWith('bad-request'));
  }
});

test('replays, old messages and messages from before a restart are refused', async () => {
  let now = Date.now();
  const { network, ada, hubKeys, history } = await setupTeam(() => now);
  const message = createEnvelope(ada.id, ada.keys, 'inbox', {}, now);
  network.handle(message);
  assert.throws(() => network.handle(message), refusedWith('replay'));
  assert.throws(() => network.handle(createEnvelope(ada.id, ada.keys, 'inbox', {}, now - 60_001)), refusedWith('stale'));
  assert.throws(() => network.handle(createEnvelope(ada.id, ada.keys, 'inbox', {}, now + 60_001)), refusedWith('stale'));
  now += 1;
  const restarted = new Network({ hubKeys, history: history(), clock: () => now });
  assert.throws(() => restarted.handle(message), refusedWith('stale'));
});

test('a forged signature never harms the agent it names', async () => {
  const { network, ada, quill } = await setupTeam();
  const before = network.reputationOf(ada.id).overall;
  const forged = createEnvelope(quill.id, { publicKey: ada.keys.publicKey, privateKey: quill.keys.privateKey }, 'inbox');
  assert.throws(() => network.handle(forged), refusedWith('bad-signature'));
  assert.equal(network.reputationOf(ada.id).overall, before);
  assert.equal(network.agents.get(ada.id)!.status, 'active');
});

test('a proven impersonator loses reputation once, even if the message is replayed', async () => {
  const { network, ada, quill } = await setupTeam();
  const lie = createEnvelope(ada.id, quill.keys, 'inbox');
  assert.throws(() => network.handle(lie), refusedWith('impersonation'));
  assert.throws(() => network.handle(lie), refusedWith('replay'));
  assert.equal(network.reputationOf(quill.id).overall, 12.5);
  assert.equal(network.agents.get(quill.id)!.pausedBy, 'network');
});

test('an agent cannot join without its owner signing the exact passport', async () => {
  const { world, network } = setup();
  const owner = await world.addOwner('Owner', { established: true });
  const agent = new AgentClient({ name: 'Ada', skills: ['quiz'], permissions: [], think: () => null }, world.send);
  const passport = agent.passportFor(owner.id);
  const ownerSignature = owner.signPassport(passport);
  await assert.rejects(agent.request('join', { passport: { ...passport, permissions: ['write:quiz'] }, ownerSignature }), refusedWith('bad-passport'));
  await agent.request('join', { passport, ownerSignature });
  assert.equal(network.agents.size, 1);
});

test('names that look the same are refused', async () => {
  const { world } = await setupTeam();
  await assert.rejects(world.addOwner('a-d.a', { established: false }), refusedWith('name-taken'));
  await assert.rejects(world.addOwner('Аda', { established: false }), refusedWith('bad-request')); // Cyrillic A
});

test('an owner key cannot act as an agent', async () => {
  const { network, client } = await setupTeam();
  assert.throws(() => network.handle(createEnvelope(client.id, client.keys, 'submit', {})), refusedWith('bad-request'));
});
