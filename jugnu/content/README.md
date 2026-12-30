# The starter test

This folder holds the test that Jugnu ships with: a short early-grade reading and maths test in Urdu and English,
in the style of EGRA and EGMA. Every letter grid, word list, story, question and sum in it was written for this
release.

**The starter test has NOT been piloted or equated. It is for trying the tool, not for reporting children's levels.**
Nobody has yet checked how hard each item is for real children, whether the Urdu and English parts are equally hard,
or what score means "reads at grade level". Before you use results for anything that matters, pilot your own version
(see [ADD_YOUR_OWN_ITEMS.md](../docs/ADD_YOUR_OWN_ITEMS.md)).

**The Urdu items were drafted with AI assistance** and have not been checked by a native Urdu reader. They need
that review before real use. The points to look at first are listed at the end of this page.

## What is in this folder

| File | What it is | Edit it? |
|---|---|---|
| `tasks.json` | The task list: for each task how the child answers, the timer, the stop rule, and the words Jugnu says | Rarely |
| `starter/reading.en.json` | English letters, letter sounds, words, the story and its questions | Yes |
| `starter/reading.ur.json` | The same for Urdu, plus the name of each Urdu letter | Yes |
| `starter/maths.json` | Numbers, pairs, number rows, sums and word problems | Yes |
| `clips-missing.json` | Written by the builder: every line that has no recorded voice clip (none in the starter test) | No |
| `NOTICE.md` | Where the content and the voice clips come from, and their licence | No |

After any change, run `node jugnu/build-test.js`. It checks the content and writes the two files the child's page
loads: `jugnu/public/sa/batteries/sa.coach.G3.A.en.json` (Jugnu speaks English) and `sa.coach.G3.A.ur.json` (Jugnu
speaks Urdu). Both hold the same test: Urdu reading, English reading and maths.

## The test at a glance

A coach can run one block or the whole test. Blocks: `B1` Urdu reading, `B2` English reading, `B4` Maths: numbers,
`B5` Maths: sums, and `full` for everything.

| Block | Task | What the child does | Items | Time | Marked |
|---|---|---|---|---|---|
| B1 | `ur.letter_names5` | Sees one Urdu letter at a time, says its name | 100 | 1 minute | later, from the recording |
| B1 | `ur.letter_pick10` | Hears a letter sound, taps the letter among five | 10 | no limit | on the phone |
| B1 | `ur.words4` | Sees one Urdu word at a time, reads it aloud | 50 | 1 minute | later, from the recording |
| B1 | `ur.story_w3` | Reads a short Urdu story aloud | 61 words | 1 minute | later, from the recording |
| B1 | `ur.story_comp_w3` | Answers five questions about the story, aloud | 5 | no limit | later, from the recording |
| B2 | `en.letter_names5` | Sees one English letter at a time, says its name | 100 | 1 minute | later, from the recording |
| B2 | `en.letter_pick10` | Hears a letter sound, taps the letter among five | 9 | no limit | on the phone |
| B2 | `en.words4` | Sees one English word at a time, reads it aloud | 50 | 1 minute | later, from the recording |
| B2 | `en.story_w3` | Reads a short English story aloud | 55 words | 1 minute | later, from the recording |
| B2 | `en.story_comp_w3` | Answers five questions about the story, aloud | 5 | no limit | later, from the recording |
| B4 | `ma.number_id8` | Sees one number at a time, says it | 30 | 1 minute | later, from the recording |
| B4 | `ma.discrimination` | Sees two numbers, taps the bigger one | 10 | no limit | on the phone |
| B4 | `ma.missing` | Sees a row of numbers with a gap, taps the missing one | 10 | no limit | on the phone |
| B5 | `ma.add1` | Types the answers to easy addition sums | 20 | 1 minute | on the phone |
| B5 | `ma.sub1` | Types the answers to easy subtraction sums | 20 | 1 minute | on the phone |
| B5 | `ma.add2` | Types the answers to harder addition sums | 5 | no limit | on the phone |
| B5 | `ma.sub2` | Types the answers to harder subtraction sums | 5 | no limit | on the phone |
| B5 | `ma.word_problems` | Hears a short problem, types the answer | 3 | no limit | on the phone |

"Later, from the recording" means the phone records the child and an AI model marks the recording afterwards.
Every task starts with Jugnu's instruction and, except the stories and their questions, one or two practice items
that are not scored.

## Why the test looks like this

The design follows the public EGRA and EGMA frameworks. The items are new.

**Letters (100 per language, rows of 10).** A child names as many as they can in one minute. Letters that are common
in running text come more often, as in EGRA letter grids. The first row uses common letters only, so that the first
few items, which decide whether the child is credited with knowing letters at all, are fair. English mixes small
letters and capitals (35 of the 100 are capitals); small `l` and capital `I` are avoided because they look the same
on a screen. Urdu uses 37 letters, each at least once.

**Letter sounds (listen and tap).** Jugnu says one sound and the child taps its letter among five. This task plays
recorded sounds only, never the phone's own voice, because a phone's voice would say the letter's name. Recordings
exist for 12 Urdu sounds and 11 English sounds, so the task uses those: 10 scored items in Urdu and 9 in English,
plus an example and a practice item. The other four letters on each screen look or sound a little like the right
one, but never make the same sound.

**Familiar words (50 per language).** Common words a child in Grades 1 to 3 meets in school and at home, mostly one
or two syllables. The first ten are the easiest. The rest are mixed so that words of one kind (animals, food, family)
do not sit next to each other and help the child guess.

**Story and questions.** One short story per language (55 words in English, 61 in Urdu) in simple sentences, about a
small event with a beginning and an end. The two stories are different, so a child who takes both cannot carry
answers across. Five questions each: four whose answer is said in the story and one that the child has to work out.
Each question lists answers that count as right and common wrong ones; an answer with the same meaning in Urdu or
English is right.

**Number identification (30 numbers).** The first eight are the core set and go from one digit to three digits. The
rest let a quick child keep going until the minute ends.

**Which is bigger (10 pairs)** and **missing number (10 rows).** Both get harder as they go: from one-digit numbers
to three-digit numbers that differ only in the order of their digits; from counting on by one to steps of 2, 3, 5,
10 and 100, forwards and backwards. The bigger number is on the left as often as on the right. Each task stops
after four wrong answers in a row.

**Addition and subtraction.** Level 1 is 20 sums with numbers under 20, easier ones first, one minute for the list.
Level 2 is five harder sums with two-digit numbers, with and without carrying, and no time limit. Level 2 is skipped
when the child got no level 1 sum right. The subtraction lists are built the same way as the addition lists.

**Word problems (3).** One where things are added, one where things are taken away, and one where a part of a group
is unknown. Small numbers, everyday objects.

**What is left out, and why.** Picture vocabulary (it needs picture cards, and none are included). Listening
comprehension (it needs a recorded story). Made-up words (the listen-and-tap version needs a recording of each
word). Dictation. A multiple-choice version of the story questions (it reads the question and four answers aloud
from recordings only). A coach-led mode in which the coach reads the instructions.

## How the items reach the page

- A task in `tasks.json` names the section of an item file it uses (`items_from`).
- `base_n` in a timed read-aloud task is the size of its core set: the first 5 letters, 5 words or 8 numbers. The
  page shows the whole list; the core set is what a level is judged on.
- The stop rule of a story ("no word right in the first sentence") and the "four wrong in a row" rule are in
  `tasks.json` under `stop`.
- The `ui` block in `tasks.json` holds switches the child's page reads. Their names are fixed by the page.
- Numbers on the screen are always written 0-9. In Urdu, the words Jugnu says use Urdu digits so that a voice
  reads them in Urdu.

## Voice

Every line of the starter test is a recorded clip, shipped in `jugnu/public/sa/`: Jugnu's instructions and practice
lines, the letter names and letter sounds, the story questions, the sums and the word problems, in English and in
Urdu. So `clips-missing.json` is empty for the starter test.

Text that you add or change has no clip until you record one. The page then uses the phone's own voice if the phone
has one for the language, and otherwise stays silent. After every build, `clips-missing.json` lists each such line
with the file name its recording must have.

- A new story question is also written on the screen, so a silent phone still works.
- A new sum is shown on the screen; its voice is only for the replay button.
- **A new word problem is heard, not shown. With no clip, on a phone with no voice for the language, the child
  hears nothing.** Record new word problems before you rely on them
  (see [ADD_YOUR_OWN_ITEMS.md](../docs/ADD_YOUR_OWN_ITEMS.md)).

## Urdu: what a reviewer should look at first

1. The letter names in `starter/reading.ur.json` (`letter_names`), above all `ہ` (چھوٹی ہے), `ح` (بڑی حے),
   `ھ` (دو چشمی ہے), `ی` (چھوٹی یے) and `ے` (بڑی یے): schools differ in what they call these.
2. The word list: spelling, and whether each word is common for Grades 1 to 3 where you work.
3. The story: natural wording, and the five questions with their accepted answers.
4. The three word problems in `starter/maths.json`.
5. The other letters offered in the listen-and-tap task: none should make the same sound as the right one.
