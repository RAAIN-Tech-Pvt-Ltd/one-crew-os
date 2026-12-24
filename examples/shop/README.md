# Shop

A small repository to try onecrew on: two projects, no dependencies, and one test that fails on purpose.

| Project | What it is | Start it | Test it |
| --- | --- | --- | --- |
| `api/` | answers `/total` with the price of a basket | `npm run dev` | `npm test` (one test fails) |
| `web/` | the page that shows the basket | `npm run dev` | `npm test` |

The failing test is the exercise: a discount of 10 percent should take 10 percent off, and `api/price.mjs` takes off
something else. The guides use it:

- [Move a task between Claude Code and Codex](https://onecrewos.com/docs/guide-move-a-task.html)
- [Check what a coding agent says it finished](https://onecrewos.com/docs/guide-check-an-agents-work.html)
- [Run agents on several repositories on Windows](https://onecrewos.com/docs/guide-several-repositories-on-windows.html)

Copy the folder somewhere else before you start, because each guide makes it a git repository of its own.
