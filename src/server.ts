import { randomBytes } from 'node:crypto';
import { createApp } from './app.ts';
import { loadModel, ollamaThink } from './skills.ts';

const model = process.argv[2] ?? process.env.OLLAMA_MODEL;
// Separate defaults let the scripted and AI versions run side by side.
const port = Number(process.env.PORT ?? (model ? 3001 : 3000));
if (model) {
  console.log(`Loading ${model}. The first time can take a few minutes.`);
  await loadModel(model).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
const operatorToken = randomBytes(24).toString('base64url');
const server = createApp({ dataDir: 'data', operatorToken, delay: Number(process.env.STEP_DELAY_MS ?? 900), model, think: model ? ollamaThink(model) : undefined });

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Set PORT to another number.` : error.message);
  process.exit(1);
});
// This machine only. The token sits after "#", so browsers never send it in a request line.
server.listen(port, '127.0.0.1', () => {
  console.log(`AgentPassport is running with ${model ? `the local model ${model}` : 'scripted agents'}.`);
  console.log(`Home page:     http://localhost:${port}/#token=${operatorToken}`);
  console.log(`Operator page: http://localhost:${port}/app#token=${operatorToken}`);
});
