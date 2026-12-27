import { join } from 'node:path';
import { Network } from './network.ts';
import { latestLogFile, loadHubKeys, readLog } from './persistence.ts';

/** Rebuild a network from its log and recompute every score from signed receipts. */
const file = process.argv[2] ?? latestLogFile('data');
if (!file) {
  console.error('No log found. Run "npm run demo" first.');
  process.exit(2);
}
try {
  const network = new Network({ hubKeys: loadHubKeys('data'), history: readLog(file) });
  console.log(`${join(file)}\n${network.events.length} events replayed, ${network.receipts.length} receipt signatures valid.\n`);
  for (const agent of network.agents.values()) {
    const { overall, statement } = network.reputationOf(agent.agentId);
    console.log(`${agent.name}: ${overall}`);
    for (const line of statement) console.log(`   ${String(line.weight).padStart(5)}  ${line.skill ?? 'conduct'}: ${line.why}`);
  }
} catch (error) {
  console.error(`Verification failed: ${(error as Error).message}`);
  process.exit(1);
}
