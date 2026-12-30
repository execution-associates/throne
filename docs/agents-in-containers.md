# Claude Code and omp on a cloud machine

**Not built. Set aside on 2026-12-30.** This says what it would take, so that whoever picks it up doesn't start from nothing.

## What was found

Both were run on Cloudflare in a Durable Object, in a Linux that is itself WebAssembly ([unkernel](https://github.com/ivarvong/unkernel)), and in a Cloudflare Container. One small headless task, a question with one tool call:

| | Durable Object with unkernel | Container (`standard-2`) |
| --- | --- | --- |
| Claude Code | 42 s with a real model, 74 s with a stub | 5.5 s |
| omp | 621 s with a stub, in 112 MiB; out of memory in 96 MiB | 9.6 s |
| Memory of the agent at its peak | 96 to 112 MiB given | about 140 MiB, omp about 410 MiB |

The two columns' tasks were alike, not the same. Neither agent's interactive screen was tried in the Durable Object.

**So: containers.** What holds unkernel back is Cloudflare's: an isolate has 128 MB, and WebAssembly can't be compiled while requests run, so its JIT is off. Look again if an isolate may have 512 MB or more.

## What is needed

1. **Files that outlive a sleep.** A container that sleeps loses its disk. The person's folder, git checkouts and each agent's own state (its login, settings and transcripts) go to R2 or a snapshot before it sleeps, and are back before the agent starts. Say what happens to work since the last save when a container dies.
2. **An image of our own**, with the agents, git and herdr-core in it. With the stock `node` image, which installs them as it starts, a cold start took 25 s.
3. **Real terminals over the Worker.** herdr-core runs in the container and stays the only source of an agent's status. The page's terminal reaches it by the machine's own Durable Object.
4. **Updates.** Claude Code is installed and run as Anthropic publishes it. Decide who updates it, and when.
5. **Each person's own login.** Anthropic's [terms](https://code.claude.com/docs/en/legal-and-compliance) let a service host Claude Code, but not pay for, resell or intermediate its use for others: everybody signs in with their own Claude account or key, no way of signing in is taken away, and its name is in none of our features' names. Its credentials are kept sealed, as other secrets are.
6. **Isolation.** One container for one person, never shared. Its way out goes through the same door as the rest of a cloud machine: counted, with limits, no private hosts, cut when the machine is switched off, no names of sites kept.
7. **Secrets.** What the container's agents send their model has to pass the masking that throne does on a machine (the tap), or the page says that it doesn't.
8. **Limits and sleep.** Hours by plan, how long it stays awake unused, how many at once, and one ceiling for everybody together that new ones are refused at. An open tab alone must not keep it awake.
9. **What the page offers.** The agent pickers say "Needs a real machine" today. They ask the machine what it can do (`needs` on actions), so a container adds an ability, not a special case.
10. **Upgrades and leaving.** Export has the files in it, and deletion ends the container and removes what was saved.

## Order

Cloud jobs in containers come first: they settle the image, limits, way out, counting and ending. Then 1 and 3, tried on one account, then 5 to 8, then everybody.

## Tests it has to pass

- An agent works, its container sleeps in the middle, and it goes on with its files, login and transcript.
- The container is killed at each step of saving: no older file over a newer one.
- Two people: each tried as the other.
- A flood from one person's container doesn't slow another's.
- Switched off, it reaches nobody within a second or so.
- Cold and warm start, measured on Cloudflare.
