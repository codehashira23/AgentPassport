import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.ts';

const COOKIE = /(?:^|; )__Host-demo=([\w-]{32})(?:;|$)/;
const IDLE_MS = 30 * 60_000;

interface Room {
  app: Server;
  dataDir: string;
  usedAt: number;
}

/**
 * The public website. Every visitor gets a private network, so nobody can stop someone else's run.
 * The cookie picks the network. It is also that network's operator token, which the page sends itself,
 * so another site cannot act for the visitor. Networks are temporary: idle ones are deleted.
 */
export function createDemo({ delay, maxRooms = 50 }: { delay: number; maxRooms?: number }): Server {
  const rooms = new Map<string, Room>();

  function open(token: string): Room {
    const dataDir = mkdtempSync(join(tmpdir(), 'passport-demo-'));
    return { dataDir, usedAt: Date.now(), app: createApp({ dataDir, operatorToken: token, delay }) };
  }

  function shut({ app, dataDir }: Room): void {
    app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }

  function roomFor(token: string): Room {
    const room = rooms.get(token) ?? open(token);
    room.usedAt = Date.now();
    // Moving it to the end keeps the map in order of last use.
    rooms.delete(token);
    rooms.set(token, room);
    if (rooms.size > maxRooms) drop(rooms.keys().next().value!);
    return room;
  }

  function drop(token: string): void {
    shut(rooms.get(token)!);
    rooms.delete(token);
  }

  const pages = open(randomBytes(24).toString('base64url'));
  const server = createServer((request, response) => {
    const token = COOKIE.exec(request.headers.cookie ?? '')?.[1];
    if (!request.url?.startsWith('/api/')) {
      if (!token) response.setHeader('set-cookie', `__Host-demo=${randomBytes(24).toString('base64url')}; Path=/; Secure; SameSite=Strict; Max-Age=86400`);
      return pages.app.emit('request', request, response);
    }
    if (token) return roomFor(token).app.emit('request', request, response);
    response.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'Open the website first and allow its cookie. It gives you your own network' }));
  });

  const timer = setInterval(() => {
    for (const [token, room] of rooms) if (Date.now() - room.usedAt > IDLE_MS) drop(token);
  }, 60_000);
  server.on('close', () => {
    clearInterval(timer);
    for (const room of [pages, ...rooms.values()]) shut(room);
  });
  return server;
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 3002);
  createDemo({ delay: Number(process.env.STEP_DELAY_MS ?? 900) })
    .listen(port, '0.0.0.0', () => console.log(`Public demo is running on port ${port}`));
}
