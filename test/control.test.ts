import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LESSON, refusedWith, setupTeam } from './helpers.ts';

test('a paused agent cannot act or be hired, and can finish after being resumed', async () => {
  const { network, client, ada } = await setupTeam();
  const taskId = await client.postTask(LESSON);
  await client.request('hire', { taskId });
  await ada.act();
  network.setAgentStatus(ada.id, 'paused', 'looks odd');
  await assert.rejects(ada.act(), refusedWith('paused'));
  network.setAgentStatus(ada.id, 'active', 'checked it');
  assert.equal(await ada.act(), true);
  assert.equal(network.tasks.get(taskId)!.steps[0].status, 'done');
});

test('killing an agent mid-task is permanent and hands its work to someone else', async () => {
  const { world, network, client, ada, quill } = await setupTeam();
  const spare = await world.addAgent(await world.addOwner('Owner S', { established: true }), 'Spare', ['research', 'quiz']);
  quill.think = () => { throw new Error('should never run'); };
  const taskId = await client.postTask(LESSON);
  await client.request('hire', { taskId });
  while (network.tasks.get(taskId)!.steps[1].status !== 'accepted') { await ada.act(); await quill.act().catch(() => {}); }
  network.setAgentStatus(quill.id, 'killed', 'went rogue');
  assert.throws(() => network.setAgentStatus(quill.id, 'active', 'oops'), refusedWith('killed'));
  await assert.rejects(quill.act(), refusedWith('killed'));
  await ada.act();
  assert.equal(network.tasks.get(taskId)!.steps[1].workerId, spare.id);
});

test('stop all covers agents that join later, and resume all leaves other pauses alone', async () => {
  const { world, network, ada, quill } = await setupTeam();
  network.setAgentStatus(ada.id, 'paused', 'single pause');
  network.stopAll('emergency');
  const late = await world.addAgent(await world.addOwner('Late', { established: true }), 'Latecomer', ['quiz']);
  assert.equal(network.agents.get(late.id)!.status, 'paused');
  assert.deepEqual(network.agents.get(late.id)!.verifiedSkills, []);
  await assert.rejects(late.proveSkills(), refusedWith('paused'));
  network.resumeAll('all clear');
  assert.equal(network.agents.get(quill.id)!.status, 'active');
  assert.equal(network.agents.get(ada.id)!.status, 'paused');
  assert.equal(network.isStopped(), false);
});

test('every human action needs a reason', async () => {
  const { network, ada } = await setupTeam();
  assert.throws(() => network.setAgentStatus(ada.id, 'paused', ''), refusedWith('bad-request'));
});
