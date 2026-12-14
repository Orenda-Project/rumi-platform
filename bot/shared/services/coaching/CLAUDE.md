# coaching — Classroom coaching pipeline: session, transcription, analysis, reflection, report
Full index: `CLAUDE.index.md`

<!-- kg:meta repo=rumi-platform dir=bot/shared/services/coaching kg=649a17005a2d gen=f214ec538a34 overflow=72 rendered=2026-12-14 kg.py=1.1.0 -->

## Entry points
- `coaching-session.service.js` — session lifecycle rows in coaching_sessions; start here
- `report-generator.service.js` — final report and card delivery, run in the SQS worker
- `own-coaching.js` — filter every teacher-own read through ownCoaching() (observe rows share the table)
<!-- read: map-read-platform-portals 2026-10-29 -->

## Children (generated)
| path | purpose |
|---|---|
| 7 sub-dirs, each with `CLAUDE.md` | `coaching-card/` · `fidelity/` · `frameworks/` · `lp-coaching/` · `reflective-questions/` · `report-transformers/` · `report-v2/` |
| 3 sub-dirs without a door | `classroom-photo/` (2) · `report-renderers/` (1) · `templates/` (1) |
| `coaching*` | 7 files; most used `coaching-job-queue.service.js`: Queues transcription, analysis and report jobs to SQS; used by orchestrator and image handler |
| … | 25 more → `CLAUDE.index.md` |

## Who reads this (generated)
- table `coaching_sessions` (written by `analysis-processor.service.js` (+6)) ← read by `bot/scripts/generate-coaching-excel.js:23:5911672a`? · `bot/shared/handlers/image-message.handler.js:107:5911672a`? (+54)
- column `coaching_sessions.status` (written by `analysis-processor.service.js` (+1)) ← read by `bot/scripts/generate-coaching-excel.js:37:48a3661d` · `bot/shared/handlers/image-message.handler.js:110:bba4595e` (+29)
- … 32 more → `CLAUDE.index.md`

## Never (human)
- Never read a teacher's own sessions from raw coaching_sessions; use ownCoaching() (own-coaching.js:5-8)
- Diarization recording must never throw or block transcription (bot/shared/services/coaching/diarization-health.js:9)
<!-- read: map-read-platform-portals 2026-10-29 -->

## Tests (generated)
- `tests/coaching/coaching-skip-confirm-after-tap.test.js` (coaching-intent.js, coaching-job-queue.service.js, coaching-session.service.js)
- `tests/coaching/fidelity/coaching-without-object-storage.test.js` (report-generator.service.js, transcription-processor.service.js)
- … 29 more → `CLAUDE.index.md`

## Related (generated)
- skills: `coaching`?
- docs: `bot/shared/services/CLAUDE.md`? · `docs/agent-customization.md`?
