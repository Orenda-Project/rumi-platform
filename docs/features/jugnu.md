# 🪲 Jugnu

![Jugnu: the coach starts a test, Jugnu says hello, the child reads aloud, the coach sees the results](../images/features/jugnu.jpg)

> A short reading and maths test that a child takes on a phone, while a firefly called Jugnu explains each part out loud.

**[Try the guided demo in your browser →](https://hellorumi.ai/jugnu/demo/index.html)** No install. It walks through a
test as a coach sees it, with a note beside each step on how it works. Or [watch the walkthrough](https://github.com/Orenda-Project/rumi-platform/releases/download/v2.12.0/Jugnu_A_Test_On_A_Phone.mp4) (2½ minutes, no sound).

## Why it matters

Testing a child's reading one to one, with a trained enumerator, cost us about **10 US dollars a child** in
Pakistan. At that price a programme can afford to measure learning only now and then. With Jugnu, a teacher or coach
who is already at the school runs the test, and the AI marking of one child's whole test costs us an estimated
**14 US cents**. Three things follow:

- **Learning data can come often.** A test that costs cents can be given again and again through the year.
- **To the child it is a game, not an exam.** Jugnu explains each part out loud, and the child plays through it on a
  phone.
- **It needs no trained specialist.** Any school or programme with a phone can use it.

About these numbers. Both come from our own programme in Pakistan in 2026. The 14 cents is an estimate of the AI
marking only, at November 2026 model prices. It ranged from 7 to 33 cents a child, and model prices change. It leaves
out the coach's time, the phone and mobile data. AI marks are also estimates: good for the average of a group, not
for judging one child ([how far to trust the marks](#how-far-to-trust-the-marks)).

## What it is

Early-grade reading and maths tests such as EGRA and EGMA are normally given one child at a time by a trained
tester, who listens and marks every answer. That makes testing many children slow and costly. Jugnu does the
tester's job on a phone.

A coach starts the test and hands the phone to the child. Jugnu speaks every instruction, so a child who cannot read
yet can still take it. The child does a practice item, then reads aloud, taps or types. Answers that are tapped or
typed are marked on the phone. Answers that are read aloud are recorded, and can be marked afterwards by an AI
model.

Jugnu runs on its own. It does not need the WhatsApp bot, a database, or any account.

## How it works

1. **The coach starts a test** on a small web page: the child's grade, the language Jugnu speaks (English or Urdu),
   and which part to run.
2. **The phone is handed over.** From here the screen stays on the test. To take the phone back, the coach holds the
   top-left corner for three seconds.
3. **Jugnu says hello and checks the sound.** The child taps the picture Jugnu names. If the child cannot hear, the
   test does not start.
4. **Each task: instruction, practice, then the real items.** Practice items get feedback and are never scored.
   Scored items get none. Timed tasks run for one minute, and the usual early-stop rules end a task when a child
   misses every item at the start.
5. **Reading aloud is recorded** in one-second pieces, kept on the phone first and sent when there is a connection,
   so a dropped network loses nothing.
6. **The child hands the phone back.** No marks are shown to the child.
7. **Results.** Tap and typed answers were marked on the phone by fixed rules. If AI marking is on, each recording is
   converted to a small audio file and sent, with the list of items the child was asked to read, to an AI model that
   says right or wrong for each item. The coach can play every recording back.

## What comes with it

A **starter test** in English and Urdu, written for this release: letter names, picking a letter Jugnu says,
familiar words, a short story with questions, number identification, which number is bigger, the missing number,
addition, subtraction and word problems. It follows the usual EGRA and EGMA design.

The starter test is there so that you can try the tool. It has not been tried out with a large group of children,
and its Urdu needs a check by a native reader. For real use, put in items that fit your curriculum and language, and
try them out first: [Add your own items](../../jugnu/docs/ADD_YOUR_OWN_ITEMS.md).

The test items used in our own programmes are not part of this release, because some of them belong to partners.

## How far to trust the marks

Tap and typed answers are exact. AI marks of read-aloud answers are estimates.

We checked an earlier version of the AI marking against trained human graders, on recordings of children made in
schools. On most tasks it agreed with a grader 1 to 4 percentage points less often than a second grader did. That
was close enough for the average of a large group, and not close enough to judge one child: a single child's
story-reading score could be 18 words a minute away from a grader's.
[Read the study →](https://hellorumi.ai/blog/ai-scoring-childrens-reading-tests)

The marking in this release is newer than the version that study checked, and has not yet been checked the same way.
So use the averages with care, and listen to the recording before you rely on any one child's score.

## Enable it

Nothing to enable. With Node 22 or newer:

```bash
node jugnu/server.js          # or: npm run jugnu
```

| To | Do this |
|---|---|
| Run a test on a phone | `node jugnu/server.js --phone` (opens a private https link; needs the free `cloudflared` tool), or host Jugnu behind https and set `JUGNU_PUBLIC_URL` |
| Have recordings marked by AI | Set `OPENROUTER_API_KEY` and install `ffmpeg` |
| Choose the model | `JUGNU_MODEL` (the default is in [`.env.template`](../../.env.template)) |
| Keep tests somewhere else | `JUGNU_DATA_DIR` |
| Use your own tests | `JUGNU_CONTENT_DIR`, or edit `jugnu/content/` and run `node jugnu/build-test.js` |

Full guide: [jugnu/README.md](../../jugnu/README.md).

## Children's data

Tests and recordings stay as files on the computer that runs Jugnu (`jugnu/data/`, never committed). Only a first
name is asked for, and it is optional. Nothing is sent anywhere unless AI marking is on (then each recording goes to
the model provider, without the child's name) or the private phone link is used (then what the phone sends passes
through Cloudflare's tunnel service on its way to your computer). With no access code, Jugnu answers only its own
pages on the computer it runs on; reachable from outside, it shows nothing without the code. A child's voice is personal information: get the permission you need
before you record children.

## Customize

- **Items:** edit the files in `jugnu/content/` ([guide](../../jugnu/docs/ADD_YOUR_OWN_ITEMS.md)).
- **Where results go:** the child's page saves through a small "sink" with three calls. Write another one to send
  results to your own system; the engine does not change ([how the page talks to the server](../../jugnu/public/sa/README.md)).
- **Marking rules:** the options the marker uses are in `jugnu/lib/switches.js`, one line of explanation each.
