/*
 * Small motion effects in plain JavaScript, inspired by React Bits by David Haz
 * (https://reactbits.dev): CountUp, DecryptedText and SpotlightCard. The matching
 * StarBorder and AnimatedList styles are in style.css. See docs/THIRD-PARTY.md.
 */
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const GLYPHS = 'abcdef0123456789';

const scores = new Map();
let scoreFrame = 0;

/** Text for a score that rolls to its new value, even if the page redraws half way. */
export function rollingScore(key, value) {
  const known = scores.get(key);
  if (!known || reduced.matches) scores.set(key, { shown: value, from: value, to: value, start: 0 });
  else if (known.to !== value) {
    scores.set(key, { shown: known.shown, from: known.shown, to: value, start: performance.now() });
    scoreFrame ||= requestAnimationFrame(rollScores);
  }
  return format(scores.get(key).shown);
}

const format = (value) => String(Math.round(value * 10) / 10);

function rollScores(now) {
  let moving = false;
  for (const [key, score] of scores) {
    if (score.shown === score.to) continue;
    const t = Math.min(1, Math.max(0, (now - score.start) / 900));
    score.shown = t === 1 ? score.to : score.from + (score.to - score.from) * (1 - (1 - t) ** 3);
    for (const element of document.querySelectorAll(`[data-score="${CSS.escape(key)}"]`)) element.textContent = format(score.shown);
    moving ||= t < 1;
  }
  scoreFrame = moving ? requestAnimationFrame(rollScores) : 0;
}

/** Reveal text from left to right out of random characters. `find` returns the element, which may be redrawn. */
export function decrypt(find, text) {
  if (reduced.matches) return;
  const start = performance.now();
  const frame = (now) => {
    const element = find();
    if (!element || element.dataset.text !== text) return;
    const settled = Math.floor(((now - start) / 600) * text.length);
    element.textContent = text.slice(0, settled) + [...text.slice(settled)].map(() => GLYPHS[Math.floor(Math.random() * GLYPHS.length)]).join('');
    if (settled < text.length) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/**
 * Tell any element with the "spotlight" class where the pointer is, for its light and tilt.
 * The values go on the parent, because the element itself may be redrawn at any moment.
 */
export function followPointer() {
  document.addEventListener('pointermove', (event) => {
    const card = event.target.closest?.('.spotlight');
    if (!card) return;
    const box = card.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    const { style } = card.parentElement;
    style.setProperty('--x', `${x}px`);
    style.setProperty('--y', `${y}px`);
    style.setProperty('--turn-x', x / box.width - 0.5);
    style.setProperty('--turn-y', y / box.height - 0.5);
  }, { passive: true });
}

/** Keep a looping animation in step when its element is redrawn. */
export function inStep(element, duration) {
  element.style.animationDelay = `-${performance.now() % duration}ms`;
  return element;
}
