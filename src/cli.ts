import { Network } from './network.ts';
import { appendTo, loadHubKeys, newLogFile } from './persistence.ts';
import { isScenario, SCENARIOS } from './scenarios.ts';
import type { Report, ScenarioName } from './scenarios.ts';
import { loadModel, ollamaThink } from './skills.ts';
import { World } from './world.ts';

const DATA_DIR = 'data';

function print(report: Report, world: World, logFile: string): void {
  console.log(`\n=== ${report.title} ===\n`);
  for (const event of world.network.events) console.log(`${String(event.seq).padStart(4)}  ${event.why}`);
  if (report.tried.length) console.log('\nWhat the bad agent tried, and what happened:');
  for (const { attempt, response, held } of report.tried) console.log(`  [${held ? 'stopped' : 'GOT THROUGH'}] ${attempt}\n      ${response}`);
  console.log('\nReputation:');
  for (const { name, before, after } of report.reputation) console.log(`  ${name.padEnd(8)} ${before} -> ${after}`);
  console.log(`\nResult: ${report.outcome}\nFull log: ${logFile}`);
}

const requested = process.argv[2];
const names: ScenarioName[] = requested === 'attacks' ? ['impersonation', 'fake-reviews', 'bad-work'] : isScenario(requested) ? [requested] : [];
if (!names.length) {
  console.error(`Usage: node src/cli.ts <${Object.keys(SCENARIOS).join(' | ')} | attacks>`);
  process.exit(2);
}

const model = process.env.OLLAMA_MODEL;
if (model) await loadModel(model);
for (const name of names) {
  const logFile = newLogFile(DATA_DIR, name);
  const network = new Network({ hubKeys: loadHubKeys(DATA_DIR), save: appendTo(logFile) });
  const world = new World(network, { think: model ? ollamaThink(model) : undefined });
  const report = await SCENARIOS[name](world);
  print(report, world, logFile);
  if (!report.success) process.exitCode = 1;
}
