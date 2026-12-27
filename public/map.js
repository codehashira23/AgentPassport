import { bot, s, workOf } from './bots.js';
import { inStep, rollingScore } from './effects.js';

const WIDTH = 800;
const HEIGHT = 440;
const CENTRE = { x: WIDTH / 2, y: HEIGHT / 2 - 12 };
const RADIUS = 46;
const DOING = { research: 'researching', quiz: 'writing the quiz', check: 'checking the quiz' };
const VERBS = { research: '1 Research', quiz: '2 Write quiz', check: '3 Check quiz' };
const drawnLinks = new Set();

/** Agents sit on an oval around the client, in joining order, starting top left. */
function layout(agents) {
  return new Map(agents.map((agent, i) => {
    const angle = -Math.PI * 0.8 + (2 * Math.PI * i) / agents.length;
    return [agent.agentId, { x: CENTRE.x + 285 * Math.cos(angle), y: CENTRE.y + 128 * Math.sin(angle) }];
  }));
}

/** A curved line that stops at the edge of each circle. */
function link(task, step, from, to) {
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const unit = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  const a = { x: from.x + unit.x * (RADIUS + 6), y: from.y + unit.y * (RADIUS + 6) };
  const b = { x: to.x - unit.x * (RADIUS + 10), y: to.y - unit.y * (RADIUS + 10) };
  const bend = { x: (a.x + b.x) / 2 - unit.y * 34, y: (a.y + b.y) / 2 + unit.x * 34 };
  const middle = { x: (a.x + 2 * bend.x + b.x) / 4, y: (a.y + 2 * bend.y + b.y) / 4 };
  const path = `M${a.x} ${a.y} Q${bend.x} ${bend.y} ${b.x} ${b.y}`;
  const key = `${task.id}:${step.skill}:${step.workerId}`;
  const isNew = !drawnLinks.has(key);
  drawnLinks.add(key);
  const active = step.status !== 'done' && task.status === 'open';
  return s('g', { class: `link ${step.status} ${step.hiredBy}${isNew ? ' new' : ''}` },
    s('path', { d: path, class: 'wire', pathLength: 100 }),
    active ? inStep(s('path', { d: path, class: 'pulse', pathLength: 100 }), 1400) : null,
    s('text', { x: middle.x, y: middle.y + 4, 'text-anchor': 'middle' }, VERBS[step.skill]));
}

function node(agent, tasks, at, selected, onSelect) {
  const { agentId: id, name, status, pausedBy, reputation } = agent;
  const accused = reputation.statement.some((line) => line.weight < 0);
  const work = workOf(id, tasks);
  const note = pausedBy === 'network' ? 'paused by the network' : status !== 'active' ? status : work ? DOING[work.skill] : null;
  const group = s('g', { class: `node ${status}${accused ? ' accused' : ''}${selected ? ' selected' : ''}`, transform: `translate(${at.x} ${at.y})` },
    s('circle', { r: RADIUS, class: 'body' }),
    s('circle', { r: RADIUS, class: 'ring', pathLength: 100, 'stroke-dasharray': `${reputation.overall} 100`, transform: 'rotate(-90)' }),
    bot(agent, tasks),
    s('text', { class: 'name', y: 68, 'text-anchor': 'middle' }, `${name} `, s('tspan', { class: 'value', 'data-score': id }, rollingScore(id, reputation.overall))),
    note ? s('text', { class: 'flag', y: 84, 'text-anchor': 'middle' }, note) : null);
  group.addEventListener('click', () => onSelect(id));
  return group;
}

/** The network as a picture. The agent list next to it offers the same information and controls as text. */
export function drawMap(state, selectedId, onSelect) {
  const places = layout(state.agents);
  const task = state.tasks.at(-1);
  const steps = task ? task.steps.filter((step) => step.workerId) : [];
  const client = task && s('g', { class: 'client', transform: `translate(${CENTRE.x} ${CENTRE.y})` },
    s('rect', { x: -100, y: -30, width: 200, height: 60, rx: 10 }),
    s('text', { 'text-anchor': 'middle', y: -7, class: 'role' }, 'Client'),
    s('text', { 'text-anchor': 'middle', y: 17, class: 'client-name' }, task.clientName));
  return s('svg', { viewBox: `50 10 ${WIDTH - 100} ${HEIGHT - 20}`, 'aria-hidden': 'true', class: 'map' },
    s('ellipse', { cx: CENTRE.x, cy: CENTRE.y, rx: 285, ry: 128, class: 'orbit' }),
    ...steps.map((step) => link(task, step, places.get(step.hirerId) ?? CENTRE, places.get(step.workerId))),
    client,
    ...state.agents.map((agent) => node(agent, state.tasks, places.get(agent.agentId), agent.agentId === selectedId, onSelect)));
}
