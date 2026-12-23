# reflective-questions — Prompts, guardrails and LLM failover for the 3-question reflective chat
Full index: `CLAUDE.index.md`

<!-- kg:meta repo=rumi-platform dir=bot/shared/services/coaching/reflective-questions kg=7b45b0608c9c gen=2d370fd1c8ee overflow=3 rendered=2026-12-14 kg.py=1.1.0 -->

## Entry points
- `question-prompt.js` — builds one question's prompt from corpus and prior answers
- `guardrails.js` — pure validation plus safe fallback for generated questions
- `llm-router.service.js` — primary model, retry, then fallback model
<!-- read: map-read-platform-portals 2026-10-29 -->

## Children (generated)
| path | purpose |
|---|---|
| `language-profiles.js` | Per-language data (name, script, register, gender hints) for reflective-question prompts; one entry per language |
| `guardrails.js` | Pure validator for generated reflective questions (timestamps, meta-leaks, transliteration) plus safe fallback |
| `question-prompt.js` | Builds the system prompt for one reflective question (Q1-Q3 chain) from corpus and prior answers; used by gpt5-mini |
| `corpus-prompt.js` | Builds the prompt that turns a noisy transcript into a corpus for question generation; used by gpt5-mini |
| … | 1 more → `CLAUDE.index.md` |

## Who reads this (generated)
- `language-profiles.js` ← imported by `bot/shared/services/coaching/coaching-card/commitment-card.service.js:22:ded731a6` · `bot/shared/services/coaching/indic-fonts.js:14:cb1b4a9f` (+3)
- `guardrails.js` ← imported by `bot/shared/services/coaching/reflective-conversation.service.js:94:6e560a9c` · `bot/shared/services/gpt5-mini.service.js:710:d5aeeb7e`
- `corpus-prompt.js` ← imported by `bot/shared/services/gpt5-mini.service.js:672:86d791bc`
- `llm-router.service.js` ← imported by `bot/shared/services/gpt5-mini.service.js:673:7c9a8fe1`
- … 1 more → `CLAUDE.index.md`

## Never (human)
- A language must be added as one entry in language-profiles.js, with no prompt-logic change (bot/shared/services/coaching/reflective-questions/language-profiles.js:11)
<!-- read: map-read-platform-portals 2026-10-29 -->

## Tests (generated)
- `tests/coaching/reflective-question-indic-script.test.js` (guardrails.js, language-profiles.js, question-prompt.js)
- `tests/coaching/reflective-v12-question-chain.test.js` (guardrails.js, language-profiles.js)
- … 1 more → `CLAUDE.index.md`

## Related (generated)
- docs: `bot/shared/services/coaching/CLAUDE.md`? · `docs/customization.md`?
