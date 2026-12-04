---
name: new-loop
description: Create a new agent loop in this kit together with the user. Interview them about what to watch and what the AI should do, generate the loop with npm run new-loop, then finish and test it. Use when the user wants to add, make or design a new loop.
---

Follow "Creating a new loop with the user" in `AGENTS.md` at the repository root, step by step, and keep to its "Rules" section.

- Ask the interview questions one at a time, in the user's language, with a suggested default for each.
- Generate with `npm run new-loop -- ... --yes`. Never write the skeleton by hand.
- Run `npm test` after every change. Do not edit `tsconfig.json` references or `test/architecture.test.ts` to make an error go away.
- Ask before any run that calls a real AI.
