import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SCENARIOS } from '../src/scenarios.ts';
import type { ScenarioName } from '../src/scenarios.ts';
import { setup } from './helpers.ts';

const EXPECTED: Record<ScenarioName, Record<string, [number, number]>> = {
  teamwork: { Ada: [20, 33.3], Quill: [20, 33.3], Vera: [20, 33.3], Milo: [20, 20] },
  impersonation: { Ada: [33.3, 33.3], Mallory: [20, 12.5] },
  'fake-reviews': { Bram: [20, 20] },
  'bad-work': { Slick: [42.9, 30], Quill: [20, 42.9] },
};

for (const [name, run] of Object.entries(SCENARIOS)) {
  test(`scenario: ${name}`, async () => {
    const report = await run(setup().world);
    assert.ok(report.success, JSON.stringify(report, null, 2));
    const actual = Object.fromEntries(report.reputation.map((r) => [r.name, [r.before, r.after]]));
    assert.deepEqual(actual, EXPECTED[name as ScenarioName]);
  });
}
