# Jugnu

A short reading and maths test that a child takes on a phone.

![The coach starts a test, Jugnu says hello, the child reads aloud, the coach sees the results](../docs/images/features/jugnu.jpg)

A coach starts the test and hands over the phone. A firefly called Jugnu explains every part out loud, so a child
who cannot read yet can still take it. The child does a practice item, then reads aloud, taps or types. Tap and typed
answers are marked on the phone. Read-aloud answers are recorded, and can be marked by an AI model.

Jugnu follows the usual design of early-grade reading and maths tests (EGRA and EGMA): letters, words, a short
story with questions, numbers and sums, with one-minute timers and early-stop rules.

Why it matters: a test given one to one by a trained enumerator cost us about 10 US dollars a child in Pakistan.
Jugnu's AI marking costs us an estimated 14 US cents a child. So learning can be checked often, the child plays a
game and does not sit an exam, and no trained specialist is needed.
[The reasoning and the small print](../docs/features/jugnu.md#why-it-matters).

## Run it

You need [Node.js](https://nodejs.org) 22 or newer. Nothing else: no accounts, no install step, no database.

```bash
git clone https://github.com/Orenda-Project/rumi-platform.git
cd rumi-platform
node jugnu/server.js
```

Your browser opens on the start page. Pick a grade, the language Jugnu speaks and a part of the test, then press
**Start**. The first time, the page checks the microphone. When the test ends, hold the top-left corner for three
seconds to take the phone back, and the results page opens.

To stop Jugnu, press `Ctrl+C` in the terminal.

## Use a phone

A phone only lets a web page use its microphone over a secure (https) link. There are two ways to get one.

**For a quick try: a private link from your computer.**

```bash
node jugnu/server.js --phone
```

This prints a link and shows a code to scan on the start page. It uses the free
[`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) tool
(macOS: `brew install cloudflared`). The link carries an access code, works only while Jugnu is running, and changes
each time you start it. These free links come with no promise: they can take a minute to start working, and on some
networks they do not come up at all. If that happens, use the second way.

**For real use: host it.** Jugnu is one Node program, so it runs on any service that runs Node and gives you an
https address. Start it with `node jugnu/server.js --host 0.0.0.0 --no-open`, and set:

```bash
JUGNU_PUBLIC_URL=https://your-address.example
JUGNU_ACCESS_CODE=a-long-code-only-your-team-knows
JUGNU_DATA_DIR=/a/folder/that/is/kept/between/restarts
```

Everyone then opens `https://your-address.example/?k=<the code>` once on their phone. Without the code nothing is
shown, because children's results sit behind it. The code must be at least 12 characters, and wrong guesses are cut
off after 30 in a minute. Anyone who has the code can see every test, so give it only to the people who run tests.

Either way, the test keeps working if the phone loses its connection part-way through. Answers and recordings wait
on the phone and are sent when the connection returns.

## Turn on AI marking (optional)

Without it, everything still works: tap and typed answers are marked, and the read-aloud tasks are recorded so you
can listen to them on the results page.

To have the recordings marked:

1. Get a key from [OpenRouter](https://openrouter.ai/keys).
2. Put it in a file called `jugnu/.env`:

   ```bash
   OPENROUTER_API_KEY=your-key
   ```

3. Install [ffmpeg](https://ffmpeg.org/download.html), which prepares the recordings
   (macOS: `brew install ffmpeg`, Ubuntu: `sudo apt install ffmpeg`, Windows: `winget install ffmpeg`).
4. Start Jugnu again. Tests you already recorded can be marked from their results page.

Marking the read-aloud tasks of one part of the test costs a few US cents. If the provider refuses the key, has no
credit left or cannot be reached, the start page and the results page say so in plain words, and nothing is lost:
press "Try marking again" once it is fixed.

To try the marking on a recording of your own, without running a test:

```bash
node jugnu/scripts/score-file.js my-recording.m4a --task en.words4
```

If you already set `OPENROUTER_API_KEY` in the repo's own `.env` for Rumi, Jugnu uses that.

**How far to trust the marks.** AI marks are estimates. We checked an earlier version of this marking against
trained human graders: it was close enough for the average of a large group, and not close enough to judge one
child. The marking here is newer and has not yet been checked the same way. Listen to the recording before you rely
on one child's score. More in [docs/features/jugnu.md](../docs/features/jugnu.md).

## What it keeps, and what it sends

- Tests and recordings are plain files in `jugnu/data/` on the computer that runs Jugnu. That folder is never
  committed to git. Delete a test from its results page, or delete the folder to remove everything.
- Only a first name is asked for, and it is optional.
- Nothing leaves the computer unless you turn on AI marking or use the private phone link.
  - With AI marking on, each recording is sent to the model through OpenRouter, with the list of items the child
    was asked to read. The child's name is not sent.
  - With `--phone`, the phone reaches your computer through Cloudflare's tunnel service, so answers and recordings
    pass through Cloudflare on the way. Nothing is stored there by Jugnu.
- With no access code, Jugnu answers only its own pages on the computer it runs on. Another website open in the same
  browser cannot read or change anything, and a proxy put in front of it by mistake is refused.

A child's voice is personal information. Get the permission you need before you record children.

## The starter test, and adding your own

Jugnu comes with a starter test in English and Urdu, written for this release so that you can try the tool.
**It has not been tried out with a large group of children, and its Urdu needs a check by a native reader.** Use it
to learn how Jugnu works, not to report children's levels.

To change the words, stories or sums, or to add your own, edit the files in [`content/`](content/) and run:

```bash
node jugnu/build-test.js
```

The guide is [docs/ADD_YOUR_OWN_ITEMS.md](docs/ADD_YOUR_OWN_ITEMS.md). You can also keep your tests outside this
folder and point Jugnu at them: `node jugnu/server.js --content /path/to/my-tests`.

## Options

| Option | What it does |
|---|---|
| `--phone` | Open a private https link so a phone can run the test |
| `--port <n>` | Port on this computer (default 4747) |
| `--data <dir>` | Where tests and recordings are kept (default `jugnu/data`) |
| `--content <dir>` | A folder of your own tests and clips, used before the starter test |
| `--no-open` | Do not open the browser |

The same settings can go in `jugnu/.env`. See the Jugnu block in [`.env.template`](../.env.template).

## What is in this folder

| Path | What it is |
|---|---|
| `server.js`, `app.js` | The local web app. No dependencies |
| `lib/` | Saves tests as files, marks recordings, builds the results |
| `public/sa/` | The child's page: the test engine, as it runs in the product |
| `public/coach/` | The coach's pages: start a test, results |
| `public/demo/` | A guided walk-through of a test, with notes on how each step works |
| `public/wq/` | Jugnu's pictures and the Urdu font |
| `content/` | The starter test, in files you can edit |
| `build-test.js` | Turns `content/` into the files the child's page loads |
| `docs/` | Guides |

Tests for all of it are in [`tests/jugnu/`](../tests/jugnu/): `node tests/run.js tests/jugnu`.

## Licence and credits

Apache 2.0, like the rest of this repository. The test design follows the EGRA and EGMA frameworks developed by RTI
International with USAID. The starter items were written for this release. Voice clips, pictures and the font are
listed in [content/NOTICE.md](content/NOTICE.md).
