import { setTimeout as sleep } from 'node:timers/promises';
import { PERMISSION_FOR } from './checks.ts';
import { AgentClient, OwnerClient } from './clients.ts';
import { Network, Refusal } from './network.ts';
import { scriptedThink } from './skills.ts';
import type { Think } from './skills.ts';
import type { Skill, Task } from './types.ts';

const MAX_PAUSED_WAIT_MS = 15 * 60_000;
/** How long an outside agent has to hire the next partner before the client does it. */
const GUEST_HIRING_MS = 60_000;

/** A network plus the demo clients that live in this process. */
export class World {
  readonly network: Network;
  readonly agents: AgentClient[] = [];
  readonly #think: Think;
  readonly #delay: number;
  readonly #signal: AbortSignal | undefined;

  constructor(network: Network, { think = scriptedThink, delay = 0, signal }: { think?: Think; delay?: number; signal?: AbortSignal } = {}) {
    this.network = network;
    this.#think = think;
    this.#delay = delay;
    this.#signal = signal;
  }

  /** A pause between actions, so people can follow a live run and step in. */
  async beat(count = 1): Promise<void> {
    if (this.#delay) await sleep(this.#delay * count, undefined, { signal: this.#signal });
  }

  send = (envelope: unknown) => this.network.handle(envelope);

  async addOwner(name: string, { established }: { established: boolean }): Promise<OwnerClient> {
    const owner = new OwnerClient(name, this.send);
    await owner.join();
    if (established) this.network.vouchFor(owner.id, 'Known organisation in the demo');
    return owner;
  }

  async addAgent(owner: OwnerClient, name: string, skills: Skill[], think = this.#think): Promise<AgentClient> {
    const agent = new AgentClient({ name, skills, permissions: skills.map((s) => PERMISSION_FOR[s]), think }, this.send);
    await agent.join(owner);
    try {
      await agent.proveSkills();
    } catch (error) {
      if (!(error instanceof Refusal)) throw error; // Paused or killed during its test: it stays untested.
    }
    this.agents.push(agent);
    await this.beat();
    return agent;
  }

  /** Wait for something outside this process to happen. Returns false if it never does. */
  async waitFor(done: () => boolean, limitMs: number): Promise<boolean> {
    for (let waited = 0; !done(); waited += this.#delay) {
      if (!this.#delay || waited >= limitMs) return false;
      await this.beat();
    }
    return true;
  }

  /** Agents that joined from elsewhere, for example over MCP. */
  isGuest = (agentId: string) => !this.agents.some((a) => a.id === agentId);

  /** Post a task, then let the agents run until it is done or nobody can continue. */
  async runTask(client: OwnerClient, task: { title: string; lesson: string; directAgentId?: string }): Promise<Task> {
    const taskId = await client.postTask(task);
    await this.beat();
    await client.request('hire', { taskId });
    await this.beat();
    const current = () => this.network.tasks.get(taskId)!;
    let waited = 0;
    while (current().status === 'open') {
      if (await this.#round(current)) {
        waited = 0;
      } else if (this.#delay && this.#guestsTurn(current(), waited)) {
        waited += this.#delay;
        await this.beat();
      } else if (await this.#clientStepsIn(client, current())) {
        await this.beat();
      } else if (this.#delay && this.#pausedByPerson() && waited < MAX_PAUSED_WAIT_MS) {
        waited += this.#delay;
        await this.beat();
      } else {
        break;
      }
    }
    return current();
  }

  async #round(current: () => Task): Promise<boolean> {
    let progress = false;
    for (const agent of this.agents) {
      if (current().status !== 'open') break;
      try {
        if (!(await agent.act())) continue;
        progress = true;
        // Real work takes longer than a message, so people can see it and step in.
        await this.beat(current().steps.some((s) => s.status === 'accepted') ? 3 : 1);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error; // Paused or killed: others may still act.
      }
    }
    return progress;
  }

  /** A guest holding a job is limited by the hub's own step timeout, so waiting here always ends. */
  #guestsTurn(task: Task, waited: number): boolean {
    const index = task.steps.findIndex((s) => s.status !== 'done');
    if (task.status !== 'open' || index < 0) return false;
    const { workerId } = task.steps[index];
    const id = workerId ?? (waited < GUEST_HIRING_MS ? task.steps[index - 1]?.workerId : null);
    return Boolean(id) && this.isGuest(id!) && this.network.agents.get(id!)!.status === 'active';
  }

  /** If the agent that should hire next was paused or killed, the client restarts the chain. */
  async #clientStepsIn(client: OwnerClient, task: Task): Promise<boolean> {
    if (task.status !== 'open' || task.steps.find((s) => s.status !== 'done')?.status !== 'open' || this.network.isStopped()) return false;
    return (await client.request('hire', { taskId: task.id })).hired;
  }

  #pausedByPerson(): boolean {
    return [...this.network.agents.values()].some((a) => a.status === 'paused' && a.pausedBy !== 'network');
  }
}
