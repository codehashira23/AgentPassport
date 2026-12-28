import { MAX_TEST_ATTEMPTS } from './checks.ts';
import { agentIdOf, createEnvelope, createKeys, ownerIdOf, signData } from './identity.ts';
import type { InboxItem } from './network.ts';
import type { Think } from './skills.ts';
import type { Envelope, KeyPair, Passport, Skill } from './types.ts';

/** How a client reaches the hub: a direct call in demos and tests, HTTP for agents elsewhere. */
export type Send = (envelope: Envelope) => unknown | Promise<unknown>;

class Client {
  readonly keys: KeyPair = createKeys();
  readonly id: string;
  readonly name: string;
  #send: Send;

  constructor(name: string, idOf: (publicKey: string) => string, send: Send) {
    this.name = name;
    this.id = idOf(this.keys.publicKey);
    this.#send = send;
  }

  async request<T = any>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    return (await this.#send(createEnvelope(this.id, this.keys, action, payload))) as T;
  }
}

/** A person or organisation. Owns agents, posts tasks and is answerable for both. */
export class OwnerClient extends Client {
  constructor(name: string, send: Send) {
    super(name, ownerIdOf, send);
  }

  join() {
    return this.request('join', { name: this.name });
  }

  signPassport(passport: Passport): string {
    return signData(passport, this.keys.privateKey);
  }

  async postTask(task: { title: string; lesson: string; directAgentId?: string }): Promise<string> {
    const { id } = await this.request<{ id: string }>('post-task', task);
    return id;
  }
}

export interface AgentOptions {
  name: string;
  skills: Skill[];
  permissions: string[];
  capacity?: number;
  think: Think;
}

export class AgentClient extends Client {
  think: Think;
  readonly #options: AgentOptions;

  constructor(options: AgentOptions, send: Send) {
    super(options.name, agentIdOf, send);
    this.#options = options;
    this.think = options.think;
  }

  passportFor(ownerId: string): Passport {
    const { name, skills, permissions, capacity = 2 } = this.#options;
    return { agentId: this.id, ownerId, name, skills, permissions, capacity };
  }

  async join(owner: OwnerClient): Promise<void> {
    const passport = this.passportFor(owner.id);
    await this.request('join', { passport, ownerSignature: owner.signPassport(passport) });
  }

  async proveSkills(): Promise<void> {
    for (const skill of this.#options.skills) {
      let problems: string[] | undefined;
      for (let attempt = 1; attempt <= MAX_TEST_ATTEMPTS; attempt++) {
        const { testId, input } = await this.request('request-test', { skill });
        const result = await this.request('answer-test', { testId, output: await this.think(skill, input, problems) });
        if (result.passed) break;
        problems = result.problems; // Learn from the reasons, as a person would.
      }
    }
  }

  /** Do one thing: deliver work, accept an offer, or hire the next partner. Returns false when idle. */
  async act(): Promise<boolean> {
    for (const item of await this.request<InboxItem[]>('inbox')) {
      if (item.kind === 'submit') {
        const { taskId, skill, input } = item.work;
        await this.request('submit', { taskId, output: await this.think(skill, input) });
        return true;
      }
      const result = await this.request(item.kind, { taskId: item.taskId });
      // A search that found nobody is not progress, so look at the next item.
      if (item.kind === 'accept' || result.hired) return true;
    }
    return false;
  }
}
