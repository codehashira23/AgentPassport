import { PERMISSION_FOR } from './checks.ts';
import type { Agent, Candidate, Skill } from './types.ts';

export interface DiscoveryRequest {
  skill: Skill;
  /** The client and everyone already on the task: nobody may check their own side's work. */
  involvedOwnerIds: string[];
  excludedAgentIds: string[];
  reputation: (agent: Agent) => number;
  load: (agent: Agent) => number;
}

function whyNot(agent: Agent, request: DiscoveryRequest): string | null {
  const { skill } = request;
  if (!agent.skills.includes(skill)) return `does not offer ${skill}`;
  if (agent.status !== 'active') return `is ${agent.status}`;
  if (!agent.verifiedSkills.includes(skill)) return `has not passed the ${skill} test`;
  if (!agent.permissions.includes(PERMISSION_FOR[skill])) return `is not allowed to ${PERMISSION_FOR[skill]}`;
  if (request.involvedOwnerIds.includes(agent.ownerId)) return 'shares an owner with someone already on this task';
  if (request.excludedAgentIds.includes(agent.agentId)) return 'already failed or ignored this step';
  if (request.load(agent) >= agent.capacity) return 'is fully booked';
  return null;
}

/**
 * Filter, then rank: 70% reputation in the skill, 20% specialism, 10% free capacity.
 * Specialism is 1 / verified skills, so claiming to do everything costs rank.
 */
export function rankCandidates(agents: Agent[], request: DiscoveryRequest): Candidate[] {
  return agents
    .map((agent): Candidate => {
      const base = { agentId: agent.agentId, name: agent.name };
      const problem = whyNot(agent, request);
      if (problem) return { ...base, eligible: false, score: 0, reason: problem };
      const reputation = request.reputation(agent);
      const specialism = 100 / agent.verifiedSkills.length;
      const free = 100 * (1 - request.load(agent) / agent.capacity);
      const score = Math.round((0.7 * reputation + 0.2 * specialism + 0.1 * free) * 10) / 10;
      const reason = `reputation ${reputation}, specialism ${Math.round(specialism)}, free capacity ${Math.round(free)}`;
      return { ...base, eligible: true, score, reason };
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score || (a.agentId < b.agentId ? -1 : 1));
}
