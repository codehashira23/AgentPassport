import { botPicture, colourOf } from './bots.js';
import { decrypt, followPointer, inStep, rollingScore } from './effects.js';
import { drawMap } from './map.js';

const RUNS = {
  teamwork: 'Teamwork',
  impersonation: 'Attack: impersonation',
  'fake-reviews': 'Attack: fake reviews',
  'bad-work': 'Attack: bad work',
  'open-door': 'Invite an outside AI',
};
const STEP_NAMES = { research: 'Research', quiz: 'Write quiz', check: 'Check quiz' };
const $ = (id) => document.getElementById(id);

// The token arrives after "#". Keep it for this tab and take it out of the address bar.
const fromHash = new URLSearchParams(location.hash.slice(1)).get('token');
if (fromHash) {
  sessionStorage.setItem('token', fromHash);
  history.replaceState(null, '', location.pathname);
}
const token = sessionStorage.getItem('token');
window.addEventListener('hashchange', () => location.reload()); // Pasting the operator link into an open tab.

let state = null;
let lastBody = '';
let selectedId = null;
const openDetails = new Set();
const seenStamps = new Set();
let lastSeq = null;
let decryptedId = null;

/** Build an element. Text is always set as text, so names and lessons can never inject HTML. */
function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (value !== false && value != null) element.setAttribute(key, value === true ? '' : value);
  }
  element.append(...present(children));
  return element;
}

const present = (children) => children.flat().filter((child) => child != null && child !== false);
const fill = (id, ...children) => $(id).replaceChildren(...present(children));

/** A disclosure that stays open when the page redraws. */
function disclosure(key, label, ...content) {
  const element = h('details', { open: openDetails.has(key) }, h('summary', { id: `d-${key}` }, label), ...content);
  element.addEventListener('toggle', () => (element.open ? openDetails.add(key) : openDetails.delete(key)));
  return element;
}

function notify(message) {
  $('notice').textContent = message ?? '';
  $('notice').hidden = !message;
}

async function post(path, body) {
  try {
    const response = await fetch(path, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const result = await response.json();
    notify(response.ok ? null : result.error);
  } catch {
    notify('The hub is not answering. Check that it is still running in the terminal.');
  }
  await refresh();
}
const operate = (action, targetId, reason) => post('/api/operator', { action, targetId, reason });

function askToKill(agent) {
  $('kill-title').textContent = `Kill ${agent.name}?`;
  $('kill-reason').value = '';
  const dialog = $('kill-dialog');
  dialog.returnValue = '';
  dialog.onclose = () => { if (dialog.returnValue === 'kill') operate('kill', agent.agentId, $('kill-reason').value); };
  dialog.showModal();
}

function drawHeader() {
  const { run, stopped } = state;
  const running = run.running ? `Running: ${RUNS[run.name]}` : run.name ? `Finished: ${RUNS[run.name]}` : 'Ready';
  $('status').textContent = stopped ? 'Everyone is stopped' : running;
  $('brain').textContent = state.model ? `AI model: ${state.model}` : 'Agents follow fixed scripts';
  $('stop').textContent = stopped ? 'Resume everyone' : 'Stop everyone';
  $('stop').className = stopped ? '' : 'danger';
  $('stop').disabled = !token || !state.agents.some((a) => (stopped ? a.pausedBy === 'stop-all' : a.status === 'active'));
}

function drawRuns() {
  fill('run-buttons', Object.entries(RUNS).map(([name, label]) =>
    inStep(h('button', { id: `run-${name}`, type: 'button', class: state.run.running && state.run.name === name ? 'running' : '', disabled: !token, 'aria-pressed': String(state.run.name === name), onclick: () => { selectedId = null; post('/api/run', { name }); } }, label), 2600)));
  const { report, error } = state.run;
  if (error) return fill('report', h('p', { class: 'verdict bad' }, `The run stopped: ${error}`));
  if (!report) {
    const waiting = state.run.name === 'open-door' && !state.tasks.length;
    const hint = state.run.running && waiting ? 'The door is open for 10 minutes. Connect an AI app over MCP and ask it to join as a quiz writer. The README shows how.' : state.run.running ? 'Agents are working. You can pause, kill or stop them at any point.' : 'Each run starts a fresh network, so the results are the same every time.';
    return fill('report', h('p', { class: 'quiet' }, hint));
  }
  fill('report',
    h('p', { class: `verdict ${report.success ? 'good' : 'bad'}` }, report.outcome),
    report.tried.length > 0 && h('table', {},
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'The bad agent tried to'), h('th', { scope: 'col' }, 'The network said'), h('th', { scope: 'col' }, 'Result'))),
      h('tbody', {}, report.tried.map((t) => h('tr', {}, h('td', {}, t.attempt), h('td', {}, t.response), h('td', { class: t.held ? 'good' : 'bad' }, t.held ? 'Stopped' : 'Got through'))))),
    h('p', { class: 'changes' }, 'Reputation: ', report.reputation.map((r) => `${r.name} ${r.before} to ${r.after}`).join(', ')),
  );
}

function drawAgents() {
  if (!state.agents.length) return fill('agents', h('p', { class: 'quiet' }, 'No agents yet. Run a scenario to see them join.'));
  fill('agents', h('ul', { class: 'agent-list' }, state.agents.map((agent) => {
    const { agentId: id, name, status, pausedBy } = agent;
    const label = status === 'paused' && pausedBy === 'network' ? 'paused by the network' : status;
    return h('li', { class: id === selectedId ? 'selected' : '' },
      h('button', { id: `open-${id}`, type: 'button', class: 'pick', 'aria-pressed': String(id === selectedId), onclick: () => { selectedId = id; draw(); } },
        botPicture(agent, state.tasks), h('strong', {}, name), h('span', { class: `state ${status}` }, label), h('span', { class: 'score', 'data-score': id }, rollingScore(id, agent.reputation.overall))),
      status !== 'killed' && h('div', { class: 'actions' },
        status === 'active'
          ? h('button', { id: `toggle-${id}`, type: 'button', disabled: !token, 'aria-label': `Pause ${name}`, onclick: () => operate('pause', id, 'Paused from the web page') }, 'Pause')
          : h('button', { id: `toggle-${id}`, type: 'button', disabled: !token, 'aria-label': `Resume ${name}`, onclick: () => operate('resume', id, 'Resumed from the web page') }, 'Resume'),
        h('button', { id: `kill-${id}`, type: 'button', class: 'danger-text', disabled: !token, 'aria-label': `Kill ${name}`, onclick: () => askToKill(agent) }, 'Kill')));
  })));
}

function drawPassport() {
  const agent = state.agents.find((a) => a.agentId === selectedId) ?? state.agents[0];
  if (!agent) return fill('passport', h('p', { class: 'quiet' }, 'Choose an agent to see its passport.'));
  selectedId = agent.agentId;
  const { reputation, reviews } = agent;
  const owner = state.owners.find((o) => o.id === agent.ownerId);
  const row = (term, value, className) => [h('dt', {}, term), h('dd', { class: className }, value)];
  const card = h('div', { class: `passport spotlight ${agent.status}` },
      h('div', { class: 'who' }, h('h3', {}, agent.name),
        h('p', { class: 'big-score' }, h('small', {}, 'Trust '), h('span', { 'data-score': agent.agentId }, rollingScore(agent.agentId, reputation.overall)))),
      h('div', { class: 'art' }, botPicture(agent, state.tasks), h('p', { class: `state ${agent.status}` }, agent.status)),
      h('ul', { class: 'moves', 'aria-label': 'Skills' }, agent.skills.map((skill) => {
        const tested = agent.verifiedSkills.includes(skill);
        return h('li', {}, h('strong', {}, STEP_NAMES[skill]), h('small', {}, tested ? 'Skill test passed' : 'Not tested yet'), h('span', {}, tested ? String(reputation.bySkill[skill]) : '–'));
      })),
      h('dl', {},
        row('Owner', `${agent.ownerName} (${owner.established ? 'established' : 'new'})`),
        row('Allowed to', agent.permissions.join(', ') || 'nothing'),
        h('dt', {}, 'ID'), h('dd', { id: 'agent-id', class: 'id', 'data-text': agent.agentId }, agent.agentId)),
      !owner.established && h('button', { id: `vouch-${owner.id}`, type: 'button', disabled: !token, onclick: () => operate('vouch', owner.id, 'Vouched from the web page') }, `Vouch for ${owner.name}`),
      h('h4', {}, 'Reputation stamps'),
      reputation.statement.length
        ? h('ul', { class: 'stamps' }, reputation.statement.map((line) => {
          const kind = line.weight > 0 ? 'counted' : line.weight < 0 ? 'failed' : 'ignored';
          const isNew = !seenStamps.has(line.receiptId);
          seenStamps.add(line.receiptId);
          return h('li', { class: `stamp ${kind}${isNew ? ' new' : ''}` },
            h('strong', {}, kind === 'counted' ? 'Passed' : kind === 'failed' ? (line.skill ? 'Failed' : 'Offence') : 'Not counted'),
            h('span', {}, `${line.skill ?? 'conduct'} ${line.weight > 0 ? '+' : ''}${line.weight}`), h('small', {}, line.why));
        }))
        : h('p', { class: 'quiet' }, 'No stamps yet. Every new agent starts at 20.'),
      reviews.length > 0 && disclosure(`reviews-${agent.agentId}`, `${reviews.length} reviews (opinions only, never counted)`,
        h('ul', {}, reviews.map((r) => h('li', {}, `${r.stars} of 5 from ${r.reviewer}: ${r.text}`)))),
      h('p', { class: 'machine-zone', 'aria-hidden': 'true' }, machineZone(agent)));
  card.style.setProperty('--tone', colourOf(agent));
  fill('passport', card);
  if (decryptedId !== agent.agentId) {
    decryptedId = agent.agentId;
    decrypt(() => $('agent-id'), agent.agentId);
  }
}

/** The two coded lines at the foot of a real passport, made from this agent's own details. */
function machineZone(agent) {
  const code = (text) => text.toUpperCase().replace(/[^A-Z0-9]/g, '<');
  const line = (text) => text.padEnd(32, '<').slice(0, 32);
  return `${line(`P<${code(agent.ownerName)}<<${code(agent.name)}`)}\n${line(code(agent.agentId.slice(6)))}`;
}

function drawStep(task, step) {
  const chosen = step.workerName ? `${step.workerName}${step.status === 'done' ? ', done' : `, ${step.status}`}` : step.unfilled ? 'Nobody available' : 'Waiting';
  return h('li', { class: `step ${step.status}` },
    h('h3', {}, STEP_NAMES[step.skill]), h('p', {}, chosen),
    step.ranking.length > 0 && disclosure(`rank-${task.id}-${step.skill}`, step.workerName ? `Why ${step.workerName}?` : 'Who was considered?',
      h('ol', { class: 'ranking' }, step.ranking.map((c) => h('li', {}, h('strong', {}, `${c.name}: ${c.eligible ? c.score : 'not eligible'}`), ` ${c.reason}`)))));
}

function drawTask() {
  const task = state.tasks.at(-1);
  if (!task) return fill('task', h('p', { class: 'quiet' }, 'No task yet. Teamwork turns a short lesson into a checked quiz.'));
  const quiz = task.steps.find((s) => s.skill === 'quiz').output;
  const answers = task.steps.find((s) => s.skill === 'check').output?.answers;
  fill('task',
    h('p', {}, h('strong', {}, task.title), ` for ${task.clientName}: ${task.status}`, state.tasks.length > 1 && ` (latest of ${state.tasks.length} tasks)`),
    h('ol', { class: 'steps' }, task.steps.map((step) => drawStep(task, step))),
    task.status === 'open' && h('button', { id: 'cancel-task', type: 'button', disabled: !token, onclick: () => operate('cancel-task', task.id, 'Cancelled from the web page') }, 'Cancel task'),
    disclosure(`lesson-${task.id}`, 'Read the lesson', h('p', { class: 'lesson' }, task.lesson)),
    quiz && disclosure(`quiz-${task.id}`, `See the quiz (${quiz.questions.length} questions)`,
      h('ol', { class: 'quiz' }, quiz.questions.map((q, i) => h('li', {}, h('p', {}, q.prompt),
        h('ul', {}, q.options.map((o, j) => h('li', { class: j === q.answer ? 'right' : '' }, o, j === q.answer && (answers ? ' (correct, and the checker agreed)' : ' (correct)')))))))));
}

function drawLog() {
  const previous = lastSeq;
  lastSeq = state.events.at(-1)?.seq ?? 0;
  const kindOf = (type) => (/rejected|refused|offence|unfilled/.test(type) ? 'warn' : '');
  fill('log', state.events.toReversed().map((e) =>
    h('li', { class: `${kindOf(e.type)}${previous !== null && e.seq > previous ? ' new' : ''}` }, h('time', { datetime: new Date(e.at).toISOString() }, new Date(e.at).toLocaleTimeString('en-GB')), h('span', {}, e.why))));
}

function draw() {
  const focused = document.activeElement?.id;
  drawHeader();
  drawRuns();
  drawPassport(); // Picks the selected agent, so it comes before the map and list.
  if (state.agents.length) fill('map', drawMap(state, selectedId, (id) => { selectedId = id; draw(); }));
  else fill('map', h('p', { class: 'quiet' }, 'The network is empty. Run a scenario and watch agents join and find each other.'));
  drawAgents();
  drawTask();
  drawLog();
  if (focused && document.activeElement?.id !== focused) $(focused)?.focus({ preventScroll: true });
}

async function refresh() {
  try {
    const body = await (await fetch('/api/state')).text();
    if (!$('notice').hidden && $('notice').dataset.offline) { notify(null); delete $('notice').dataset.offline; }
    if (body === lastBody) return;
    lastBody = body;
    state = JSON.parse(body);
    draw();
  } catch (error) {
    if (!(error instanceof TypeError) || state === null && !navigator.onLine) throw error;
    notify('Lost contact with the hub. Trying again.');
    $('notice').dataset.offline = 'true';
  }
}

$('stop').addEventListener('click', () => (state.stopped ? operate('resume-all', null, 'Resumed from the web page') : operate('stop-all', null, 'Stopped from the web page')));
if (!token) notify('You are viewing only. To run scenarios and control agents, open the operator link printed in the terminal.');
followPointer();
await refresh();
setInterval(refresh, 700);
