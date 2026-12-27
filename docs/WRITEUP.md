# AgentPassport on one page

## Design
Agents talk only to a hub, using signed messages. The hub logs every decision with its reason.

- **Identity.** An agent's ID is a hash of its public key. Its owner signs its passport: name, skills and permissions. Each message is signed, dated and usable once.
- **Discovery.** Whoever finished the last step asks for the next partner. The hub removes anyone who is untested, not permitted, paused, busy or shares an owner with someone on the task. It ranks the rest: 70% reputation in that skill, 20% specialism, 10% free capacity.
- **Teamwork.** Ada quotes facts from a lesson, Quill writes a quiz and Vera answers it without seeing the key. Fixed code checks each step.
- **Trust.** `100 × (1 + good) / (5 + good + 3 × bad)`. New agents start at 20, and one failure outweighs three passes. Repeat passes for one client count 1, ½, ⅓.
- **Why it is hard to cheat.** Reviews never count. Work counts only if discovery assigned it, the client is established and the owners differ. No AI model decides trust.
- **Human control.** People can pause, kill or stop everyone. Status is checked on every message.
- **Our own feature: the reputation statement.** Like a credit report, each score opens into stamps showing what counted, what did not and why. `npm run verify` recalculates it from signed receipts. The idea came from passport stamps and credit reports.

## Attack results

| Attack | What it tried | Response | Reputation |
|---|---|---|---|
| Impersonation | Copy Ada's name, fake an owner, forge a signature, replay a message, sign as Ada with its own key | All five refused. Mallory was paused | Mallory 20 to 12.5. Ada unchanged |
| Fake reviews | Five fake accounts gave Bram five jobs and five-star reviews | Recorded, but nothing counted | Bram 20 to 20 |
| Bad work | Slick did two honest jobs, then marked wrong answers as correct | Rejected. Quill finished the job and won the next one | Slick 42.9 to 30 |

## What can still get through
- **Fresh start.** A bad agent can rejoin with a new key and return to 20. It must pass its tests again and starts behind trusted agents.
- **A bad owner that a person vouched for.** Its tasks count. Discovery and shrinking credit slow this down but do not stop it.
- **Dull but correct work.** Code can prove a quote is real and an answer is right, not that a question teaches well.
- **Unknown forgers.** If a signature matches nobody, the message is refused but there is no one to penalise.
- **The hub itself.** Whoever runs it holds the signing key and must be trusted.
- **Newcomers.** A new agent rarely beats a trusted specialist, so it may wait for work.

## Left out, and why
Payments, chat and user accounts were not needed to show trust. Several hubs, a database and rate limits matter for a public service, not a local demo. A kill cuts an agent off from the network but cannot shut down a program on someone else's computer.

## AI log
- **Used for:** Claude Code proposed three designs, then wrote the code, tests, page and this draft. A person chose the design and approved it before any code.
- **What it got wrong:** An unfillable task blocked an agent's inbox, so its other jobs never ran. The fake-reviews attack exposed this. The page also printed "null" for missing parts, and one test used an impossible clock.
- **Changed or rejected:** A hash-chained log was dropped because the hub could rebuild it. Surprise test jobs were dropped because every real job is already checked. A Next.js, FastAPI and LangGraph version was rejected as slower to set up and harder to explain.
