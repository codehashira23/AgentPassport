import { createKeys } from '../src/identity.ts';
import { Network, Refusal } from '../src/network.ts';
import type { NetworkEvent } from '../src/types.ts';
import { World } from '../src/world.ts';

export const LESSON = {
  title: 'Water cycle',
  lesson:
    'Water moves around the planet all the time. Evaporation is the change from liquid to gas. Condensation is the change from gas to liquid. ' +
    'Precipitation is water that falls from clouds. Groundwater is water stored in rock and soil. Runoff is water that flows over land.',
};

export function setup(clock?: () => number) {
  const hubKeys = createKeys();
  const log: string[] = [];
  const network = new Network({ hubKeys, clock, save: (event) => log.push(JSON.stringify(event)) });
  const history = () => log.map((line) => JSON.parse(line) as NetworkEvent);
  return { hubKeys, network, world: new World(network), history };
}

/** One established client and three specialists, each with a different established owner. */
export async function setupTeam(clock?: () => number) {
  const base = setup(clock);
  const { world } = base;
  const client = await world.addOwner('School', { established: true });
  const ada = await world.addAgent(await world.addOwner('Owner A', { established: true }), 'Ada', ['research']);
  const quill = await world.addAgent(await world.addOwner('Owner Q', { established: true }), 'Quill', ['quiz']);
  const vera = await world.addAgent(await world.addOwner('Owner V', { established: true }), 'Vera', ['check']);
  return { ...base, client, ada, quill, vera };
}

export const refusedWith = (code: string) => (error: unknown) => error instanceof Refusal && error.code === code;
