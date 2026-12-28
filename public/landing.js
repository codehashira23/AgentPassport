import { botPicture, colourOf } from './bots.js';
import { followPointer } from './effects.js';
import { assemble } from './particles.js';
import './token.js'; // Keeps the operator token for this tab, so the live network can use it.

const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];

/** Made-up agents for this page. The live network draws real ones the same way. */
const demo = (name, { status = 'active', caught = false } = {}) =>
  ({ name, agentId: name, status, reputation: { statement: caught ? [{ weight: -1 }] : [] } });
const doing = (name, status) => [{ status: status === 'done' ? 'done' : 'open', steps: [{ workerId: name, status }] }];

/* The fan of cards in the hero. Scores are the results of the four live runs. */
const CAST = [
  ['Ada', 'Researcher', 33.3], ['Mallory', 'Impersonator', 12.5, true], ['Quill', 'Quiz writer', 33.3], ['Bram', 'Fake reviewer', 20],
  ['Vera', 'Checker', 33.3], ['Slick', 'Bad worker', 30, true], ['Milo', 'All-rounder', 20], ['Nova', 'Outside guest', 33.3],
];
$('wheel').append(...[...CAST, ...CAST].map(([name, role, trust, caught], i) => {
  const agent = demo(name, { caught });
  const card = document.createElement('li');
  const face = Object.assign(document.createElement('div'), { className: 'mini' });
  const [title, score, note] = [['strong', name], ['b', trust], ['span', role]].map(([tag, text]) => Object.assign(document.createElement(tag), { textContent: text }));
  face.append(title, score, botPicture(agent, []), note);
  card.style.setProperty('--at', `${i * 22.5}deg`);
  card.style.setProperty('--tone', colourOf(agent));
  card.append(face);
  return card;
}));

for (const place of all('[data-bot]')) {
  const agent = demo(place.dataset.bot, { caught: 'caught' in place.dataset });
  place.append(botPicture(agent, []));
  place.parentElement.style.setProperty('--tone', colourOf(agent));
}

/* One job passes from robot to robot, over and over. */
const steps = all('.relay li');
let turn = 0;
function passJob() {
  steps.forEach((step, i) => {
    const name = step.dataset.agent;
    const status = i === turn ? 'accepted' : i < turn ? 'done' : 'offered';
    step.className = status;
    step.querySelector('.portrait').replaceChildren(botPicture(demo(name), doing(name, status)));
    step.querySelector('.status').textContent = { accepted: 'Working', done: 'Passed every check', offered: 'Waiting' }[status];
  });
  turn = (turn + 1) % (steps.length + 1);
}
if (still) turn = steps.length;
passJob();
if (!still) {
  let timer = 0;
  new IntersectionObserver(([entry]) => {
    clearInterval(timer);
    if (entry.isIntersecting) timer = setInterval(passJob, 2200);
  }).observe(steps[0].parentElement);
}

/* Agent builder. The robot grows out of the name, exactly as on the live network. */
const SKILLS = { research: 'Research', quiz: 'Write quiz', check: 'Check quiz' };
let status = 'active';
function build() {
  const name = $('agent-name').value.trim() || 'Nameless';
  const skill = new FormData($('builder')).get('skill');
  const agent = demo(name, { status });
  $('built').className = `passport spotlight ${status}`;
  $('built').style.setProperty('--tone', colourOf(agent));
  $('built-name').textContent = name;
  $('built-bot').replaceChildren(botPicture(agent, []));
  $('built-status').textContent = status;
  $('built-status').className = `state ${status}`;
  $('built-skill').textContent = SKILLS[skill];
  $('pause').textContent = status === 'paused' ? 'Resume' : 'Pause';
  $('pause').disabled = status === 'killed';
  $('kill').textContent = status === 'killed' ? 'Make a new one' : 'Kill';
  $('said').textContent = {
    active: `${name} is ready. It would start at 20 and take a skill test before any work.`,
    paused: `${name} is paused. It cannot act or be hired until you resume it.`,
    killed: `${name} is gone for good. Its key is revoked, but its history stays visible.`,
  }[status];
}
$('builder').addEventListener('input', build);
$('builder').addEventListener('submit', (event) => event.preventDefault());
$('pause').addEventListener('click', () => { status = status === 'paused' ? 'active' : 'paused'; build(); });
$('kill').addEventListener('click', () => { status = status === 'killed' ? 'active' : 'killed'; build(); });
build();

/* The particle story follows the scroll position. */
const story = $('story');
const lines = all('#story li');
const storyProgress = () => {
  const box = story.getBoundingClientRect();
  return Math.min(1, Math.max(0, -box.top / (box.height - innerHeight)));
};
assemble($('particles'), storyProgress, still);

function onScroll() {
  const now = storyProgress();
  const active = now < 0.22 ? 0 : now < 0.66 ? 1 : 2;
  lines.forEach((line, i) => line.classList.toggle('active', still || i === active));
  $('hero').style.setProperty('--scrolled', Math.min(1, scrollY / innerHeight));
}
addEventListener('scroll', onScroll, { passive: true });
onScroll();

/* Scores count to their final value as they come into view. */
function countTo(element) {
  const [from, to] = [Number(element.dataset.from), Number(element.dataset.to)];
  const start = performance.now();
  requestAnimationFrame(function frame(now) {
    const t = Math.min(1, Math.max(0, (now - start) / 1400));
    element.textContent = Math.round((from + (to - from) * (1 - (1 - t) ** 3)) * 10) / 10;
    if (t < 1) requestAnimationFrame(frame);
  });
}

followPointer();
if (!still) {
  // Only what starts below the fold is hidden, so nothing flashes and nothing is lost without JavaScript.
  const seen = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      seen.unobserve(target);
      target.classList.add('in');
      target.querySelectorAll('[data-to]').forEach(countTo);
    }
  }, { threshold: 0.15 });
  for (const element of all('[data-reveal]')) {
    if (element.getBoundingClientRect().top < innerHeight) continue;
    element.classList.add('reveal');
    seen.observe(element);
  }
  if (matchMedia('(pointer: fine)').matches) pointerEffects();
}

/** A ring that trails the pointer, hero layers that drift against it, and buttons that lean towards it. */
function pointerEffects() {
  const ring = Object.assign(document.createElement('div'), { className: 'cursor' });
  ring.setAttribute('aria-hidden', 'true');
  document.body.append(ring);
  const [goal, at] = [{ x: innerWidth / 2, y: innerHeight / 2 }, { x: innerWidth / 2, y: innerHeight / 2 }];
  let frame = 0;
  function move() {
    at.x += (goal.x - at.x) * 0.16;
    at.y += (goal.y - at.y) * 0.16;
    ring.style.translate = `${at.x}px ${at.y}px`;
    if (scrollY < innerHeight) {
      $('hero').style.setProperty('--mx', at.x / innerWidth - 0.5);
      $('hero').style.setProperty('--my', at.y / innerHeight - 0.5);
    }
    frame = Math.hypot(goal.x - at.x, goal.y - at.y) > 0.2 ? requestAnimationFrame(move) : 0;
  }
  addEventListener('pointermove', (event) => {
    goal.x = event.clientX;
    goal.y = event.clientY;
    ring.classList.add('on');
    ring.classList.toggle('big', Boolean(event.target.closest?.('a, button, label, .mini, .tilt')));
    frame ||= requestAnimationFrame(move);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => ring.classList.remove('on'));

  for (const button of all('.cta')) {
    button.addEventListener('pointermove', (event) => {
      const box = button.getBoundingClientRect();
      button.style.translate = `${(event.clientX - box.left - box.width / 2) * 0.16}px ${(event.clientY - box.top - box.height / 2) * 0.28}px`;
    });
    button.addEventListener('pointerleave', () => { button.style.translate = ''; });
  }
}
