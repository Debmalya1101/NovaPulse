# Copilot instructions — NovaPulse Desktop

## Codebase reference (read first)
- Before exploring the code, read [.github/CODEBASE_REFERENCE.md](CODEBASE_REFERENCE.md). It maps files, IPC channels, `app.js` sections and key functions. Use it to jump straight to the relevant files instead of scanning the whole workspace.
- Only scan further when the reference doesn't cover what you need, or when it looks out of date.

## Keep the reference current (every session)
- If you learn something important that isn't in the reference yet, update `.github/CODEBASE_REFERENCE.md` before you finish the task. Examples include a new or renamed file, function, IPC channel, config key, test, build step, convention, or gotcha.
- Fix any reference entry that turned out to be wrong.
- Keep entries short, with one line per fact. Point to code by function name or section banner, not by line number. Add a dated line under "Change history of this reference".
- User-facing documentation lives in [PROJECT_NOTES.md](../PROJECT_NOTES.md). Keep it updated with every behaviour change: features, the bugs table, and the change log.

## Skills
- [.github/skills/hallmark](skills/hallmark/SKILL.md): design skill for building new UI pages or screens (not for edits to the existing app UI unless Hallmark is named). Optional lint: `node .github/skills/hallmark/scripts/sloplint.mjs <output> --render`.
