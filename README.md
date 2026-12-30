<p align="center">
  <img src=".github/rumi-logo.png" alt="Rumi" width="100" />
</p>

<h1 align="center">Rumi</h1>

<p align="center">
  <a href="https://hellorumi.ai">hellorumi.ai</a> &middot;
  <a href="https://hellorumi.ai/research">Research</a> &middot;
  <a href="#demo">Demo</a> &middot;
  <a href="#jugnu-a-test-children-take-on-a-phone">Jugnu</a> &middot;
  <a href="#languages">Languages</a> &middot;
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-blue.svg" alt="License" /></a>
  <a href="https://github.com/Orenda-Project/rumi-platform/actions/workflows/ci.yml"><img src="https://github.com/Orenda-Project/rumi-platform/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg" alt="Node.js 22+" />
  <img src="https://img.shields.io/badge/platform-WhatsApp-25D366.svg" alt="WhatsApp" />
  <img src="https://img.shields.io/badge/languages-15-001F3F.svg" alt="15 languages" />
  <img src="https://img.shields.io/badge/setup-15%20minutes-25D366.svg" alt="15 minute setup" />
  <img src="https://img.shields.io/badge/setup-agent--native-7C3AED.svg" alt="Agent-native" />
</p>

<p align="center">
  <strong>The open-source AI teaching assistant that lives on WhatsApp</strong><br>
  You're not teaching alone.
</p>

**Rumi gives every teacher a coach in their pocket.** On WhatsApp, the app teachers already have, it coaches
them on real lessons, assesses children's reading from a voice note, and writes lesson plans and quizzes. It
works in the teacher's own language, 24 hours a day.

Millions of teachers work alone, with no coach and a training day once or twice a year. Rumi starts from one
idea:

> **The best time to coach a teacher is right after they teach, on the phone already in their pocket.**

[Read the research →](https://hellorumi.ai/research)

| | |
|---|---|
| **Coaching** | A class recording becomes a scored report and a reflective conversation. |
| **Reading assessment** | A child reads into a voice note; Rumi scores fluency and comprehension. |
| **Lesson plans** | From a topic, or a photo of the textbook page. |
| **Quizzes and videos** | 890 curriculum videos with quizzes children answer on WhatsApp. |
| **For programme teams** | Observation support for coaches and a morning brief on every school. |
| **Jugnu, for children** | A reading and maths test a child takes on a phone, explained out loud by a firefly. Marking costs cents a child, where a test with a trained enumerator cost us about 10 US dollars. Runs on its own with one command ([below](#jugnu-a-test-children-take-on-a-phone)). |
| **15 languages** | Chat, voice-note transcription and spoken replies, including a full Indian-language suite and Pakistan's regional languages ([by country below](#languages)). |
| **Any channel** | WhatsApp, Slack, Discord, or your own encrypted app. |
| **Open source, no lock-in** | Any ministry, NGO or school network can run its own, with their frameworks, languages and data. Bring your own API keys and a WhatsApp number. |
| **Agent-native** | The repo is laid out so a coding agent can set it up, debug it and customise it with you ([more below](#built-to-be-run-by-an-ai-agent)). |

---

## Demo

**Classroom coaching: one lesson, from recording to report.**

<!-- To play inline: drag rumi-demo.mp4 into GitHub's editor and replace the image below with the
     github.com/user-attachments/assets/... URL it gives you, on a line of its own. -->
<p align="center">
  <img src="docs/images/readme/demo-poster.jpg" alt="Rumi demo: classroom coaching on WhatsApp (65 seconds, narrated)" width="100%" />
</p>

| Record | Reflect | Report | Track |
|---|---|---|---|
| A teacher sends the lesson as a voice note. No app, no visit. | Rumi asks about a real moment from the lesson. It doesn't lecture. | A scored report on your framework, plus one thing to try next class. | Your team sees every school's progress each morning. |

<sub>Narrated, built from real product screens. The dashboard uses demo data.</sub>

---

## Jugnu: a test children take on a phone

**A short reading and maths test. The child holds the phone, and a firefly called Jugnu explains each part out
loud.**

<p align="center">
  <a href="https://github.com/Orenda-Project/rumi-platform/releases/download/v2.12.0/Jugnu_A_Test_On_A_Phone.mp4"><img src="docs/images/features/jugnu.jpg" alt="Jugnu: the coach starts a test, Jugnu says hello, the child reads aloud, the coach sees the results" width="100%" /></a>
</p>

**Why it matters.** Testing a child one to one, with a trained enumerator, cost us about **10 US dollars a child**
in Pakistan. With Jugnu, the AI marking of one child's test costs us an estimated **14 US cents**. So:

- **Learning can be checked often**, because each test costs cents and not dollars.
- **To the child it is a game, not an exam.** Jugnu explains each part out loud and the child plays through it.
- **It needs no trained specialist**, so any school or programme with a phone can use it.

The 14 cents is AI marking only, at 2026 prices: [the small print](docs/features/jugnu.md#why-it-matters).

**How it works.** A coach starts the test and hands over the phone. The child does a practice item, then reads
aloud, taps or types. Tap and typed answers are marked on the phone. Read-aloud answers are recorded, and can be
marked by an AI model. It follows the usual design of early-grade reading and maths tests (EGRA and EGMA).

Jugnu runs on its own. It needs no WhatsApp number, no database and no accounts, only Node 22:

```bash
git clone https://github.com/Orenda-Project/rumi-platform.git
cd rumi-platform
node jugnu/server.js
```

| | |
|---|---|
| **See it first** | [Try the guided demo in your browser](https://hellorumi.ai/jugnu/demo/index.html), or [watch the walkthrough](https://github.com/Orenda-Project/rumi-platform/releases/download/v2.12.0/Jugnu_A_Test_On_A_Phone.mp4) (2½ minutes, no sound) |
| **What comes with it** | A starter test in English and Urdu with a recorded voice for every line, in files you can edit |
| **AI marking** | Optional. Add `OPENROUTER_API_KEY` and `ffmpeg`; a part of the test costs a few US cents to mark |
| **Before you test children** | AI marks are estimates, and the starter test has not been piloted: [read this first](docs/features/jugnu.md#how-far-to-trust-the-marks) |
| **Guides** | [Run it](jugnu/README.md) · [What it is and how it works](docs/features/jugnu.md) · [Add your own items](jugnu/docs/ADD_YOUR_OWN_ITEMS.md) |

---

## Languages

**15 languages** for text chat, voice-note transcription (STT) and spoken replies (TTS) alike. Twelve are
national and regional languages of Pakistan, India and Sri Lanka; English, Arabic and Spanish are used across
many countries.

| Country | Languages |
|---|---|
| 🇵🇰 **Pakistan** · 5 | اردو Urdu · پنجابی Punjabi · سنڌي Sindhi · پښتو Pashto · بلوچی Balochi<br><sub>Voice notes in Punjabi, Sindhi, Pashto and Balochi are transcribed with Meta's MMS-ASR.</sub> |
| 🇮🇳 **India** · 6 | हिन्दी Hindi · বাংলা Bengali · मराठी Marathi · తెలుగు Telugu · தமிழ் Tamil · ಕನ್ನಡ Kannada |
| 🇱🇰 **Sri Lanka** · 1 | தமிழ் Sri Lankan Tamil |
| 🌐 **International** · 3 | English · العربية Arabic · Español Spanish |

Every one works end to end. Teachers chat and send voice notes in their language, get spoken and written
replies back, and generate lesson plans localised to their classrooms (₹ money problems, locally familiar
names and contexts). Pick a language anytime with **`/language`**, or just message Rumi in your own script.

> Which languages appear is set per region in config (`region_features`), so a deployment shows only what it
> serves. To add a language, follow the
> [customisation guide](docs/agent-customization.md#4-add-or-change-languages).

---

## Quick Start

About 15 minutes.

```bash
# 1. Fork this repo on GitHub, then clone your fork
git clone https://github.com/YOUR-ORG/rumi-platform.git
cd rumi-platform

# 2. Install tools, dependencies and the `rumi` command
./install.sh

# 3. Connect your accounts, one plain-language question at a time
rumi setup

# 4. Start it
rumi start
```

Then message the number Rumi linked and send **`Hi`**. `rumi setup` checks every answer against the real
service, creates the database, and saves as it goes, so Ctrl+C is safe.

> [!WARNING]
> **You need a second phone number to test from.** Rumi links to your own WhatsApp, like WhatsApp Web, so
> Rumi *is* your number. Message it from a different one: a spare SIM, an old phone, or a colleague's.
> Otherwise you'll send "Hi" and nothing will happen.

**No terminal?** Paste the repo URL into [Pinokio](https://pinokio.co) and press Install; a browser wizard does
the same steps ([pinokio/README.md](pinokio/README.md)). **Using a coding agent?** Open the repo in Claude
Code, Cursor or Codex and say *"set me up"*; it follows the [`/setup`](.claude/skills/setup/SKILL.md) skill.

### What you need

| | Where | Cost |
|---|---|---|
| Node.js 22+ and git | [nodejs.org](https://nodejs.org) | free |
| A database | built in, or [Supabase](https://supabase.com) / any Postgres | free |
| An OpenRouter key | [openrouter.ai/keys](https://openrouter.ai/keys) | a few dollars goes far |
| A Redis address | [Upstash](https://upstash.com), [Railway](https://railway.app), or local Docker | free tier is plenty |
| Two WhatsApp numbers | one for Rumi, one to test from | free |

Optional keys (Soniox, ElevenLabs, Uplift, Gamma, Kie.ai, Azure) each switch on their own features. Skip them
now and add them later; each is documented in [`.env.template`](.env.template).

### Troubleshooting

| Symptom | Fix |
|---|---|
| Paired, but Rumi never replies | You're messaging from Rumi's own number. Use a second number. |
| Session keeps dropping | Two processes share one WhatsApp session. `rumi status`, stop one, `rumi pair`. |
| "Missing REQUIRED env var(s)" | `rumi doctor` names each one and where to get it. |
| A feature says it isn't available | `rumi status` shows which key switches it on. |

---

## Getting started

### The `rumi` command

```bash
rumi setup      # Connect your accounts. Start here.
rumi start      # Start Rumi and open the web console at localhost:3000/console
rumi status     # Is it running, which number, which features are on
rumi doctor     # Check every connection, with where to get anything missing
rumi pair       # Link or re-link WhatsApp
rumi graduate   # Move to an official WhatsApp Business number
```

If `install.sh` could not put `rumi` on your PATH, `node bin/rumi.js <command>` is identical. The web console
is described in [docs/console.md](docs/console.md).

### The two ways to run Rumi

| | Trying it out | Real deployment |
|---|---|---|
| **What it is** | A linked device on your WhatsApp | An official Business number via Meta's Cloud API |
| **Setup** | Scan a QR code, about 2 minutes | Meta Business account, verified number, app review |
| **Good for** | Evaluating, demos, development | Schools and districts with real teachers |
| **Limits** | Forms and menus become plain chat questions | None |

Moving across is one command, `rumi graduate`. Teachers and their history carry over because Rumi knows people
by phone number.

Setting up a production deployment (hosting, the Meta webhook, Flows, workers)? See **[SETUP.md](SETUP.md)**.

---

## Features

Everything happens in the chat.

> **Features switch on by presence.** A feature is on when its key is set. Leave a key blank and that feature
> stays off; the bot never crashes over a missing key. Run `rumi status` to see what's live.

### For teachers

| Feature | What it does | Needs |
|---|---|---|
| [AI chat](docs/features/ai-chat.md) | Ask any teaching question, by text or voice | core · voice needs `SONIOX_API_KEY` |
| [Classroom coaching](docs/features/coaching.md) | A class recording becomes a framework-scored report and a reflective conversation | `SONIOX_API_KEY` |
| [Lesson-plan fidelity](docs/features/lesson-plan-fidelity.md) | Checks the recording against the plan, step by step, with the moment as proof | `LP_FIDELITY_ENABLED=true` |
| [Reading assessment](docs/features/reading-assessment.md) | A child reads aloud; Rumi returns fluency, accuracy, pronunciation and comprehension | `SONIOX_API_KEY` |
| [Lesson plans](docs/features/lesson-plans.md) | A topic and grade become a full lesson-plan PDF | `GAMMA_API_KEY` |
| [Pic-to-LP](docs/features/pic-to-lp.md) | A photo of a textbook page becomes an illustrated two-page plan | `KIE_API_KEY` |
| [Quiz](docs/features/quiz.md) · [Lesson quiz](docs/features/lesson-quiz.md) | Children answer in their own chats; the teacher gets a next-morning report on what to reteach | core |
| [Video quizzes](docs/features/video-quizzes.md) | 890 curriculum videos, each with its quiz ([library below](#content-library)) | one import + `DEFAULT_REGION=pakistan` |
| [Test papers](docs/features/test-papers.md) · [Homework](docs/features/homework.md) | Printable papers with answer keys, and homework bundles, from the curriculum | core · homework needs `HOMEWORK_FLOW_ID` |
| [Exam checker](docs/features/exam-checker.md) | Photograph answer sheets; Rumi reads and grades them | core |
| [Attendance](docs/features/attendance.md) | Mark a class by voice or by tapping names; get the month's register back | always on |
| [Voice replies](docs/features/voice.md) | Spoken answers in the teacher's language | `ELEVENLABS_API_KEY` |
| [Video](docs/features/video.md) | Short narrated teaching videos on a topic | `VIDEO_GENERATION_ENABLED` + `KIE_API_KEY` |

### For coaches and programme teams

| Feature | What it does | Needs |
|---|---|---|
| [Observe](docs/features/observe.md) | A recording becomes pre-filled ratings, a guide for the feedback conversation, and a report for the teacher | `OBSERVE_ENABLED=true` + a roster |
| [Jugnu](docs/features/jugnu.md) | A reading and maths test a child takes on a phone, while a firefly explains each part out loud. Runs on its own: `node jugnu/server.js` ([guided demo](https://hellorumi.ai/jugnu/demo/index.html)) | nothing · AI marking of read-aloud answers needs `OPENROUTER_API_KEY` |
| [Morning brief](docs/features/morning-brief.md) | One thread each morning on how the programme is doing, every school worst-first | `BRIEF_RECIPIENTS` |
| [Teacher nudges](docs/features/teacher-nudges.md) | One friendly check-in when a teacher goes quiet | `TEACHER_NUDGES_ENABLED` |
| [Teacher portal](docs/features/teacher-portal.md) | Teachers and coaches sign in with their phone number | `PORTAL_URL` |
| [Public limits](docs/features/public-limits.md) | Rate limits and daily caps for running Rumi on a public link | always on |

### Where teachers reach Rumi

| Channel | What it is | Needs |
|---|---|---|
| WhatsApp | The main channel. Try it with a QR code, then move to an official Business number ([two ways to run it](#the-two-ways-to-run-rumi)) | set up by `rumi setup` |
| Slack · Discord | Same features, for teams that already live there | `SLACK_BOT_TOKEN` · `DISCORD_BOT_TOKEN` |
| [Rumi Messenger](docs/channels/matrix.md) | Your own encrypted chat app and [Android app](docs/android-app.md), with no per-message fee | `MATRIX_HOMESERVER_URL` |

---

## Content library

Rumi ships with real content: a free, openly hosted library of **890 curriculum videos** (Nursery to Grade 6,
English and Urdu), **10,929 QA-checked questions**, **15,557 voice clips** and **3,217 illustrations**, made by
[Taleemabad](https://taleemabad.com) for their student app. It's served from a public CDN, so you host nothing.
One command imports it:

```bash
node bot/scripts/setup/import-video-quiz-library.js --apply
```

It follows Pakistan's national curriculum, so it is on for the `pakistan` region.
[Build your own library](docs/features/video-quizzes.md) for another curriculum.

---

## Customisation

```env
BOT_NAME=MyAssistant
ORG_NAME=My School Network
SUPPORT_CONTACT=help@example.org
LLM_MODEL=anthropic/claude-sonnet-4.5
```

For deeper changes (coaching framework, reading method such as ASER or EGRA, lesson-plan format, languages,
branding) the [customisation guide](docs/agent-customization.md) maps each goal to exact files.

### Built to be run by an AI agent

The repo is laid out so a coding agent can set it up, debug it and customise it with you. A root
[`CLAUDE.md`](CLAUDE.md) (and [`AGENTS.md`](AGENTS.md)) routes the agent to folder guides and **19 skills** in
[`.claude/skills/`](.claude/skills/), loaded only when a task needs them. Say *"swap the coaching framework to
TEACH"* and it follows the customisation guide to the right files. CI runs a secret scan and conformance checks
so an agent's change can't break a clone or leak a key.

---

## Architecture

```
Teacher on WhatsApp · Slack · Discord · Matrix
  → one normalised inbound message → dispatch
    → user lookup → language detection → feature routing
      → text | voice | image | flow handler
        → LLM (OpenRouter) → reply
        → job queue (Redis or SQS) → workers → reports, media
          → back to the teacher on their own channel
```

Every channel meets the same dispatch, so a feature is written once. A correlation ID follows each request
through the webhook, queue and workers. See [docs/architecture.md](docs/architecture.md).

| Folder | What's in it |
|---|---|
| `bin/rumi.js` | The `rumi` command |
| `bot/` | The bot (Node + Express): handlers, services, workers |
| `infrastructure/supabase/` | Schema (84 tables), row-level security, seed data |
| `dashboard/` · `portal/` | Observability portal and teacher web portal |
| `pinokio/` | One-click launcher and browser setup wizard |
| `docs/` | Architecture, features, customisation, cost |

<details>
<summary><b>Technology stack</b></summary>

| Layer | Technology |
|---|---|
| Runtime | Node.js 22+, Express |
| AI | OpenRouter (any model); Gemini for vision |
| Database | PostgreSQL: built in, any Postgres, or Supabase |
| Queue | Redis (BullMQ) or AWS SQS |
| Speech | Soniox, Whisper, MMS-ASR in; ElevenLabs, Uplift out |
| Media | Kie.ai, FFmpeg, PDFKit, Playwright |
| Hosting | Railway, Docker, or any Node host |

</details>

---

## Documentation

| Doc | What it covers |
|---|---|
| [SETUP.md](SETUP.md) | Full setup, including production |
| [docs/features/](docs/features/) | One page per feature |
| [jugnu/README.md](jugnu/README.md) | Jugnu, the children's test: run it, use a phone, turn on AI marking, add your own items |
| [docs/onboarding/api-keys.md](docs/onboarding/api-keys.md) | Every key: what it unlocks, where to get it |
| [docs/onboarding/whatsapp.md](docs/onboarding/whatsapp.md) | Getting a WhatsApp Business number |
| [docs/architecture.md](docs/architecture.md) | System architecture and message flow |
| [docs/cost-guide.md](docs/cost-guide.md) | Monthly cost estimates |
| [docs/pulling-updates.md](docs/pulling-updates.md) | Keeping your fork in sync |

---

## Contributing

```bash
npm test               # full suite
npm run test:security  # secret scan
npm run simulate       # try features without WhatsApp
```

[CONTRIBUTING.md](.github/CONTRIBUTING.md) covers development setup and PR guidelines. To report a
vulnerability, see [SECURITY.md](SECURITY.md).

---

## License

Apache License 2.0 — see [LICENSE](LICENSE). The Rumi Messenger Android app is a fork of Element X and is
AGPL-3.0; see [docs/android-app.md](docs/android-app.md).

Rumi is built by [Taleemabad](https://taleemabad.com) and shared as open source. It is named after Jalaluddin
Rumi, the 13th-century poet and teacher.
