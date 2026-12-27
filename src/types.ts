export type Skill = 'research' | 'quiz' | 'check';
export type AgentStatus = 'active' | 'paused' | 'killed';
/** Who paused an agent. "Resume all" only releases agents paused by "stop-all". */
export type PausedBy = 'operator' | 'stop-all' | 'network';
export type HiredBy = 'discovery' | 'direct';

export interface KeyPair {
  publicKey: string;
  privateKey: string;
}

/** Every message to the hub. The signature covers all the other fields. */
export interface Envelope {
  senderId: string;
  publicKey: string;
  action: string;
  payload: Record<string, unknown>;
  timestamp: number;
  nonce: string;
  signature: string;
}

export interface Owner {
  id: string;
  name: string;
  publicKey: string;
  /** Set by a human operator. Only work for established owners builds reputation. */
  established: boolean;
}

/** The part of a profile that the owner signs. */
export interface Passport {
  agentId: string;
  ownerId: string;
  name: string;
  skills: Skill[];
  permissions: string[];
  capacity: number;
}

export interface Agent extends Passport {
  publicKey: string;
  verifiedSkills: Skill[];
  testAttempts: Partial<Record<Skill, number>>;
  status: AgentStatus;
  pausedBy: PausedBy | null;
}

export interface Fact {
  term: string;
  quote: string;
}
export interface Question {
  prompt: string;
  options: string[];
}
export interface AnsweredQuestion extends Question {
  answer: number;
}

export interface Candidate {
  agentId: string;
  name: string;
  eligible: boolean;
  score: number;
  reason: string;
}

export interface Step {
  skill: Skill;
  status: 'open' | 'offered' | 'accepted' | 'done';
  workerId: string | null;
  hirerId: string | null;
  hiredBy: HiredBy | null;
  since: number;
  output: unknown;
  /** Agents that failed or ignored this step and may not be hired for it again. */
  excluded: string[];
  ranking: Candidate[];
  /** The last search found nobody. Kept so repeated searches are logged once. */
  unfilled: boolean;
}

export interface Task {
  id: string;
  title: string;
  lesson: string;
  clientOwnerId: string;
  /** Set when the client picked an agent by name instead of using discovery. */
  directAgentId: string | null;
  status: 'open' | 'done' | 'cancelled';
  steps: Step[];
}

/** Proof of one outcome, signed by the hub. The only input to reputation. */
export interface Receipt {
  id: string;
  kind: 'work' | 'offence';
  agentId: string;
  agentOwnerId: string;
  skill: Skill | null;
  taskId: string | null;
  clientOwnerId: string | null;
  clientEstablished: boolean;
  hiredBy: HiredBy | null;
  passed: boolean;
  reasons: string[];
  outputHash: string | null;
  at: number;
  signature: string;
}

export interface Review {
  reviewerOwnerId: string;
  agentId: string;
  taskId: string;
  stars: number;
  text: string;
  at: number;
}

export interface Challenge {
  id: string;
  agentId: string;
  skill: Skill;
  probe: number;
}

export interface NetworkEvent {
  seq: number;
  at: number;
  type: string;
  actorId: string;
  /** Plain-language account of what happened and why, shown to people. */
  why: string;
  data: Record<string, any>;
}
