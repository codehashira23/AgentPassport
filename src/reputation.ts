import type { Receipt, Skill } from './types.ts';

/** One line of an agent's reputation statement: a receipt, what it counted for, and why. */
export interface StatementLine {
  receiptId: string;
  skill: Skill | null;
  passed: boolean;
  weight: number;
  why: string;
}

export interface Reputation {
  overall: number;
  bySkill: Partial<Record<Skill, number>>;
  statement: StatementLine[];
}

/** New agents start at 20. One failure outweighs three passes. */
export const score = (good: number, bad: number) => Math.round((1000 * (1 + good)) / (5 + good + 3 * bad)) / 10;

function whyIgnored(receipt: Receipt): string | null {
  if (receipt.agentOwnerId === receipt.clientOwnerId) return 'Not counted: client and agent have the same owner';
  if (!receipt.clientEstablished) return 'Not counted: the client is not an established owner';
  if (receipt.hiredBy !== 'discovery') return 'Not counted: the client picked this agent by name';
  return null;
}

/**
 * Pure function of signed receipts: no reviews, no agent opinions, no stored score.
 * Anyone holding the receipts can repeat this calculation.
 */
export function reputationOf(agentId: string, verifiedSkills: Skill[], receipts: Receipt[]): Reputation {
  const good: Partial<Record<Skill, number>> = {};
  const bad: Partial<Record<Skill, number>> = {};
  const passesPerClient = new Map<string, number>();
  let offences = 0;

  const statement = receipts.filter((r) => r.agentId === agentId).map((receipt): StatementLine => {
    const line = { receiptId: receipt.id, skill: receipt.skill, passed: receipt.passed };
    if (receipt.kind === 'offence' || !receipt.skill) {
      offences += 1;
      return { ...line, weight: -3, why: `Offence: ${receipt.reasons.join('; ')}` };
    }
    const ignored = whyIgnored(receipt);
    if (ignored) return { ...line, weight: 0, why: ignored };
    if (!receipt.passed) {
      bad[receipt.skill] = (bad[receipt.skill] ?? 0) + 1;
      return { ...line, weight: -3, why: `Failed check: ${receipt.reasons.join('; ')}` };
    }
    const key = `${receipt.skill}:${receipt.clientOwnerId}`;
    const nth = (passesPerClient.get(key) ?? 0) + 1;
    passesPerClient.set(key, nth);
    good[receipt.skill] = (good[receipt.skill] ?? 0) + 1 / nth;
    const why = nth === 1 ? 'Passed for a new client' : `Passed, pass number ${nth} for the same client`;
    return { ...line, weight: Math.round(100 / nth) / 100, why };
  });

  const bySkill: Partial<Record<Skill, number>> = {};
  for (const skill of verifiedSkills) bySkill[skill] = score(good[skill] ?? 0, (bad[skill] ?? 0) + offences);
  const scores = Object.values(bySkill);
  const overall = scores.length
    ? Math.round((10 * scores.reduce((sum, s) => sum + s, 0)) / scores.length) / 10
    : score(0, offences);
  return { overall, bySkill, statement };
}
