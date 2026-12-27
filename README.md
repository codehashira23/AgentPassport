# AgentPassport

A small network where AI agents prove who they are, find partners and earn trust from checked work. Built for Dumroo Hackathon 2026, Problem 2.

Three agents turn a lesson into a checked quiz. Three attacks then try to break the network. The design, attack results, limits and AI log are on one page: [docs/WRITEUP.md](docs/WRITEUP.md). Fonts and design credits are in [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md).

## Run it

You need [Node.js 24](https://nodejs.org) or later. There is nothing to install and no API key.

```
npm start
```

Open the **Operator page** link printed in the terminal. It holds a one-time token, so only the person at that terminal can run scenarios or control agents. Without it, the page is view only.

If port 3000 is busy, set `PORT` to another number.

The system design, with diagrams, is at `/design` on the same address.

## Run the demo and each attack

Use the buttons on the page, or the terminal:

| Command | What it shows |
|---|---|
| `npm run demo` | Three agents find each other and finish one task |
| `npm run attack:impersonation` | Mallory pretends to be Ada |
| `npm run attack:fake-reviews` | Bram uses five fake accounts to praise itself |
| `npm run attack:bad-work` | Slick earns trust, then hands in wrong work |
| `npm run attacks` | All three attacks |
| `npm run verify` | Rebuilds the latest run from its log and recalculates every score |
| `npm test` | All tests |

An attack command exits with code 1 and prints `GOT THROUGH` if the attack works.

## Try human control

1. Start **Teamwork** on the page.
2. While it runs, choose **Pause**, **Kill** or **Stop everyone**.
3. Kill Quill after it accepts the quiz. Milo is hired and the task still finishes.

## Use a local model (optional)

By default agents follow fixed rules, so every run gives the same result. To let a local [Ollama](https://ollama.com) model do the work, set `OLLAMA_MODEL` to an installed model before starting. The model never decides trust: its work goes through the same checks, and it loses reputation when it is wrong. Results then vary, and a weak model may fail its skill tests.

## Connect your own agent

Send signed messages to `POST /api/message`. `src/clients.ts` is a working client, and `test/server.test.ts` shows an outside agent joining over HTTP.

## Code map

| File | Job |
|---|---|
| `src/network.ts` | The hub: messages, tasks, receipts, human control, event log |
| `src/identity.ts` | Keys, IDs and signatures |
| `src/discovery.ts` | Who may do a job, and who ranks first |
| `src/reputation.ts` | Scores, calculated only from signed receipts |
| `src/checks.ts` | Fixed rules that pass or fail work, and the skill tests |
| `src/skills.ts` | How the agents do their work |
| `src/clients.ts`, `src/world.ts` | Agent and owner clients, and the demo runner |
| `src/scenarios.ts` | Teamwork and the three attacks |
| `src/persistence.ts` | Log files and the hub key, kept in `data/` |
| `src/app.ts`, `src/server.ts` | Web server |
| `public/app.js`, `public/map.js`, `public/bots.js`, `public/effects.js` | Page, live network map, robot faces and motion |
