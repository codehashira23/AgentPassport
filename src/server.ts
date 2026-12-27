import { randomBytes } from 'node:crypto';
import { createApp } from './app.ts';
import { ollamaThink } from './skills.ts';

const port = Number(process.env.PORT ?? 3000);
const model = process.env.OLLAMA_MODEL;
const operatorToken = randomBytes(24).toString('base64url');
const server = createApp({ dataDir: 'data', operatorToken, delay: Number(process.env.STEP_DELAY_MS ?? 900), model, think: model ? ollamaThink(model) : undefined });

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Set PORT to another number.` : error.message);
  process.exit(1);
});
// This machine only. The token sits after "#", so browsers never send it in a request line.
server.listen(port, '127.0.0.1', () => {
  console.log(`AgentPassport is running with ${model ? `the local model ${model}` : 'scripted agents'}.`);
  console.log(`Operator page: http://localhost:${port}/#token=${operatorToken}`);
});
