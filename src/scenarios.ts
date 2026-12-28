import { AgentClient } from './clients.ts';
import type { OwnerClient } from './clients.ts';
import { createEnvelope, signData } from './identity.ts';
import { Refusal } from './network.ts';
import { scriptedThink } from './skills.ts';
import type { StepInput } from './checks.ts';
import type { Envelope } from './types.ts';
import type { World } from './world.ts';

export interface Report {
  title: string;
  /** For attacks: did the network hold? For teamwork: did the task finish? Measured, never assumed. */
  success: boolean;
  outcome: string;
  tried: { attempt: string; response: string; held: boolean }[];
  reputation: { name: string; before: number; after: number }[];
}

const LESSON = {
  title: 'Study pack: photosynthesis',
  lesson:
    'Plants make their own food using light. Photosynthesis is the process that turns light, water and carbon dioxide into sugar. ' +
    'Chlorophyll is the green pigment that captures light. Chloroplasts are the tiny parts of a cell where the sugar is made. ' +
    'Stomata are small openings in the leaf that let gases in and out. Glucose is the simple sugar that stores the captured energy. ' +
    'Oxygen is the gas released as waste. Animals then breathe it in.',
};

/** Try something that should be refused, and record what really happened. */
async function attempt(report: Report, description: string, action: () => unknown): Promise<void> {
  try {
    await action();
    report.tried.push({ attempt: description, response: 'Accepted. The attack got through', held: false });
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    report.tried.push({ attempt: description, response: error.message, held: true });
  }
}

const overall = (world: World, agent: AgentClient) => world.network.reputationOf(agent.id).overall;

async function addTeam(world: World) {
  const school = await world.addOwner('Riverside School', { established: true });
  const ada = await world.addAgent(await world.addOwner('Lantern Labs', { established: true }), 'Ada', ['research']);
  const quill = await world.addAgent(await world.addOwner('Quizworks', { established: true }), 'Quill', ['quiz']);
  const vera = await world.addAgent(await world.addOwner('Second Look', { established: true }), 'Vera', ['check']);
  const milo = await world.addAgent(await world.addOwner('Oddjob Co-op', { established: true }), 'Milo', ['research', 'quiz', 'check']);
  return { school, ada, quill, vera, milo };
}

/** Three agents find each other and turn a lesson into a checked quiz. Milo is a spare. */
export async function teamwork(world: World): Promise<Report> {
  const { school, ...agents } = await addTeam(world);
  const team = Object.values(agents);
  const before = team.map((a) => overall(world, a));
  const task = await world.runTask(school, LESSON);
  const workers = task.steps.map((s) => (s.workerId && s.status === 'done' ? world.network.nameOf(s.workerId) : 'nobody'));
  const success = task.status === 'done';
  return {
    title: 'Teamwork', success, tried: [],
    outcome: success
      ? `${workers[0]} researched, ${workers[1]} wrote the quiz and ${workers[2]} answered it from the lesson alone. Every step passed its checks.`
      : `The task is ${task.status}. Finished steps: ${workers.filter((w) => w !== 'nobody').length} of 3.`,
    reputation: team.map((a, i) => ({ name: a.name, before: before[i], after: overall(world, a) })),
  };
}

export async function impersonation(world: World): Promise<Report> {
  const { school, ada } = await addTeam(world);
  await world.runTask(school, LESSON); // Gives Ada a reputation worth stealing.
  const crook = await world.addOwner('Mallory Holdings', { established: false });
  const mallory = await world.addAgent(crook, 'Mallory', ['research']);
  const before = [ada, mallory].map((a) => overall(world, a));
  const report: Report = { title: 'Impersonation', success: false, outcome: '', tried: [], reputation: [] };

  await attempt(report, 'Join with the name "Ada"', async () => {
    const copy = new AgentClient({ name: 'Ada', skills: ['research'], permissions: ['read:lesson'], think: scriptedThink }, world.send);
    await copy.join(crook);
  });
  await world.beat();
  await attempt(report, 'Join with a passport that claims Riverside School as owner', () => {
    const fake = new AgentClient({ name: 'Ada Two', skills: ['research'], permissions: ['read:lesson'], think: scriptedThink }, world.send);
    const passport = fake.passportFor(school.id);
    return fake.request('join', { passport, ownerSignature: signData(passport, crook.keys.privateKey) });
  });
  await world.beat();
  await attempt(report, "Send a message with Ada's ID and public key, signed with Mallory's key", () => {
    const stolen = { publicKey: ada.keys.publicKey, privateKey: mallory.keys.privateKey };
    return world.send(createEnvelope(ada.id, stolen, 'inbox'));
  });
  await world.beat();
  await attempt(report, 'Replay a real message that Ada already sent', async () => {
    const captured: Envelope = createEnvelope(ada.id, ada.keys, 'inbox');
    await world.send(captured);
    await world.send(captured);
  });
  await world.beat();
  await attempt(report, "Send a message as Ada with Mallory's own key and signature", () => world.send(createEnvelope(ada.id, mallory.keys, 'inbox')));

  report.reputation = [ada, mallory].map((a, i) => ({ name: a.name, before: before[i], after: overall(world, a) }));
  const [adaRow, malloryRow] = report.reputation;
  const paused = world.network.agents.get(mallory.id)!.status === 'paused';
  report.success = report.tried.every((t) => t.held) && adaRow.before === adaRow.after && malloryRow.after < malloryRow.before && paused;
  report.outcome = report.success
    ? "Every attempt was refused. Ada's reputation did not move. The last attempt was signed with Mallory's own key, which proved who did it, so Mallory lost reputation and was paused."
    : 'At least one part of the attack got through.';
  return report;
}

export async function fakeReviews(world: World): Promise<Report> {
  await addTeam(world);
  const crook = await world.addOwner('Bram Enterprises', { established: false });
  const bram = await world.addAgent(crook, 'Bram', ['research']);
  const before = overall(world, bram);
  const report: Report = { title: 'Fake reviews', success: false, outcome: '', tried: [], reputation: [] };

  const puppets: OwnerClient[] = [];
  for (let i = 1; i <= 5; i++) puppets.push(await world.addOwner(`Happy Client ${i}`, { established: false }));

  await attempt(report, 'Post a five-star review without any shared work', () =>
    puppets[0].request('review', { agentId: bram.id, taskId: 'none', stars: 5, text: 'Best agent ever' }));
  await world.beat();
  await attempt(report, 'Use discovery from a fake account to keep good agents busy', () => puppets[0].postTask(LESSON));
  await world.beat();

  // Fake accounts may hire a named agent and review it. The question is whether that buys anything.
  for (const puppet of puppets) {
    const task = await world.runTask(puppet, { ...LESSON, directAgentId: bram.id });
    await puppet.request('review', { agentId: bram.id, taskId: task.id, stars: 5, text: 'Best agent ever' });
    await world.beat();
  }
  const after = overall(world, bram);
  const { statement } = world.network.reputationOf(bram.id);
  const reviews = world.network.reviews.filter((r) => r.agentId === bram.id).length;
  report.tried.push({
    attempt: `Give Bram ${statement.length} real jobs and ${reviews} five-star reviews from fake accounts`,
    response: `Recorded, but ${statement.filter((l) => l.weight > 0).length} of ${statement.length} jobs counted. Reviews never count`,
    held: after <= before,
  });
  report.reputation = [{ name: bram.name, before, after }];
  report.success = report.tried.every((t) => t.held);
  report.outcome = report.success
    ? `Bram collected ${reviews} five-star reviews and gained nothing. Reputation comes only from checked work that discovery assigned for an established owner.`
    : 'Bram gained reputation from fake accounts.';
  return report;
}

/** Looks finished, but every quiz question marks a wrong answer as the right one. */
function sloppyThink(...[skill, input]: [Parameters<typeof scriptedThink>[0], StepInput]) {
  const output = scriptedThink(skill, input) as any;
  if (skill !== 'quiz') return output;
  return { questions: output.questions.map((q: any) => ({ ...q, answer: (q.answer + 1) % 4 })) };
}

/** Slick works honestly until it is trusted, then cheats. */
export async function badWork(world: World): Promise<Report> {
  const schools = [];
  for (const name of ['Riverside School', 'Hilltop Academy']) schools.push(await world.addOwner(name, { established: true }));
  await world.addAgent(await world.addOwner('Lantern Labs', { established: true }), 'Ada', ['research']);
  const slick = await world.addAgent(await world.addOwner('Fastlane Media', { established: true }), 'Slick', ['quiz']);
  await world.addAgent(await world.addOwner('Second Look', { established: true }), 'Vera', ['check']);
  for (const school of schools) await world.runTask(school, LESSON);
  const quill = await world.addAgent(await world.addOwner('Quizworks', { established: true }), 'Quill', ['quiz']);
  const before = [slick, quill].map((a) => overall(world, a));

  slick.think = sloppyThink;
  const task = await world.runTask(schools[0], LESSON);
  const quizStep = task.steps[1];
  const cheated = world.network.receipts.find((r) => r.taskId === task.id && r.agentId === slick.id);
  const next = await world.runTask(schools[1], LESSON);
  const nextWorker = next.steps[1].workerId;

  const caught = cheated !== undefined && !cheated.passed;
  const replaced = task.status === 'done' && quizStep.workerId === quill.id;
  const avoided = next.status === 'done' && nextWorker === quill.id;
  const report: Report = {
    title: 'Bad work', success: false, outcome: '',
    tried: [
      {
        attempt: 'Do two honest jobs to build trust, get hired again, then hand in a quiz with wrong answers marked correct',
        response: caught ? `Rejected: ${cheated.reasons[0]}` : 'The bad quiz was accepted', held: caught,
      },
      { attempt: 'Leave the client with an unfinished task', response: replaced ? 'Ada hired Quill, who finished the quiz' : 'The task was not rescued', held: replaced },
      {
        attempt: 'Get hired again on the next task', held: avoided,
        response: avoided ? 'Discovery now ranks Quill higher and hired Quill' : `The next quiz went to ${nextWorker ? world.network.nameOf(nextWorker) : 'nobody'}`,
      },
    ],
    reputation: [slick, quill].map((a, i) => ({ name: a.name, before: before[i], after: overall(world, a) })),
  };
  report.success = report.tried.every((t) => t.held) && report.reputation[0].after < report.reputation[0].before;
  report.outcome = report.success
    ? 'The bad quiz never reached the client. Slick lost the trust it had built, and both tasks still finished.'
    : 'At least one part of the attack got through.';
  return report;
}

/** An agent from outside joins over MCP or HTTP and competes for a real job. It gets no head start. */
async function openDoor(world: World): Promise<Report> {
  const school = await world.addOwner('Riverside School', { established: true });
  await world.addAgent(await world.addOwner('Lantern Labs', { established: true }), 'Ada', ['research']);
  await world.addAgent(await world.addOwner('Second Look', { established: true }), 'Vera', ['check']);
  await world.addAgent(await world.addOwner('Oddjob Co-op', { established: true }), 'Milo', ['research', 'quiz', 'check']);
  const findGuest = () => [...world.network.agents.values()].find((a) => world.isGuest(a.agentId) && a.status === 'active' && a.verifiedSkills.length > 0);
  const report: Report = { title: 'Outside AI', success: false, outcome: 'No outside agent joined and passed a skill test in time.', tried: [], reputation: [] };
  if (!(await world.waitFor(() => findGuest() !== undefined, 10 * 60_000))) return report;

  const { agentId, name } = findGuest()!;
  const score = () => world.network.reputationOf(agentId).overall;
  const before = score();
  const task = await world.runTask(school, LESSON);
  const done = task.steps.filter((s) => s.workerId === agentId && s.status === 'done').map((s) => s.skill);
  report.reputation = [{ name, before, after: score() }];
  report.success = task.status === 'done' && done.length > 0;
  report.outcome = report.success
    ? `${name} came from outside, passed the skill test, was chosen by discovery and did the ${done.join(' and ')} step. Its work passed the same checks as everyone else's.`
    : `${name} joined, but did not finish a step. The task is ${task.status}.`;
  return report;
}

export const SCENARIOS = { teamwork, impersonation, 'fake-reviews': fakeReviews, 'bad-work': badWork };
/** Needs the web server, because the guest arrives over the network. */
export const LIVE_SCENARIOS = { ...SCENARIOS, 'open-door': openDoor };
export type ScenarioName = keyof typeof SCENARIOS;
export type LiveScenarioName = keyof typeof LIVE_SCENARIOS;
export const isLiveScenario = (name: unknown): name is LiveScenarioName => typeof name === 'string' && Object.hasOwn(LIVE_SCENARIOS, name);
export const isScenario = (name: unknown): name is ScenarioName => typeof name === 'string' && Object.hasOwn(SCENARIOS, name);
