import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createKeys } from './identity.ts';
import type { KeyPair, NetworkEvent } from './types.ts';

/** The hub's signing key. Created on first run and kept out of git. */
export function loadHubKeys(dir: string): KeyPair {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'hub-key.json');
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const keys = createKeys();
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600, flag: 'wx' });
  return keys;
}

/** Each run gets its own log, so starting a new run never erases an old one. */
export function newLogFile(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  return join(dir, `run-${new Date().toISOString().replace(/[:.]/g, '-')}-${name}.jsonl`);
}

export function latestLogFile(dir: string): string | null {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.startsWith('run-') && f.endsWith('.jsonl')).sort();
  return files.length ? join(dir, files.at(-1)!) : null;
}

export const appendTo = (file: string) => (event: NetworkEvent) => appendFileSync(file, `${JSON.stringify(event)}\n`);

/** A crash can only cut off the last line, so that line is dropped. Damage anywhere else is an error. */
export function readLog(file: string): NetworkEvent[] {
  const content = readFileSync(file, 'utf8');
  const complete = content.slice(0, content.lastIndexOf('\n') + 1);
  if (complete.length < content.length) truncateSync(file, Buffer.byteLength(complete));
  return complete.split('\n').filter(Boolean).map((line, i) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Error(`${file} line ${i + 1} is damaged`);
    }
  });
}
