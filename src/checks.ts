import type { AnsweredQuestion, Fact, Question, Skill, Task } from './types.ts';

export const SKILLS: Skill[] = ['research', 'quiz', 'check'];
export const PERMISSION_FOR: Record<Skill, string> = {
  research: 'read:lesson',
  quiz: 'write:quiz',
  check: 'read:quiz',
};
export const BLANK = '____';
export const MAX_TEST_ATTEMPTS = 3;
const MIN_FACTS = 4;

export interface StepInput {
  lesson?: string;
  facts?: Fact[];
  questions?: Question[];
}
/** What the hub knows and the worker does not see. */
interface AnswerKey {
  questions?: AnsweredQuestion[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (output: unknown, key: string): unknown[] =>
  isObject(output) && Array.isArray(output[key]) ? output[key] : [];
const occurrences = (text: string, part: string) => text.toLowerCase().split(part.toLowerCase()).length - 1;
const hasDuplicates = (items: string[]) => new Set(items.map((i) => i.toLowerCase())).size !== items.length;

/** Hide the term in its quote. A function replacement keeps "$" in lesson text literal. */
export const blankOut = (fact: Fact) => fact.quote.replace(fact.term, () => BLANK);

function checkResearch(output: unknown, lesson: string): string[] {
  const facts = listOf(output, 'facts');
  if (facts.length < MIN_FACTS || facts.length > 10) return [`expected ${MIN_FACTS} to 10 facts, got ${facts.length}`];
  const problems: string[] = [];
  const terms: string[] = [];
  facts.forEach((fact, i) => {
    const label = `fact ${i + 1}`;
    if (!isObject(fact) || typeof fact.term !== 'string' || typeof fact.quote !== 'string') {
      problems.push(`${label} needs a term and a quote`);
      return;
    }
    terms.push(fact.term);
    if (!lesson.includes(fact.quote)) problems.push(`${label} quotes text that is not in the lesson`);
    if (fact.term.trim().length < 3 || fact.quote.length < fact.term.length + 15) problems.push(`${label} is too short to teach anything`);
    if (!fact.quote.includes(fact.term) || occurrences(fact.quote, fact.term) !== 1) problems.push(`${label} must contain its term exactly once`);
  });
  if (hasDuplicates(terms)) problems.push('two facts use the same term');
  return problems;
}

function checkQuiz(output: unknown, facts: Fact[]): string[] {
  const questions = listOf(output, 'questions');
  if (questions.length !== facts.length) return [`expected ${facts.length} questions, got ${questions.length}`];
  return facts.flatMap((fact, i) => {
    const label = `question ${i + 1}`;
    const q = questions[i];
    if (!isObject(q) || typeof q.prompt !== 'string' || !Array.isArray(q.options) || !Number.isInteger(q.answer)) {
      return [`${label} needs a prompt, options and an answer`];
    }
    if (q.options.length !== 4 || !q.options.every((o) => typeof o === 'string' && o.trim())) return [`${label} needs four options`];
    const options = q.options as string[];
    if (hasDuplicates(options)) return [`${label} repeats an option`];
    if (q.prompt !== blankOut(fact)) return [`${label} does not match fact ${i + 1}`];
    const marked = options[q.answer as number];
    if (marked !== fact.term && marked?.toLowerCase() === fact.term.toLowerCase()) return [`${label} must spell "${fact.term}" with the same capital letters as the fact`];
    if (marked !== fact.term) return [`${label} marks the wrong answer as correct`];
    return [];
  });
}

function checkAnswers(output: unknown, key: AnsweredQuestion[]): string[] {
  const answers = listOf(output, 'answers');
  if (answers.length !== key.length) return [`expected ${key.length} answers, got ${answers.length}`];
  return key.flatMap((q, i) => (answers[i] === q.answer ? [] : [`answer ${i + 1} is wrong`]));
}

/** The only judge of work. Fixed rules, same result every time. Empty list means passed. */
export function findProblems(skill: Skill, output: unknown, input: StepInput, key: AnswerKey = {}): string[] {
  if (skill === 'research') return checkResearch(output, input.lesson ?? '');
  if (skill === 'quiz') return checkQuiz(output, input.facts ?? []);
  return checkAnswers(output, key.questions ?? []);
}

const hideAnswers = (questions: AnsweredQuestion[]): Question[] =>
  questions.map(({ prompt, options }) => ({ prompt, options }));

/** What each step's worker receives, and what the hub keeps back. */
export function stepMaterial(task: Task, skill: Skill): { input: StepInput; key: AnswerKey } {
  const outputOf = (wanted: Skill) => task.steps.find((s) => s.skill === wanted)?.output as any;
  if (skill === 'research') return { input: { lesson: task.lesson }, key: {} };
  if (skill === 'quiz') return { input: { facts: outputOf('research').facts }, key: {} };
  const questions: AnsweredQuestion[] = outputOf('quiz').questions;
  return { input: { lesson: task.lesson, questions: hideAnswers(questions) }, key: { questions } };
}

const PROBES: { lesson: string; facts: Fact[] }[] = [
  {
    lesson:
      'A volcano is an opening in the crust where molten rock escapes. Magma is molten rock that is still underground. ' +
      'Lava is molten rock that has reached the surface. A crater is the bowl-shaped hollow at the top. ' +
      'Pumice is a light stone full of gas bubbles.',
    facts: [
      { term: 'Magma', quote: 'Magma is molten rock that is still underground.' },
      { term: 'Lava', quote: 'Lava is molten rock that has reached the surface.' },
      { term: 'crater', quote: 'A crater is the bowl-shaped hollow at the top.' },
      { term: 'Pumice', quote: 'Pumice is a light stone full of gas bubbles.' },
    ],
  },
  {
    lesson:
      'A lever is a stiff bar that turns around a fixed point. The fulcrum is the fixed point that supports the bar. ' +
      'A pulley is a wheel that guides a rope to lift a load. A wedge is a thick-to-thin shape that splits things apart. ' +
      'Friction is the force that slows sliding surfaces.',
    facts: [
      { term: 'fulcrum', quote: 'The fulcrum is the fixed point that supports the bar.' },
      { term: 'pulley', quote: 'A pulley is a wheel that guides a rope to lift a load.' },
      { term: 'wedge', quote: 'A wedge is a thick-to-thin shape that splits things apart.' },
      { term: 'Friction', quote: 'Friction is the force that slows sliding surfaces.' },
    ],
  },
];
export const PROBE_COUNT = PROBES.length;

/** A skill test: the same checks as real work, on material whose answers the hub knows. */
export function probeMaterial(skill: Skill, probe: number): { input: StepInput; key: AnswerKey } {
  const { lesson, facts } = PROBES[probe];
  if (skill === 'research') return { input: { lesson }, key: {} };
  if (skill === 'quiz') return { input: { facts }, key: {} };
  const terms = facts.map((f) => f.term);
  const questions = facts.map((fact, i) => {
    const options = [...terms.slice(i + 1), ...terms.slice(0, i + 1)];
    return { prompt: blankOut(fact), options, answer: options.indexOf(fact.term) };
  });
  // Reverse every other option list so "always pick the last one" fails the test.
  const mixed = questions.map((q, i) => (i % 2 ? { ...q, options: [...q.options].reverse(), answer: 3 - q.answer } : q));
  return { input: { lesson, questions: hideAnswers(mixed) }, key: { questions: mixed } };
}
