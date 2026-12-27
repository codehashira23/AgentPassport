import { randomUUID } from 'node:crypto';
import { findProblems, PERMISSION_FOR, PROBE_COUNT, probeMaterial, SKILLS, stepMaterial } from './checks.ts';
import type { StepInput } from './checks.ts';
import { rankCandidates } from './discovery.ts';
import { agentIdOf, canonical, isSignedBy, ownerIdOf, sha256, signData } from './identity.ts';
import { reputationOf } from './reputation.ts';
import type {
  Agent, AgentStatus, Challenge, Envelope, HiredBy, KeyPair, NetworkEvent, Owner, Passport, PausedBy, Receipt, Review, Skill, Step, Task,
} from './types.ts';

const MESSAGE_TTL_MS = 60_000;
const STEP_TIMEOUT_MS = 120_000;
const MAX_TEST_ATTEMPTS = 3;
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9 .-]{1,39}$/;
const KNOWN_PERMISSIONS = Object.values(PERMISSION_FOR);

/** A request the hub understood and turned down. `code` is stable, `message` is for people. */
export class Refusal extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface Work {
  taskId: string;
  skill: Skill;
  input: StepInput;
}
/** One thing an agent could do now. */
export type InboxItem =
  | { kind: 'submit'; work: Work }
  | { kind: 'accept'; taskId: string }
  | { kind: 'hire'; taskId: string };

interface Options {
  hubKeys: KeyPair;
  history?: NetworkEvent[];
  /** Called before a change is applied, so a failed write never leaves unsaved state. */
  save?: (event: NetworkEvent) => void;
  clock?: () => number;
}

function refuse(code: string, message: string): never {
  throw new Refusal(code, message);
}

function text(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max) {
    refuse('bad-request', `${label} must be ${min} to ${max} characters`);
  }
  return value.trim();
}

const nameKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The hub. All state changes go through `commit`, which saves an event and then applies it,
 * so the log explains everything and replaying it rebuilds the same network.
 */
export class Network {
  readonly owners = new Map<string, Owner>();
  readonly agents = new Map<string, Agent>();
  readonly tasks = new Map<string, Task>();
  readonly receipts: Receipt[] = [];
  readonly reviews: Review[] = [];
  readonly events: NetworkEvent[] = [];
  readonly hubPublicKey: string;
  #challenges = new Map<string, Challenge>();
  #seenNonces = new Map<string, number>();
  #hubKeys: KeyPair;
  #save: (event: NetworkEvent) => void;
  #clock: () => number;
  #startedAt: number;

  constructor({ hubKeys, history = [], save = () => {}, clock = Date.now }: Options) {
    this.#hubKeys = hubKeys;
    this.hubPublicKey = hubKeys.publicKey;
    this.#save = save;
    this.#clock = clock;
    this.#startedAt = clock();
    for (const event of history) this.#apply(event);
  }

  // ---------------------------------------------------------------- messages

  /** The only way in for owners and agents. Throws a Refusal when the answer is no. */
  handle(message: unknown): unknown {
    this.expireSteps();
    const envelope = this.#authenticate(message);
    try {
      return envelope.senderId.startsWith('owner_') ? this.#handleOwner(envelope) : this.#handleAgent(envelope);
    } catch (error) {
      // Polling an inbox is refused constantly while paused; logging it would bury real events.
      if (error instanceof Refusal && envelope.action !== 'inbox') {
        this.#commit('message.refused', envelope.senderId, `Refused "${envelope.action}": ${error.message}`, { code: error.code });
      }
      throw error;
    }
  }

  #authenticate(message: unknown): Envelope {
    const m = message as Envelope;
    const wellFormed =
      typeof m === 'object' && m !== null &&
      [m.senderId, m.publicKey, m.action, m.nonce, m.signature].every((v) => typeof v === 'string' && v.length > 0 && v.length <= 200) &&
      typeof m.timestamp === 'number' && typeof m.payload === 'object' && m.payload !== null && !Array.isArray(m.payload);
    if (!wellFormed) refuse('bad-request', 'The message is not a complete signed envelope');

    const { signature, ...unsigned } = m;
    if (!isSignedBy(unsigned, signature, m.publicKey)) {
      // Nobody can be blamed here: the real signer is unknown, and the claimed sender is a victim.
      this.#rejectIdentity(m, 'bad-signature', 'the signature does not match the public key');
    }
    // Nonces are kept in memory, so anything signed before this start is refused as well.
    const age = this.#clock() - m.timestamp;
    if (Math.abs(age) > MESSAGE_TTL_MS || m.timestamp < this.#startedAt) {
      this.#rejectIdentity(m, 'stale', 'the message is too old or dated in the future');
    }
    const signerId = agentIdOf(m.publicKey);
    const nonceKey = `${signerId}:${m.nonce}`;
    if (this.#seenNonces.has(nonceKey)) this.#rejectIdentity(m, 'replay', 'this exact message was already used');
    for (const [key, at] of this.#seenNonces) {
      if (this.#clock() - at <= 2 * MESSAGE_TTL_MS) break;
      this.#seenNonces.delete(key);
    }
    this.#seenNonces.set(nonceKey, this.#clock());

    if (m.senderId !== signerId && m.senderId !== ownerIdOf(m.publicKey)) {
      // The signature is valid, so it proves who is lying.
      if (this.agents.has(signerId)) this.#punishImpersonation(signerId, m.senderId);
      this.#rejectIdentity(m, 'impersonation', 'the key belongs to someone else');
    }
    return m;
  }

  #rejectIdentity(m: Envelope, code: string, reason: string): never {
    this.#commit('identity.rejected', 'hub', `Rejected "${m.action}" claiming to be ${this.nameOf(m.senderId)}: ${reason}`, {
      code, claimedId: m.senderId,
    });
    refuse(code, `Identity rejected: ${reason}`);
  }

  #punishImpersonation(signerId: string, claimedId: string): void {
    const agent = this.agents.get(signerId)!;
    const receipt = this.#signReceipt({
      kind: 'offence', agentId: signerId, agentOwnerId: agent.ownerId, skill: null, taskId: null, clientOwnerId: null,
      clientEstablished: false, hiredBy: null, passed: false, reasons: [`pretended to be ${this.nameOf(claimedId)}`], outputHash: null,
    });
    this.#commit('agent.offence', 'hub', `${agent.name} signed a message as ${this.nameOf(claimedId)}. Its own signature proves it`, { receipt });
    if (agent.status === 'active') {
      this.#setStatus(agent, 'paused', 'network', 'hub', `Paused ${agent.name} until a person reviews the impersonation`);
    }
  }

  #handleOwner({ senderId, publicKey, action, payload }: Envelope): unknown {
    if (action === 'join') return this.#joinOwner(senderId, publicKey, payload);
    const owner = this.owners.get(senderId) ?? refuse('unknown-sender', 'This owner has not joined the network');
    if (action === 'post-task') return this.#postTask(owner, payload);
    if (action === 'hire') return this.#hire(senderId, payload);
    if (action === 'review') return this.#review(owner, payload);
    return refuse('bad-request', `Owners cannot "${action.slice(0, 40)}"`);
  }

  #handleAgent({ senderId, publicKey, action, payload }: Envelope): unknown {
    if (action === 'join') return this.#joinAgent(senderId, publicKey, payload);
    const agent = this.agents.get(senderId) ?? refuse('unknown-sender', 'This agent has not joined the network');
    // Checked on every action, so a pause or kill takes effect on the very next message.
    if (agent.status !== 'active') refuse(agent.status, `${agent.name} is ${agent.status}`);
    if (action === 'inbox') return this.#inbox(agent);
    if (action === 'request-test') return this.#requestTest(agent, payload);
    if (action === 'answer-test') return this.#answerTest(agent, payload);
    if (action === 'accept') return this.#accept(agent, payload);
    if (action === 'submit') return this.#submit(agent, payload);
    if (action === 'hire') return this.#hire(senderId, payload);
    return refuse('bad-request', `Agents cannot "${action.slice(0, 40)}"`);
  }

  // ----------------------------------------------------------------- joining

  #freeName(value: unknown): string {
    const name = text(value, 'Name', 2, 40);
    if (!NAME_PATTERN.test(name)) refuse('bad-request', 'Names use plain letters, digits, spaces, dots and hyphens');
    const taken = [...this.agents.values(), ...this.owners.values()].some((x) => nameKey(x.name) === nameKey(name));
    if (taken) refuse('name-taken', `The name "${name}" is already in use`);
    return name;
  }

  #joinOwner(id: string, publicKey: string, payload: Record<string, unknown>): Owner {
    if (this.owners.has(id)) refuse('already-joined', 'This owner has already joined');
    const owner: Owner = { id, name: this.#freeName(payload.name), publicKey, established: false };
    this.#commit('owner.joined', id, `${owner.name} joined as a new owner. Its tasks build no reputation until a person vouches for it`, { owner });
    return owner;
  }

  #joinAgent(agentId: string, publicKey: string, payload: Record<string, unknown>): Agent {
    if (this.agents.has(agentId)) refuse('already-joined', 'This agent has already joined');
    const p = payload.passport as Passport;
    if (typeof p !== 'object' || p === null || p.agentId !== agentId) refuse('bad-passport', 'The passport is for a different agent');
    const owner = this.owners.get(p.ownerId) ?? refuse('bad-passport', 'The passport names an unknown owner');
    if (typeof payload.ownerSignature !== 'string' || !isSignedBy(p, payload.ownerSignature, owner.publicKey)) {
      refuse('bad-passport', `${owner.name} did not sign this passport`);
    }
    const subset = (list: unknown, allowed: string[]) =>
      Array.isArray(list) && new Set(list).size === list.length && list.every((x) => allowed.includes(x));
    if (!subset(p.skills, SKILLS) || p.skills.length === 0) refuse('bad-passport', 'The passport lists an unknown skill');
    if (!subset(p.permissions, KNOWN_PERMISSIONS)) refuse('bad-passport', 'The passport lists an unknown permission');
    if (!Number.isInteger(p.capacity) || p.capacity < 1 || p.capacity > 5) refuse('bad-passport', 'Capacity must be 1 to 5');

    const stopped = this.isStopped();
    const agent: Agent = {
      agentId, ownerId: owner.id, name: this.#freeName(p.name), skills: p.skills, permissions: p.permissions, capacity: p.capacity,
      publicKey, verifiedSkills: [], testAttempts: {}, status: stopped ? 'paused' : 'active', pausedBy: stopped ? 'stop-all' : null,
    };
    this.#commit('agent.joined', agentId, `${agent.name} joined with a passport signed by ${owner.name}`, { agent });
    return agent;
  }

  #skill(value: unknown): Skill {
    return SKILLS.includes(value as Skill) ? (value as Skill) : refuse('bad-request', 'Unknown skill');
  }

  #requestTest(agent: Agent, payload: Record<string, unknown>) {
    const skill = this.#skill(payload.skill);
    if (!agent.skills.includes(skill)) refuse('not-offered', `${agent.name}'s passport does not list ${skill}`);
    if (agent.verifiedSkills.includes(skill)) refuse('already-verified', `${skill} is already verified`);
    if ((agent.testAttempts[skill] ?? 0) >= MAX_TEST_ATTEMPTS) refuse('no-attempts-left', `No ${skill} test attempts left`);
    const challenge: Challenge = { id: randomUUID(), agentId: agent.agentId, skill, probe: Math.floor(Math.random() * PROBE_COUNT) };
    this.#commit('test.started', agent.agentId, `${agent.name} asked to prove its ${skill} skill`, { challenge });
    return { testId: challenge.id, input: probeMaterial(skill, challenge.probe).input };
  }

  #answerTest(agent: Agent, payload: Record<string, unknown>) {
    const challenge = this.#challenges.get(String(payload.testId));
    if (!challenge || challenge.agentId !== agent.agentId) refuse('unknown-test', 'No such test is open for this agent');
    const { input, key } = probeMaterial(challenge.skill, challenge.probe);
    const problems = findProblems(challenge.skill, payload.output, input, key);
    const passed = problems.length === 0;
    const why = passed ? `${agent.name} passed the ${challenge.skill} test` : `${agent.name} failed the ${challenge.skill} test: ${problems[0]}`;
    this.#commit('test.graded', 'hub', why, { challengeId: challenge.id, agentId: agent.agentId, skill: challenge.skill, passed });
    return { passed, problems };
  }

  // ------------------------------------------------------------------- tasks

  #task(value: unknown): Task {
    const task = this.tasks.get(String(value)) ?? refuse('unknown-task', 'No such task');
    if (task.status !== 'open') refuse('task-closed', `This task is ${task.status}`);
    return task;
  }

  /** Steps run in order, so there is one current step until the task is done. */
  #currentStep(task: Task): Step {
    return task.steps.find((s) => s.status !== 'done')!;
  }

  #postTask(owner: Owner, payload: Record<string, unknown>): Task {
    const directAgentId = payload.directAgentId === undefined ? null : String(payload.directAgentId);
    if (directAgentId && !this.agents.has(directAgentId)) refuse('unknown-agent', 'No such agent');
    // Otherwise throwaway accounts could keep good agents busy for free.
    if (!directAgentId && !owner.established) refuse('not-established', `${owner.name} is not established, so it cannot use discovery yet`);
    const task: Task = {
      id: randomUUID(), title: text(payload.title, 'Title', 3, 100), lesson: text(payload.lesson, 'Lesson', 200, 20_000),
      clientOwnerId: owner.id, directAgentId, status: 'open',
      steps: SKILLS.map((skill): Step => ({
        skill, status: 'open', workerId: null, hirerId: null, hiredBy: null, since: 0, output: null, excluded: [], ranking: [], unfilled: false,
      })),
    };
    this.#commit('task.posted', owner.id, `${owner.name} posted "${task.title}"`, { task });
    return task;
  }

  /** Steps that use up an agent's capacity. Unaccepted direct offers do not, or strangers could block it. */
  loadOf(agentId: string): number {
    return [...this.tasks.values()]
      .filter((t) => t.status === 'open')
      .flatMap((t) => t.steps)
      .filter((s) => s.workerId === agentId && (s.status === 'accepted' || (s.status === 'offered' && s.hiredBy === 'discovery')))
      .length;
  }

  /** Whoever finished the previous step hires the next partner. The client starts the chain and can always help out. */
  #mayHire(task: Task, senderId: string): boolean {
    const previous = task.steps[task.steps.indexOf(this.#currentStep(task)) - 1];
    return senderId === task.clientOwnerId || senderId === previous?.workerId;
  }

  #hire(hirerId: string, payload: Record<string, unknown>) {
    const task = this.#task(payload.taskId);
    const step = this.#currentStep(task);
    if (!this.#mayHire(task, hirerId)) refuse('not-your-task', 'Only the client or the previous worker can hire for this step');
    if (step.status !== 'open') refuse('already-hired', 'This step already has a worker');

    const workerOwners = task.steps.flatMap((s) => (s.status === 'done' ? [this.agents.get(s.workerId!)!.ownerId] : []));
    const pool = task.directAgentId ? [this.agents.get(task.directAgentId)!] : [...this.agents.values()];
    const ranking = rankCandidates(pool, {
      skill: step.skill,
      // A direct hire is the client's own choice. It never earns reputation, so shared owners do no harm.
      involvedOwnerIds: task.directAgentId ? [] : [task.clientOwnerId, ...workerOwners],
      excludedAgentIds: step.excluded,
      reputation: (agent) => this.reputationOf(agent.agentId).bySkill[step.skill] ?? 0,
      load: (agent) => this.loadOf(agent.agentId),
    });
    const winner = ranking[0];
    if (!winner?.eligible) {
      // Not an error: the hirer can ask again later. Log it once, not on every retry.
      if (!step.unfilled) this.#commit('step.unfilled', hirerId, `Nobody suitable is available for ${step.skill} right now`, { taskId: task.id, skill: step.skill, ranking });
      return { hired: false, ranking };
    }
    const hiredBy: HiredBy = task.directAgentId ? 'direct' : 'discovery';
    const runnerUp = ranking[1]?.eligible ? `, ahead of ${ranking[1].name} at ${ranking[1].score}` : '';
    const why = hiredBy === 'direct'
      ? `${this.nameOf(hirerId)} picked ${winner.name} by name for ${step.skill}, so it cannot earn reputation`
      : `${this.nameOf(hirerId)} asked for a ${step.skill} partner. Discovery chose ${winner.name} with ${winner.score}${runnerUp} (${winner.reason})`;
    this.#commit('step.offered', hirerId, why, { taskId: task.id, skill: step.skill, agentId: winner.agentId, hiredBy, ranking });
    return { hired: true, agentId: winner.agentId, ranking };
  }

  /** Own work comes first, then hiring for others. */
  #inbox(agent: Agent): InboxItem[] {
    const own: InboxItem[] = [];
    const hires: InboxItem[] = [];
    for (const task of this.tasks.values()) {
      if (task.status !== 'open') continue;
      const step = this.#currentStep(task);
      if (step.workerId === agent.agentId && step.status === 'accepted') {
        own.unshift({ kind: 'submit', work: { taskId: task.id, skill: step.skill, input: stepMaterial(task, step.skill).input } });
      }
      if (step.workerId === agent.agentId && step.status === 'offered') own.push({ kind: 'accept', taskId: task.id });
      if (step.status === 'open' && this.#mayHire(task, agent.agentId)) hires.push({ kind: 'hire', taskId: task.id });
    }
    return [...own, ...hires];
  }

  #myStep(agent: Agent, taskId: unknown, status: Step['status']): { task: Task; step: Step } {
    const task = this.#task(taskId);
    const step = this.#currentStep(task);
    if (step.workerId !== agent.agentId || step.status !== status) refuse('not-your-step', `${agent.name} has no ${status} step on this task`);
    return { task, step };
  }

  #accept(agent: Agent, payload: Record<string, unknown>) {
    const { task, step } = this.#myStep(agent, payload.taskId, 'offered');
    if (this.loadOf(agent.agentId) - (step.hiredBy === 'discovery' ? 1 : 0) >= agent.capacity) refuse('fully-booked', `${agent.name} is fully booked`);
    this.#commit('step.accepted', agent.agentId, `${agent.name} accepted the ${step.skill} step`, { taskId: task.id, skill: step.skill });
    return { accepted: true };
  }

  #submit(agent: Agent, payload: Record<string, unknown>) {
    const { task, step } = this.#myStep(agent, payload.taskId, 'accepted');
    const { input, key } = stepMaterial(task, step.skill);
    const problems = findProblems(step.skill, payload.output, input, key);
    this.#finish(task, step, agent, payload.output, problems);
    return { passed: problems.length === 0, problems };
  }

  #finish(task: Task, step: Step, agent: Agent, output: unknown, problems: string[]): void {
    const passed = problems.length === 0;
    const receipt = this.#signReceipt({
      kind: 'work', agentId: agent.agentId, agentOwnerId: agent.ownerId, skill: step.skill, taskId: task.id,
      clientOwnerId: task.clientOwnerId, clientEstablished: this.owners.get(task.clientOwnerId)!.established, hiredBy: step.hiredBy,
      passed, reasons: problems.slice(0, 5), outputHash: output === null ? null : sha256(canonical(output)),
    });
    const why = passed
      ? `${agent.name}'s ${step.skill} work passed every check`
      : `${agent.name}'s ${step.skill} work was rejected: ${problems[0]}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}`;
    // Rejected output is not stored: only its hash and the reasons are.
    this.#commit('step.finished', 'hub', why, { taskId: task.id, skill: step.skill, output: passed ? output : null, receipt });
  }

  /** Stop silent agents from holding a task forever. Called on every message and by a server timer. */
  expireSteps(): void {
    for (const task of this.tasks.values()) {
      if (task.status !== 'open') continue;
      const step = this.#currentStep(task);
      const agent = step.workerId ? this.agents.get(step.workerId) : undefined;
      if (!agent || agent.status !== 'active' || this.#clock() - step.since <= STEP_TIMEOUT_MS) continue;
      if (step.status === 'accepted') this.#finish(task, step, agent, null, ['accepted the work but never delivered it']);
      else if (step.status === 'offered') {
        this.#commit('step.released', 'hub', `${agent.name} did not answer the ${step.skill} offer in time`, {
          taskId: task.id, skill: step.skill, excludeId: agent.agentId,
        });
      }
    }
  }

  /** Stored and shown to people, but reputation never reads it. */
  #review(owner: Owner, payload: Record<string, unknown>): Review {
    const { agentId, taskId, stars } = payload;
    const worked = this.receipts.some((r) => r.agentId === agentId && r.taskId === taskId && r.clientOwnerId === owner.id);
    if (!worked) refuse('no-shared-work', `${owner.name} has no job with this agent to review`);
    if (this.reviews.some((r) => r.reviewerOwnerId === owner.id && r.taskId === taskId && r.agentId === agentId)) {
      refuse('already-reviewed', 'This job was already reviewed');
    }
    if (!Number.isInteger(stars) || (stars as number) < 1 || (stars as number) > 5) refuse('bad-request', 'Stars must be 1 to 5');
    const review: Review = {
      reviewerOwnerId: owner.id, agentId: String(agentId), taskId: String(taskId), stars: stars as number,
      text: text(payload.text, 'Review', 1, 300), at: this.#clock(),
    };
    this.#commit('review.posted', owner.id, `${owner.name} gave ${this.nameOf(review.agentId)} ${review.stars} stars. Reviews are opinions and do not change reputation`, { review });
    return review;
  }

  // ----------------------------------------------------------- human control

  /** Callers must have checked the operator token. */
  setAgentStatus(agentId: string, status: AgentStatus, reason: string): void {
    const agent = this.agents.get(agentId) ?? refuse('unknown-agent', 'No such agent');
    if (agent.status === 'killed') refuse('killed', `${agent.name} was killed. That is permanent`);
    if (agent.status === status) refuse('no-change', `${agent.name} is already ${status}`);
    const verb = { active: 'resumed', paused: 'paused', killed: 'killed' }[status];
    this.#setStatus(agent, status, status === 'paused' ? 'operator' : null, 'operator', `A person ${verb} ${agent.name}: ${text(reason, 'Reason', 3, 200)}`);
  }

  isStopped(): boolean {
    return [...this.agents.values()].some((a) => a.pausedBy === 'stop-all');
  }

  stopAll(reason: string): void {
    const why = text(reason, 'Reason', 3, 200);
    for (const agent of this.agents.values()) {
      if (agent.status === 'active') this.#setStatus(agent, 'paused', 'stop-all', 'operator', `A person stopped everyone, including ${agent.name}: ${why}`);
    }
  }

  /** Agents paused one by one, or by the network, stay paused. */
  resumeAll(reason: string): void {
    const why = text(reason, 'Reason', 3, 200);
    for (const agent of this.agents.values()) {
      if (agent.pausedBy === 'stop-all') this.#setStatus(agent, 'active', null, 'operator', `A person resumed everyone, including ${agent.name}: ${why}`);
    }
  }

  vouchFor(ownerId: string, reason: string): void {
    const owner = this.owners.get(ownerId) ?? refuse('unknown-owner', 'No such owner');
    if (owner.established) refuse('no-change', `${owner.name} is already established`);
    this.#commit('owner.vouched', 'operator', `A person vouched for ${owner.name}: ${text(reason, 'Reason', 3, 200)}`, { ownerId });
  }

  cancelTask(taskId: string, reason: string): void {
    const task = this.#task(taskId);
    this.#commit('task.cancelled', 'operator', `A person cancelled "${task.title}": ${text(reason, 'Reason', 3, 200)}`, { taskId });
  }

  #setStatus(agent: Agent, status: AgentStatus, pausedBy: PausedBy | null, actorId: string, why: string): void {
    this.#commit('agent.status', actorId, why, { agentId: agent.agentId, status, pausedBy });
    if (status !== 'killed') return;
    for (const task of this.tasks.values()) {
      if (task.status !== 'open') continue;
      const step = this.#currentStep(task);
      if (step.workerId === agent.agentId && step.status !== 'open') {
        this.#commit('step.released', 'hub', `The ${step.skill} step is open again because ${agent.name} was killed`, { taskId: task.id, skill: step.skill });
      }
    }
  }

  // ----------------------------------------------------------------- reading

  reputationOf(agentId: string) {
    return reputationOf(agentId, this.agents.get(agentId)?.verifiedSkills ?? [], this.receipts);
  }

  nameOf(id: string): string {
    if (id === 'hub') return 'The network';
    if (id === 'operator') return 'A person';
    return this.agents.get(id)?.name ?? this.owners.get(id)?.name ?? 'an unknown sender';
  }

  /** Everything the web page shows. Contains no keys other than public ones. */
  snapshot() {
    return {
      stopped: this.isStopped(),
      hubPublicKey: this.hubPublicKey,
      owners: [...this.owners.values()],
      agents: [...this.agents.values()].map((agent) => ({
        ...agent, ownerName: this.nameOf(agent.ownerId), reputation: this.reputationOf(agent.agentId),
        reviews: this.reviews.filter((r) => r.agentId === agent.agentId).map((r) => ({ ...r, reviewer: this.nameOf(r.reviewerOwnerId) })),
      })),
      tasks: [...this.tasks.values()].map((task) => ({
        ...task, clientName: this.nameOf(task.clientOwnerId),
        steps: task.steps.map((s) => ({ ...s, workerName: s.workerId ? this.nameOf(s.workerId) : null })),
      })),
      events: this.events.slice(-300).map(({ seq, at, type, actorId, why }) => ({ seq, at, type, actor: this.nameOf(actorId), why })),
    };
  }

  // ------------------------------------------------------------------ events

  #signReceipt(fields: Omit<Receipt, 'id' | 'at' | 'signature'>): Receipt {
    const unsigned = { id: randomUUID(), at: this.#clock(), ...fields };
    return { ...unsigned, signature: signData(unsigned, this.#hubKeys.privateKey) };
  }

  #commit(type: string, actorId: string, why: string, data: Record<string, unknown>): void {
    const event: NetworkEvent = { seq: this.events.length + 1, at: this.#clock(), type, actorId, why, data: structuredClone(data) };
    this.#save(event);
    this.#apply(event);
  }

  #addReceipt(receipt: Receipt): void {
    const { signature, ...unsigned } = receipt;
    if (!isSignedBy(unsigned, signature, this.hubPublicKey)) throw new Error(`Receipt ${receipt.id} was altered: its signature is not valid`);
    this.receipts.push(receipt);
  }

  #apply(event: NetworkEvent): void {
    const { data, at } = event;
    const step = data.taskId && data.skill ? this.tasks.get(data.taskId)!.steps.find((s) => s.skill === data.skill)! : null;
    switch (event.type) {
      case 'owner.joined':
        this.owners.set(data.owner.id, structuredClone(data.owner)); // Cloned so later changes never alter the event.
        break;
      case 'owner.vouched':
        this.owners.get(data.ownerId)!.established = true;
        break;
      case 'agent.joined':
        this.agents.set(data.agent.agentId, structuredClone(data.agent));
        break;
      case 'agent.status': {
        const agent = this.agents.get(data.agentId)!;
        // Time spent paused does not count towards a step's deadline.
        if (data.status === 'active') {
          for (const s of [...this.tasks.values()].flatMap((t) => t.steps)) if (s.workerId === agent.agentId) s.since = at;
        }
        agent.status = data.status;
        agent.pausedBy = data.pausedBy;
        break;
      }
      case 'agent.offence':
        this.#addReceipt(data.receipt);
        break;
      case 'test.started': {
        const { challenge } = data;
        const agent = this.agents.get(challenge.agentId)!;
        agent.testAttempts[challenge.skill as Skill] = (agent.testAttempts[challenge.skill as Skill] ?? 0) + 1;
        this.#challenges.set(challenge.id, challenge);
        break;
      }
      case 'test.graded': {
        const agent = this.agents.get(data.agentId)!;
        this.#challenges.delete(data.challengeId);
        if (data.passed && !agent.verifiedSkills.includes(data.skill)) agent.verifiedSkills.push(data.skill);
        break;
      }
      case 'task.posted':
        this.tasks.set(data.task.id, structuredClone(data.task));
        break;
      case 'task.cancelled':
        this.tasks.get(data.taskId)!.status = 'cancelled';
        break;
      case 'step.offered':
        Object.assign(step!, { status: 'offered', workerId: data.agentId, hirerId: event.actorId, hiredBy: data.hiredBy, ranking: data.ranking, since: at, unfilled: false });
        break;
      case 'step.unfilled':
        Object.assign(step!, { ranking: data.ranking, unfilled: true });
        break;
      case 'step.accepted':
        Object.assign(step!, { status: 'accepted', since: at });
        break;
      case 'step.released':
        if (data.excludeId) step!.excluded.push(data.excludeId);
        Object.assign(step!, { status: 'open', workerId: null });
        break;
      case 'step.finished': {
        this.#addReceipt(data.receipt);
        if (data.receipt.passed) {
          Object.assign(step!, { status: 'done', output: data.output });
          const task = this.tasks.get(data.taskId)!;
          if (task.steps.every((s) => s.status === 'done')) task.status = 'done';
        } else {
          step!.excluded.push(data.receipt.agentId);
          Object.assign(step!, { status: 'open', workerId: null });
        }
        break;
      }
      case 'review.posted':
        this.reviews.push(data.review);
        break;
      case 'message.refused':
      case 'identity.rejected':
        break; // Recorded for people to read; nothing changes.
      default:
        throw new Error(`Unknown event type "${event.type}"`);
    }
    this.events.push(event);
  }
}
