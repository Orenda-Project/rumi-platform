# The Jugnu demo

A page anyone can open in a browser, with nothing to install, to see how a coach runs a Jugnu test: the coach starts
it, hands the phone to a child, Jugnu explains each task out loud, the child practises and then answers, and the coach
takes the phone back and reads the results. Beside the phone, one note for each step says what is happening and how it
works.

Open it from Jugnu's own server at `/demo/`, or build a copy that runs as plain files on any website (below).

## What runs, and what does not

- Steps 2 to 7 are the **real test screens**: `stage.html` loads the runner, the voice and the screens from `../sa/`
  (`sa-core.js`, `sa-voice.js`, `sa-ui.js`) and runs a short cut of the test file in `../sa/batteries/`.
- Steps 1 and 8 are **copies of the coach's pages** (`coach.html`, with the coach's own style sheet). The real pages
  ask Jugnu's server for what they show; the copies are filled by the demo page.
- The files that record, keep and send a child's answers (`sa-rec.js`, `sa-store.js`, `sa-sync.js` and what is built
  on them) are **not loaded**. The microphone is never opened, nothing is written to the browser and nothing is sent.
  Where a real test would be recording, the page says so in words.
- A website that hosts these files may add its own visit counting to every page it serves, these included. The
  demo cannot see or stop that, so its privacy line promises only what the demo itself does, and says the host may
  count visits and clicks.
- On the results screen the tap and typing tasks show the visitor's own counts, marked by the runner. The read-aloud
  task shows an **example** of AI marking, in a dashed frame with an "Example" tag: the demo has no recording to mark.

## Files

| File | What it is |
|---|---|
| `index.html`, `demo.css`, `demo.js` | The page: the phone frame, the steps, the note, the buttons |
| `demo-notes.js` | Every word of the notes, the steps, the accuracy note and the end card |
| `demo-pick.js` | `pickDemo(testFile)`: which tasks the demo runs and how they are cut short |
| `stage.html`, `stage.css`, `stage.js` | The child's screens: the real test with no recorder, store or upload |
| `coach.html`, `coach-view.css`, `coach-view.js` | The coach's two screens |

Tests: `tests/jugnu/demo-*.test.js` (run `node tests/run.js tests/jugnu`). They need no browser.

## Which tasks the demo runs

`pickDemo` chooses by **kind**, never by id, so the demo keeps working when the starter test is replaced:

| Kind | Chosen | Kept |
|---|---|---|
| Read aloud | a task that is recorded and shown as letters, words or numbers one after another (not a story); one in the language Jugnu speaks comes first | 20 items |
| Tap | a task where every item is a choice among tiles; one that needs no sound per item comes first, so it works with the sound off | 5 items |
| Type | a number-pad task (else a letter-keyboard one); one that does not wait on another task comes first | 3 items |

At most 2 practice items are kept, and a clock longer than 20 seconds becomes 20 seconds. A test file with none of the
three kinds still runs: its first three tasks, cut the same way. The notes read every number they quote (items,
seconds, the early-stop rule) from the task that was picked.

To run another test file from `../sa/batteries/`, add `?form=<its id>` to the address, for example
`?form=sa.coach.G3.A`.

## A copy for any website

```
node jugnu/build-demo.js <outDir>
node jugnu/build-demo.js <outDir> --check
```

The folder holds the demo, only the engine files the stage loads, the pictures and the font, the test file for each
language, and exactly the voice clips the demo's cut of the test can play. Every address that starts at the site's
root is made relative, so the folder works under any path: put it on a web server and open `<folder>/demo/`.
`--check` fails when a file names another from the site's root, when a file is over 1 MB, or when a file that a page
names is missing.

## Where each "How it works" line comes from

Every claim in the notes is something the code does. The function named here is the place to look.

| The note says | Where the code does it |
|---|---|
| The real start page opens each test on the coach's own computer | `coach/coach.js` `start()` posts to `/jugnu/api/sessions`; `jugnu/app.js` `createSession()` |
| Before the first test the coach's page checks the microphone once | `coach/coach.js` `start()` (`micState()`), `showMic()`, `listen()` |
| The hand-over screen shows the child's name; a tap on Start begins | `sa/sa-ui.js` `sHandover()` |
| Only a 3-second press on the top-left corner brings the coach's controls back | `sa/sa-ui.js` `HOLD_MS`, `holdZone()`, `coachLayer()` |
| A real test fills the screen, keeps it awake and blocks the Back button | `sa/sa-page.js` `lockDown()` |
| Jugnu speaks every line: a recorded clip, else the phone's own voice when it has one for the language | `sa/sa-voice.js` (the file's opening comment, points 1 to 3, and `speak()`) |
| The sound check must be passed before the test starts | `sa/sa-core.js` `audioCheck()` (a wrong answer stays on the check); `sa/sa-ui.js` `sCheck()` |
| A real test goes on with a tapping warm-up | `sa/sa-engine.js` (`warmup` is on unless turned off); `sa/sa-core.js` `start()`; `sa/sa-ui.js` `sWarmup()` |
| The instruction's words are on the screen, with a button to hear them again | `sa/sa-ui.js` `sInstruction()` |
| Next waits until Jugnu has finished speaking | `sa/sa-ui.js` `gateOn()`, `gatedBtn()` (when the test file sets `ui.audio_gated_next`) |
| Explanation, then practice, then the real items; all read from the test file | `sa/sa-core.js` `taskOf()`, `instructionDone()`, `begin()`; `jugnu/build-test.js` |
| Practice gives feedback and is never scored; one more try, then the answer is shown | `sa/sa-core.js` `practiceAnswer()` (no count is kept); `sa/sa-ui.js` `practicePick()`, `sPracticeSpoken()` |
| A scored item gives no feedback and the child never sees a mark | `sa/sa-ui.js` (opening comment: "Feedback only on practice items"), `sTaskEnd()` |
| The clock starts when the child taps Go | `sa/sa-core.js` `begin()` |
| A timed task has a 60-second clock in the real test | `jugnu/content/tasks.json` (`time_limit_s`); `sa/sa-core.js` `tick()` |
| One item at a time, Next to go on, a bar for the time | `sa/sa-ui.js` `sRunCell()`, `clock()` |
| The recording is saved on the phone in one-second pieces | `sa/sa-rec.js` `SLICE_MS`, `start()` |
| It is sent when there is a connection, and waits on the phone until then | `sa/sa-sync.js` (opening comment; `MIN_WAIT`, `MAX_WAIT`, the `online` listener) |
| Tap and typed answers are marked on the phone by a fixed rule, with no AI | `sa/sa-core.js` `same()`, `hit()`, `score()` |
| The task ends early after a run of wrong answers (or a missed first row) | `sa/sa-core.js` `stopRule()`; the rule itself is in the test file (`stop`) |
| A timed typing task also gets a per-minute number | `sa/sa-core.js` `finish()` (`per_minute`) |
| A real test lets the child try the number pad first | `sa/sa-core.js` `preGates()`; `sa/sa-ui.js` `sKeypadWarmup()` |
| The coach's menu can end a task; it is kept as ended by the coach | `sa/sa-ui.js` `sCoachMenu()`; `sa/sa-core.js` `coachEnd()` |
| The hand-back screen stays until the coach holds the corner | `sa/sa-ui.js` `sEnd()`, `holdZone()` |
| A recording is turned into a small audio file | `jugnu/lib/scoring/media.js` `cutClip()` (16 kHz, one channel, 48 kb/s mp3) |
| It goes to an AI model with the list of items | `jugnu/lib/score/prompts.js` `lettersPrompt()`, `wordsPrompt()`; `jugnu/lib/score/calls.js`; `jugnu/lib/scoring/llm.js` `chatJSON()` |
| The model sends back right, wrong or not reached for each item | `jugnu/lib/score/prompts.js` (the reply asked for); `jugnu/lib/score/tasks.js` `scoreGrid()` |
| AI marking can be left off; the coach can still listen | `coach/coach.js` `drawMarking()`; `coach/results.js` `drawTask()` |

The accuracy note on the results screen quotes the published check of an earlier version of the marking, and nothing
else. It is not something the code can prove.

## What the demo leaves out, and says so

- the microphone check on the coach's start page, and all recording;
- the tapping warm-up and the number-pad warm-up (to keep the demo to about two minutes);
- full screen, the screen wake lock and the Back-button block of a real test;
- the rules that skip the rest of a subject after a task is not finished (the demo is three tasks cut from a longer
  test, so there is no "rest of the subject").
