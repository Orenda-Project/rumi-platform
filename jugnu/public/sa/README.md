# The child's page

These files are the test engine: everything the child sees and hears. They are the same code that runs in the
product, copied here without changes to its behaviour, so a test taken with this release runs the way it does in the
field. Plain browser JavaScript, no build step, no framework.

| File | What it does |
|---|---|
| `play.html`, `sa-page.js` | The page the coach opens for a child. Reads the link, loads the test file, starts the engine |
| `sa-core.js` | The runner. Pure logic: which task, which item, the clock, the stop rules, the marks for tap and typed answers. No screen, no storage, no timers of its own |
| `sa-ui.js`, `sa.css` | The screens |
| `sa-voice.js` | Jugnu's voice: plays the recorded clip for a line, or falls back to the phone's own voice |
| `sa-rec.js`, `sa-mic.js` | The recorder (one-second pieces, kept on the phone) and the microphone check |
| `sa-store.js` | The phone's own store (IndexedDB): every event and recording is written here first |
| `sa-sync.js`, `sink-coach.js` | Sends what is in the store to the server, and keeps trying until it is acknowledged |
| `sa-engine.js` | Joins the parts above into one `SAE.start(...)` |
| `sa-offline.js`, `sw.js` | Keeps the test file and its clips on the phone, so a test survives a lost connection |
| `batteries/` | The test files the page loads. Built by `node jugnu/build-test.js`; do not edit by hand |
| `v4/`, `v5/` | Jugnu's recorded voice clips, named by a hash of the language and the text |
| `clips.lock.json`, `timings.index.json` | Lists of the clips and of the word timings, read by the offline worker |

## How the page talks to the server

The engine itself knows nothing about a server. It is given a "sink" with three calls: save a batch of events, ask
where to upload a recording, and say that an upload has finished. `sink-coach.js` makes those calls on fixed
addresses under `/api/portal/leader/child-test/sa/`, and Jugnu's local app (`jugnu/app.js`) answers them from
plain files. To save somewhere else, write another sink; the engine does not change.

## Reading the comments

The comments are the engine's own working notes. Two things in them need a word of explanation:

- **"round 8", "round 28" and the like** are the labels of the batches of changes the engine went through while it
  was being tried out with children. They are history, not instructions.
- **Names such as `r8_lang_switch` or `one_at_a_time`** are options. Each change was added behind an option so that it
  could be turned on and off, and the options a test uses are listed in the `ui` block of its test file. The test
  files built here turn on the set that was in use when this release was made.

## Changes made for this release

- Comments: internal decision numbers and ticket numbers were removed. The code was compared token by token before
  and after, and is identical.
- `sw.js`: three files that belong to a separate game mode, which is not part of this release, were taken out of the
  list of files the offline worker keeps.
