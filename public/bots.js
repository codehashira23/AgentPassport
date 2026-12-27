import { inStep } from './effects.js';

const NS = 'http://www.w3.org/2000/svg';

export function s(tag, attributes = {}, ...children) {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  element.append(...children.filter((child) => child != null));
  return element;
}

const COLOURS = ['#8ecbff', '#c7b5ff', '#ffb3d1', '#8fe3e0', '#ffc9a3', '#f7d584'];
const CORNERS = [17, 8, 13];
const TOPS = [
  (fill) => [s('path', { d: 'M0 -26 V-33', class: 'line' }), s('circle', { cy: -35, r: 3.5, fill })],
  (fill) => [s('path', { d: 'M-19 -20 L-17 -36 L-5 -26 Z M19 -20 L17 -36 L5 -26 Z', fill, class: 'ears' })],
  (fill) => [s('path', { d: 'M-9 -26 L-13 -33 M9 -26 L13 -33', class: 'line' }), s('circle', { cx: -14, cy: -35, r: 3, fill }), s('circle', { cx: 14, cy: -35, r: 3, fill })],
  (fill) => [s('path', { d: 'M0 -25 C-2 -36 -12 -36 -13 -34 C-11 -27 -5 -27 0 -25 C2 -36 12 -36 13 -34 C11 -27 5 -27 0 -25 Z', fill })],
];
const EYES = [
  () => [s('circle', { cx: -8, cy: -9, r: 4 }), s('circle', { cx: 8, cy: -9, r: 4 })],
  () => [s('rect', { x: -11, y: -14.5, width: 6, height: 11, rx: 3 }), s('rect', { x: 5, y: -14.5, width: 6, height: 11, rx: 3 })],
  () => [s('rect', { x: -13, y: -12, width: 10, height: 6.5, rx: 3.2 }), s('rect', { x: 3, y: -12, width: 10, height: 6.5, rx: 3.2 })],
];
const line = (d) => s('path', { d, class: 'stroke' });
const MOODS = {
  asleep: () => [line('M-12 -9 Q-8 -5 -4 -9 M4 -9 Q8 -5 12 -9')],
  dead: () => [line('M-11 -12 L-5 -6 M-5 -12 L-11 -6 M5 -12 L11 -6 M11 -12 L5 -6')],
  happy: () => [line('M-12 -7 Q-8 -14 -4 -7 M4 -7 Q8 -14 12 -7')],
};
const MOUTHS = { asleep: 'M-2 0 H2', dead: 'M-4 1 H4', guilty: 'M-4 1.5 Q0 -2.5 4 1.5', happy: 'M-5 -2 Q0 4 5 -2', awake: 'M-3.5 -1 Q0 2 3.5 -1' };

/** The step an agent is doing right now, if any. */
export const workOf = (agentId, tasks) =>
  tasks.find((t) => t.status === 'open')?.steps.find((step) => step.workerId === agentId && step.status === 'accepted');

function moodOf(agent, task, working) {
  if (agent.status === 'killed') return 'dead';
  if (agent.status === 'paused') return 'asleep';
  if (agent.reputation.statement.some((entry) => entry.weight < 0)) return 'guilty';
  if (!working && task?.steps.some((step) => step.workerId === agent.agentId && step.status === 'done')) return 'happy';
  return 'awake';
}

const seedOf = (name) => [...name].reduce((sum, letter) => (Math.imul(sum, 199) + letter.codePointAt(0)) >>> 0, 7);

/** The colour of an agent's robot, for its card. */
export const colourOf = (agent) => COLOURS[seedOf(agent.name) % 6];

/** A robot about 70 units tall, centred on 0,0. The look comes from the name, so it stays the same in every run. */
export function bot(agent, tasks) {
  const seed = seedOf(agent.name);
  const fill = colourOf(agent);
  const working = workOf(agent.agentId, tasks);
  const mood = moodOf(agent, tasks.at(-1), working);
  const eyes = s('g', { class: 'eyes' }, ...(MOODS[mood] ?? EYES[(seed >>> 5) % 3])());
  return s('g', { class: `bot ${mood}${working ? ' working' : ''}` },
    s('rect', { x: -15, y: 8, width: 30, height: 25, rx: 10, fill }),
    s('g', { class: 'head' },
      ...TOPS[(seed >>> 3) % 4](fill),
      s('rect', { x: -28, y: -14, width: 56, height: 12, rx: 5, fill, class: 'ears' }),
      s('rect', { x: -24, y: -27, width: 48, height: 37, rx: CORNERS[(seed >>> 7) % 3], fill }),
      s('rect', { x: -19, y: -21, width: 38, height: 26, rx: 10, class: 'face' }),
      MOODS[mood] ? eyes : inStep(eyes, working ? 1600 : 4200),
      s('path', { d: MOUTHS[mood], class: 'stroke' }),
      mood === 'guilty' ? line('M-13 -17 L-5 -14.5 M13 -17 L5 -14.5') : null),
    working ? s('g', { class: 'laptop' },
      s('rect', { x: -19, y: 11, width: 38, height: 22, rx: 3, class: 'lid' }),
      s('circle', { cy: 22, r: 3, class: 'logo' }),
      s('rect', { x: -25, y: 32, width: 50, height: 4, rx: 2, class: 'base' })) : null,
    ...[-1, 1].map((side) => {
      const hand = s('circle', { cx: side * (working ? 22 : 18), cy: working ? 29 : 22, r: 4.5, fill, class: `hand ${side < 0 ? 'left' : 'right'}` });
      return working ? inStep(hand, 360) : hand;
    }),
    mood === 'asleep' ? s('text', { x: 20, y: -26, class: 'zzz' }, 'z z') : null);
}

/** The same robot as a small standalone picture. */
export const botPicture = (agent, tasks) =>
  s('svg', { viewBox: '-34 -42 68 78', class: 'bot-picture', 'aria-hidden': 'true' }, bot(agent, tasks));
