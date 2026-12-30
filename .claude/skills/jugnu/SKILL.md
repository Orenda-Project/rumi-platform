---
name: jugnu
description: Jugnu, the reading and maths test a child takes on a phone — run it, put it on a phone, turn on AI marking, change the test items, send results somewhere else, and debug a test that did not save or was not marked. Use for anything under jugnu/.
---

# Jugnu Skill

> **Up:** [.claude/CLAUDE.md](../../CLAUDE.md) (config & skills router) · **See also:** [reading-assessment](../reading-assessment/SKILL.md) (the WhatsApp voice-note assessment, a different feature), [qa-testing](../qa-testing/SKILL.md), [debugging](../debugging/SKILL.md)

Jugnu is a short early-grade reading and maths test (EGRA and EGMA style). A coach starts it and hands the phone to a
child; a firefly called Jugnu speaks every instruction; the child reads aloud, taps or types. It is **separate from
the bot**: its own folder, its own small web app, no database, no npm packages.

## Quick Reference

- **Run:** `node jugnu/server.js` (or `npm run jugnu`). Options: `--phone`, `--port`, `--host`, `--data`, `--content`, `--no-open`. Guide: [jugnu/README.md](../../../jugnu/README.md).
- **The local app:** [jugnu/server.js](../../../jugnu/server.js) (start-up, the phone link) and [jugnu/app.js](../../../jugnu/app.js) (every route: static files, the child page's calls, the coach's API, the access code).
- **Storage and marking:** [jugnu/lib/](../../../jugnu/lib/) — `store.js` (files), `sink.js` (what the child's page sends), `results.js`, `score/` (the marker), `scoring/` (the model call, ffmpeg), `switches.js` (marking options), `env.js` (every setting).
- **The child's page:** [jugnu/public/sa/](../../../jugnu/public/sa/) — the test engine. **Do not edit it**: it is kept identical to the engine that runs in the field. Its README explains each file.
- **The coach's pages:** [jugnu/public/coach/](../../../jugnu/public/coach/). **The guided demo:** [jugnu/public/demo/](../../../jugnu/public/demo/).
- **Test items:** [jugnu/content/](../../../jugnu/content/), built by `node jugnu/build-test.js`. Guide: [ADD_YOUR_OWN_ITEMS.md](../../../jugnu/docs/ADD_YOUR_OWN_ITEMS.md).
- **Tests:** `node tests/run.js tests/jugnu`. The whole coach flow in a real browser: `JUGNU_BROWSER_TEST=1 node tests/run.js tests/jugnu/browser-flow`.

## Domain Knowledge

### How a test flows

1. The coach's start page posts to `/jugnu/api/sessions`; the answer is a link to `/sa/play.html?...`.
2. The child's page runs the test. It writes every event and recording to the phone first, then sends them through
   three calls: **batch** (events and results), **presign** then a **PUT** (one recording), **register** (the upload
   is done). They are answered in `app.js` → `lib/sink.js`.
3. Tap and typed answers arrive already marked by the phone. A recording's row is parked until the marker takes it.
4. The marker (`lib/score/sweep.js`) runs only when `OPENROUTER_API_KEY` is set and ffmpeg is found. It cuts the
   recording to a small mp3 and asks the model one question per clip. Three tries, then the row is "failed".
5. The results page reads `/jugnu/api/sessions/:id/results`.

Data on disk: `jugnu/data/sessions/<id>/` with `session.json`, `events.jsonl`, `rows/<task>.json`, `audio/`.

### Rules that are easy to break

- **Children's data.** `jugnu/data/` is never committed. Files are private to the account that runs Jugnu. Never log a
  child's name, a recording's path or an upload key.
- **No access code means this computer only.** `app.js` refuses requests from another site, another host name or a
  proxy. A code is turned on by `--phone`, `--host` other than loopback, `JUGNU_PUBLIC_URL` or `JUGNU_ACCESS_CODE`.
  `tests/jugnu/app-safety.test.js` holds each attack as a test: run it after any change to `app.js`, `server.js` or `lib/`.
- **Never refuse a batch for its events.** A finished task sends a large event; a refused batch stops the phone's
  whole upload. Limits belong on what is stored, not on what is accepted.
- **The engine stays unchanged.** To send results elsewhere, write another sink (three calls) and leave `public/sa/` alone.
- **Zero dependencies.** Everything under `jugnu/` (outside `public/`) may require only Node's own modules;
  `tests/jugnu/hygiene.test.js` checks it, and that every setting read is in `.env.template`.
- **The built test files are generated.** Edit `jugnu/content/`, then run `node jugnu/build-test.js`. A line of text
  with no recorded clip is listed in `jugnu/content/clips-missing.json`.

### How far the marks can be trusted

Tap and typed marks are exact. AI marks are estimates and vary a little between runs. The starter test has not been
piloted. Say so whenever results are shown or reported: [docs/features/jugnu.md](../../../docs/features/jugnu.md).

## Debugging

| Symptom | Look at |
|---|---|
| Start says "No test file was found" | `node jugnu/build-test.js`; the files are `jugnu/public/sa/batteries/*.json` |
| A phone cannot record | It needs https: `--phone`, or host it and set `JUGNU_PUBLIC_URL`. On plain http only this computer's own browser can use the microphone |
| The results page keeps "Saving the test…" | The phone has not sent everything. Its page retries; opening the results page on the same phone sends what is left |
| "Recorded, not marked" | `OPENROUTER_API_KEY` or ffmpeg is missing: the start page says which. Then "Mark the recordings now" |
| "Could not be marked" | The page says why (key refused, no credit, no connection). Fix it, then "Try marking again" |
| A batch answers 400 | `lib/sink.js` `saBatch`: a result over the size limit, or more rows than a test has tasks |
| One recording to check by hand | `node jugnu/scripts/score-file.js <audio> --task <task id>` (`--dry-run` shows the prompt, no model call) |
