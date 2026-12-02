# 聊天模式 (Chat Mode)

A conversation-first agent preset for DeepSeek Harness. Pick it when you want to
talk things through rather than hand work to a coding agent.

## What is mounted

| Row | Package | Purpose |
| --- | --- | --- |
| persona | `@deepseek-ai/dsh-persona` | complete prompt, no runtime-context lines |
| compaction group | `compaction-basic`, `command-compact`, `tool-result-pruner` | keep long chats inside the context window |
| tool-web | `@deepseek-ai/dsh-tool-web` | `web_search` and `web_fetch` |
| context-guard | `dsh-chat-preset` | a 50K effective window per conversation: automatic `/compact`, no notice in the chat |

The context-guard row is named by the bundle's own package, `dsh-chat-preset`,
not by a relative path. Rows inside `config.plugins` are not anchored to the
patch file, so a relative `./plugin/index.js` is resolved from the profile
directory and fails with `ERR_MODULE_NOT_FOUND` (the preset then shows
`context-guard (./plugin/index.js): never started`). `install_bundle` links the
bundle into `profile/node_modules/`, where the bare package name resolves
through `exports["."]` to `plugin/index.js` on every install layout.

Nothing else is mounted, so the model never sees file, shell, terminal, code
interpreter, subagent, workflow, background-job, schedule, goal, todo, plan,
skill or office tools.

## The 50K context window

DeepSeek Harness keeps the context window on the provider route (1M for
`deepseek-flash`), and a preset cannot change it. The context-guard row emulates
a window per conversation instead:

- the window and the compaction threshold show on the context gauge next to the
  composer, and nothing is ever announced inside the conversation;
- before every request it estimates the next request's size: the context
  meter's latest measurement plus the messages appended since the meter counted
  them;
- once that estimate passes `compactRatio` of the window (0.95, i.e. 47500
  tokens for 50K) it runs the harness's own `/compact` path, so older history
  becomes one summary and the reply continues;
- if compaction fails or there is nothing left to compact, it retries at most
  `compactRetries` times (2 by default) and then stops, so the window never
  refuses an answer;
- a request waits for an in-flight compaction, then goes out under the window.

To change the length, edit `context-guard.config.contextWindow` in this
bundle's `cordis.patch.yml` (tokens, minimum 1024) and restart DSH; the gauge
shows the new numbers afterwards.


## Manual search only

The assistant has no network by default. It calls `web_search` only when you
explicitly ask for a search or for fresh information, and `web_fetch` only when
you explicitly ask it to read a page. It cites what it uses and then returns to
ordinary conversation.

## Cheaper as it grows

Each search result is reduced to one line: title, date, one sentence and the
link. The assistant never copies whole pages and never repeats lines it already
wrote. After every search it says whether anything new was found, and stops
searching when nothing was. A long conversation therefore grows by a few dozen
tokens per search instead of thousands.

## Limits

- It cannot read, write, run or change anything on your machine; asking it to
  do so gets a short explanation and a pointer to a coding-capable preset.
- Web search needs a ready search provider; when none is configured the
  `web_search` tool is simply not offered for that step.
- Web browsing outside `web_fetch` (clicking, logging in, scraping scripts) is
  not available in this preset.

## Known boundary

- The Agent Teams task-board tools belong to the base composition and appear
  only while a Session enables its "Use Agent Teams" mode. This preset forbids
  any delegation or task-board use in its system prompt; the tools themselves
  are not part of the preset's mounted surface.
- 50K is a guard rail measured with the context meter's 4-characters-per-token
  estimate, not the provider's own count; the real request can land slightly
  above or below it.

## Token budget

A chat-mode request pays for: the persona (the whole system prompt, ~300
tokens), the two tool schemas (~580 tokens), and the history. Nothing else is
added: no runtime-context lines, no tool-guidance sections, no per-step clock
line. The window guard measures with the context meter's conservative 4
characters per token, so "50K" is an estimate and the model-side count can drift
slightly. A search returns at most three summaries of 500 characters each,
pruned to 3200 + 800 characters once the conversation grows; a page read is
capped at 20000 characters.

The self-check is one command, `node scripts/selfcheck.mjs`, and needs no running
DSH. It first runs `scripts/static-check.mjs`, which reads only what plain Node
can read: the manifest parses as JSON (`package.json` being one broken JSON file
is enough to make every row of the preset fail, with a single `never started`
left on screen), the patch exists and names every row, and no row name carries a
machine-specific absolute path. It then unpacks the harness dependency tree from
`$DSH_APP_ASAR` into `app-asar-dsh/` if that is missing, verifying every member
against the SHA-256 in the asar header.

The last step, `scripts/simulate.mjs`, replays the mount path with the harness's
own code: it builds a temporary *installed profile* (the bundle linked under
`node_modules/` plus the `@deepseek-ai/*` dependencies, exactly what
`install_bundle` produces), `dsh-app-boot` parses the patch, the real
`cordis-plugin-loader` `EntryTree` imports every row of the preset composition,
and `dsh-agent-preset-registry`'s `auditRows` reports what DSH would report. It
passes only when every row imports and nothing is `never started`. Its two
negative controls, `--raw` (skips the installed layout, so the relative
`./plugin/index.js` form reproduces `ERR_MODULE_NOT_FOUND`) and
`--break-manifest` (a temporarily corrupted copy of the manifest), must fail,
which is what proves the check can still catch the failure it was written for.
