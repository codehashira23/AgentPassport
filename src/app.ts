import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { sha256 } from './identity.ts';
import { Network, Refusal } from './network.ts';
import { appendTo, latestLogFile, loadHubKeys, newLogFile, readLog } from './persistence.ts';
import { isLiveScenario, LIVE_SCENARIOS } from './scenarios.ts';
import type { Report, LiveScenarioName } from './scenarios.ts';
import type { Think } from './skills.ts';
import { World } from './world.ts';

const MAX_BODY_BYTES = 100_000;
const FILES: Record<string, [file: string, type: string]> = {
  '/': ['landing.html', 'text/html; charset=utf-8'],
  '/app': ['index.html', 'text/html; charset=utf-8'],
  '/design': ['design.html', 'text/html; charset=utf-8'],
  '/design.css': ['design.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/bots.js': ['bots.js', 'text/javascript; charset=utf-8'],
  '/effects.js': ['effects.js', 'text/javascript; charset=utf-8'],
  '/landing.css': ['landing.css', 'text/css; charset=utf-8'],
  '/landing.js': ['landing.js', 'text/javascript; charset=utf-8'],
  '/map.js': ['map.js', 'text/javascript; charset=utf-8'],
  '/particles.js': ['particles.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/token.js': ['token.js', 'text/javascript; charset=utf-8'],
  '/fonts/lexend.woff2': ['fonts/lexend.woff2', 'font/woff2'],
  '/fonts/source-sans-3.woff2': ['fonts/source-sans-3.woff2', 'font/woff2'],
  '/fonts/jetbrains-mono.woff2': ['fonts/jetbrains-mono.woff2', 'font/woff2'],
};

export interface AppOptions {
  dataDir: string;
  operatorToken: string;
  /** Milliseconds between agent actions, so people can follow along. */
  delay: number;
  /** Name of the model the agents think with, or null when they follow fixed rules. */
  model?: string | null;
  think?: Think;
}

interface Run {
  name: LiveScenarioName | null;
  running: boolean;
  report: Report | null;
  error: string | null;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson(request: IncomingMessage): Promise<any> {
  let body = '';
  let size = 0;
  for await (const chunk of request.setEncoding('utf8')) {
    size += Buffer.byteLength(chunk);
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'The request is too large');
    body += chunk;
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(400, 'The request is not valid JSON');
  }
}

export function createApp({ dataDir, operatorToken, delay, think, model = null }: AppOptions): Server {
  const hubKeys = loadHubKeys(dataDir);
  let run: Run = { name: null, running: false, report: null, error: null };
  let abort = new AbortController();
  let network = restore();

  /** Show the last run after a restart. Its demo agents are gone, but the record and controls remain. */
  function restore(): Network {
    const file = latestLogFile(dataDir);
    if (!file) return new Network({ hubKeys, save: appendTo(newLogFile(dataDir, 'empty')) });
    return new Network({ hubKeys, history: readLog(file), save: appendTo(file) });
  }

  /** Each run starts a fresh network, so its results can be repeated. Earlier logs are kept. */
  function start(name: LiveScenarioName): void {
    abort.abort();
    abort = new AbortController();
    network = new Network({ hubKeys, save: appendTo(newLogFile(dataDir, name)) });
    const current: Run = { name, running: true, report: null, error: null };
    run = current;
    LIVE_SCENARIOS[name](new World(network, { think, delay, signal: abort.signal }))
      .then((report) => { current.report = report; })
      .catch((error) => {
        if (error.name === 'AbortError') return; // Replaced by a newer run.
        console.error(error);
        current.error = error.message;
      })
      .finally(() => { current.running = false; });
  }

  function requireOperator(request: IncomingMessage): void {
    const given = request.headers.authorization?.replace(/^Bearer /, '') ?? '';
    if (!timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(operatorToken)))) {
      throw new HttpError(401, 'Only the operator can do this. Open the link printed in the terminal');
    }
  }

  function operate({ action, targetId, reason }: Record<string, string>): void {
    if (action === 'pause') return network.setAgentStatus(targetId, 'paused', reason);
    if (action === 'resume') return network.setAgentStatus(targetId, 'active', reason);
    if (action === 'kill') return network.setAgentStatus(targetId, 'killed', reason);
    if (action === 'stop-all') return network.stopAll(reason);
    if (action === 'resume-all') return network.resumeAll(reason);
    if (action === 'vouch') return network.vouchFor(targetId, reason);
    if (action === 'cancel-task') return network.cancelTask(targetId, reason);
    throw new HttpError(400, 'Unknown operator action');
  }

  async function route(request: IncomingMessage, path: string): Promise<unknown> {
    const endpoint = `${request.method} ${path}`;
    if (endpoint === 'GET /api/state') return { run, model, ...network.snapshot() };
    // Open to any agent or owner: the signature is the login.
    if (endpoint === 'POST /api/message') return { result: network.handle(await readJson(request)) };
    if (endpoint === 'POST /api/operator') {
      requireOperator(request);
      operate((await readJson(request)) ?? {});
      return { ok: true };
    }
    if (endpoint === 'POST /api/run') {
      requireOperator(request);
      const name = (await readJson(request))?.name;
      if (!isLiveScenario(name)) throw new HttpError(400, 'Unknown scenario');
      start(name);
      return { ok: true };
    }
    throw new HttpError(404, 'Not found');
  }

  function sendFile(response: ServerResponse, [file, type]: [string, string]): void {
    response.writeHead(200, {
      'content-type': type,
      'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    response.end(readFileSync(new URL(`../public/${file}`, import.meta.url)));
  }

  const server = createServer(async (request, response) => {
    const path = (request.url ?? '/').split('?')[0];
    const file = request.method === 'GET' && Object.hasOwn(FILES, path) ? FILES[path] : undefined;
    if (file) return sendFile(response, file);
    let status = 200;
    let body: unknown;
    try {
      body = await route(request, path);
    } catch (error) {
      const known = error instanceof HttpError || error instanceof Refusal;
      if (!known) console.error(error);
      status = error instanceof HttpError ? error.status : error instanceof Refusal ? 403 : 500;
      body = { error: known ? error.message : 'Something went wrong on the hub', code: error instanceof Refusal ? error.code : undefined };
    }
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify(body));
  });

  const timer = setInterval(() => network.expireSteps(), 5_000);
  server.on('close', () => { clearInterval(timer); abort.abort(); });
  return server;
}
