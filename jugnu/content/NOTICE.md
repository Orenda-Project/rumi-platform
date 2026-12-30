# Notice: the starter test content and Jugnu's voice

## The items

Every item of the starter test was written for this release: the letter grids, the choices in the listen-and-tap
tasks, the word lists, the two stories and their questions with their accepted answers, the number lists, the
number pairs and rows, the sums and the word problems. They are in `jugnu/content/starter/` and are licensed under
the Apache License, Version 2.0, like the rest of this repository.

No item was taken from a published reading or maths test, or from any test used in a programme. The letters of an
alphabet and the numbers are nobody's property; the selection and the order here are this release's own.

The starter test has not been piloted or equated. It is for trying the tool, not for reporting children's levels.
The Urdu items were drafted with AI assistance and need a native reader's review before real use.

## Jugnu's lines

The instructions, practice lines and other words Jugnu says (in `jugnu/content/tasks.json`) were written by the
project for this tool, in English and Urdu, and are licensed under the Apache License, Version 2.0.

## The voice clips

The clips in `jugnu/public/sa/v4/` and `jugnu/public/sa/v5/` are synthetic speech. The project made them with a
commercial text-to-speech service; the project recorded no person.

| Folder | What it holds | Made with |
|---|---|---|
| `v4/en`, `v4/ur` | Jugnu's instructions and practice lines, the letter names, the example words and numbers, and the starter test's story questions, sums and word problems; a word-timing file sits beside many of the clips | ElevenLabs text-to-speech, voice "Chutki (kids storyteller)", model `eleven_v3` (a few single words: `eleven_multilingual_v2`), levelled to -16 LUFS |
| `v5/en`, `v5/ur` | The letter sounds of the listen-and-tap tasks and those tasks' two instructions, with `prompt_timings.json` (where the speech starts and ends in each sound clip) | The same recorder and voice, as the project's records say |

Each clip is named by the words it says: the first 12 characters of the SHA-1 of `<language>|<text>`.

To the extent the project holds rights in these clips, they are offered under the Apache License, Version 2.0,
with the rest of the repository. Generated speech is also subject to the terms of the service that produced it. If
you plan to redistribute the clips outside this repository, or to use them commercially, read those terms first,
or record your own (see `jugnu/docs/ADD_YOUR_OWN_ITEMS.md`).

Earlier voice sets made with other services are not included.

## The method

The design of the test (timed letter and word reading, a short passage with comprehension questions, number
identification, quantity comparison, missing number, addition and subtraction at two levels, word problems, the
practice-then-test pattern and the stop rules) follows the Early Grade Reading Assessment (EGRA) and the Early
Grade Mathematics Assessment (EGMA), developed by RTI International with support from USAID and published as open
toolkits. They are named here as the origin of the method. They are not the source of any item in this test, and
this project is not affiliated with or endorsed by them.

## What this notice does not cover

Jugnu's pictures and the fonts of the child's page. This notice is about the test content and the voice clips only.
