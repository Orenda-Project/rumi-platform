# Add your own items

This guide is for someone who wants to change the test Jugnu gives: a teacher trainer, a researcher, a programme
officer. You do not need to program. You edit a few text files, run one command, and the child's page shows your
test.

> **A changed test is a new test.** The starter test has not been piloted, and neither has yours. Try it with a
> small group of children first, look at which items almost everyone gets right or wrong, and do not compare scores
> from two different versions unless you have equated them.

## 1. Where the files are

Everything you edit is in `jugnu/content/`.

| File | What you change there |
|---|---|
| `starter/reading.en.json` | English letters, letter sounds, words, the story and its questions |
| `starter/reading.ur.json` | The same for Urdu, and the name of each Urdu letter |
| `starter/maths.json` | Numbers, "which is bigger" pairs, missing-number rows, sums, word problems |
| `tasks.json` | The task list: timers, stop rules, and the words Jugnu says. Change this last, and rarely |

Open a file in any plain text editor (not a word processor). Each file starts with a few lines called `about` that
explain it. The punctuation matters: keep the quotes `"`, the commas between items and the brackets as you found
them.

To keep the starter test and make your own beside it, copy the folder `starter` to a new folder (for example
`mine`), and in `tasks.json` change `"items_folder": "starter"` to `"items_folder": "mine"`.

## 2. Change a word list

In `starter/reading.en.json`, find `"words"`. The words are in rows, separated by one space:

```json
"rows": [
  "in dog we hat my",
  "bed on pin she top"
]
```

Replace words, add a row, or remove one. The child sees the words one at a time, in this order, for one minute.
Rules the builder checks: no empty place, and no word twice. `"example"` is the word Jugnu reads out first to show
what to do; `"practice"` is the word the child then tries. Neither is scored.

Letters work the same way (`"letters"`, ten to a row). If you add an Urdu letter that is not yet in the list, also
give its name under `"letter_names"` in the Urdu file: the AI model that marks the recording needs to know what the
child should have said.

Good practice for a word list: common words the children meet in their own books, short before long, and no two
words in a row that belong together (cat, dog) or rhyme.

## 3. Change the story and its questions

Find `"story"` in a reading file. Write the story in `"text"`, one sentence after another. End every sentence with
a full stop (in Urdu: `۔`). About 50 to 60 words in simple sentences is a good length for a one-minute reading by a
child in Grades 1 to 3.

Each question looks like this:

```json
{
  "ask": "Where did the kite fall?",
  "answer_is_in_sentence": 4,
  "accept": ["into a tall tree", "in a tree", "a tree", "tree"],
  "reject": ["on the ground", "in the park"],
  "marking_note": "Correct if the child says a tree. Only 'in the park' is not enough."
}
```

- `ask`: the question, in the language of the story.
- `answer_is_in_sentence`: the number of the sentence that holds the answer (the first sentence is 1).
- `accept`: answers that are right. Give the short forms a child would really say.
- `reject`: answers that sound close but are wrong. May be empty: `[]`.
- `marking_note`: one or two plain sentences for the marker about what counts.

The child answers aloud; the recording is marked later by an AI model that reads these lists. An answer with the
same meaning in Urdu or English counts, so you do not need to list both languages. Write four to six questions,
most of them answered directly in the story and one that the child has to work out.

## 4. Add a maths item

Maths items have no language, so one change serves both the English and the Urdu test. Write every number with the
digits 0-9. All of this is in `starter/maths.json`.

- **A number to read out** (`"numbers"`): add it to `"items"`, for example `, 125`.
- **Which is bigger** (`"bigger"`): add a pair in the order it should appear: `[45, 54]`. In English the first
  number is on the left; in Urdu the page reads right to left, so the first number is on the right. Put the bigger
  number first in about half of your pairs.
- **Missing number** (`"missing"`): write the row with `"_"` for the empty box, the answer, and the choices (the
  answer must be one of them):
  `{ "row": [20, 30, "_", 50], "answer": 40, "choices": [35, 40, 45, 60] }`
- **A sum** (`"add_level1"`, `"sub_level1"`, `"add_level2"`, `"sub_level2"`): write it as text, `"6 + 3"` or
  `"9 - 4"`. The builder works out the answer.
- **A word problem** (`"word_problems"`): this one does have words. Give the problem in each language and the
  answer:
  `{ "en": "Ali has 3 pens. He buys 2 more. How many pens does he have now?", "ur": "…", "answer": 5 }`

## 5. Build the test

From the top folder of the repository, run:

```
node jugnu/build-test.js
```

The builder reads your files, checks them, and writes the two test files the child's page loads (one in which
Jugnu speaks English, one in which Jugnu speaks Urdu) into `jugnu/public/sa/batteries/`. It prints each task with
its number of items, so you can see at a glance that your change arrived. Then open the test as usual.

Two more commands:

- `node jugnu/build-test.js --check` writes nothing. It tells you whether the built files still match your content.
  Use it before you share your version.
- `node jugnu/build-test.js --missing` lists every line that has no recorded voice (see section 7).

## 6. When the builder says no

If something is wrong, the builder writes nothing and tells you which file, task and item to fix. The task names
are the ones in `tasks.json` (`en.words4` is the English word list, `ma.add1` the easy addition sums, and so on).

| The builder says | What to do |
|---|---|
| `… is not valid JSON (near line 41)` | A comma, quote or bracket is missing or extra near that line. Compare it with the lines around it. |
| `task en.words4: item 7 has no text.` | The seventh word is empty, often because of two commas in a row or an empty `""`. |
| `task en.words4: the word "sun" is there twice` | Remove or replace one of the two. |
| `task ur.letter_names5: item 12 is "…", but letter_names in the same file gives no name for it.` | Add the letter and its name under `letter_names`. |
| `task en.letter_pick10: item 3: the letter "p" is not among its choices` | The right letter must be one of the letters offered. |
| `task en.letter_pick10: item 3: the sound "…" has no recorded clip` | The listen-and-tap task only plays recordings. Use a sound that has one, or add your own recording under the file name the message gives. |
| `task ma.add1: item 4 is "…"; write it like "3 + 2".` | A sum must be two numbers with `+` or `-` between them. |
| `task ma.sub1: item 2 is "3 - 5": the answer would be below zero.` | Swap the numbers or choose others. |
| `task ma.missing: item 5: the answer 40 is not among its choices` | Put the answer among the choices. |
| `task ma.missing: item 5 must have exactly one empty box` | Use `"_"` once in the row. |
| `task en.story_comp_w3: question 2 (…) has no accepted answer.` | Give at least one answer under `accept`. |
| `task ma.word_problems: item 1 has no Urdu text ("ur").` | Write the problem in both languages. |
| `block B4 lists the task "…", which is not in the task list.` | In `tasks.json`, a block names a task that does not exist. Fix the name or remove it. |

## 7. What happens to Jugnu's voice

Every line of the starter test is a recording that comes with the tool: Jugnu's instructions, "First, let us
practise", the letter names and sounds, the story questions, the sums and the word problems. **New text you write
has no recording.** On the child's page such a line is said by the phone's own voice, if the phone has a voice for
that language. If it has none, the line is silent. This holds for a changed line too: change one word of a story
question and its old recording no longer fits, so the builder stops using it.

For most new text that is fine, because the words are also on the screen: a story question is written out, a sum is
shown. Two cases need care:

- **Word problems are heard, not shown.** A new word problem with no recording, on a phone with no voice for the
  language, is silent: the child hears nothing. Many phones have an English voice; fewer have an Urdu one. Record
  your new word problems, or test on the phones you will use.
- **The listen-and-tap letter sounds** must be recordings (the builder refuses anything else).

After every build, `jugnu/content/clips-missing.json` lists each line without a recording, the file name a
recording must have, and whether it is needed (`"needed": "yes"` means the child cannot do the item without it).
For the starter test as shipped the list is empty.

### Add your own recording

1. Run `node jugnu/build-test.js --missing`. Each line shows a file name such as `v4/en/0a1b2c3d4e5f.mp3` next to
   its text. The name is worked out from the exact words, so if you change one letter of the text the name changes.
2. Record that text, by voice or with a text-to-speech tool you have the right to use: a calm, clear voice, no
   background noise, saved as an mp3 with exactly that file name.
3. Put the file in `jugnu/public/sa/` in the folder the name shows: `v4/en/` for English lines, `v4/ur/` for Urdu
   lines. Letter sounds for the listen-and-tap task go in `v5/en/` or `v5/ur/`.
4. Run `node jugnu/build-test.js` again. The builder finds the file, names it in the test, and updates the two
   small index files the page uses to keep clips on the phone (`clips.lock.json` and `timings.index.json`).

In Urdu lines, numbers are spoken from Urdu digits: you may type `5` in a word problem and the builder turns it into
`۵` for the voice. The numbers a child sees on the screen stay 0-9.

If you remove text, its old recording is no longer used; the builder lists such files as safe to delete.

## 8. Changing more than items

`tasks.json` decides which tasks there are, in what order, in which block, how long each lasts and when it stops
early, and it holds every line Jugnu says in English and Urdu. You can:

- take a task out: remove it from `tasks` and from the block that lists it;
- change a timer: `time_limit_s` is the number of seconds for the whole task;
- change what Jugnu says: edit the `en` and `ur` text of a line (the new words will have no recording until you add
  one).

Leave the part called `ui` alone unless you know what the page does with a switch, and do not rename the lines:
the page looks them up by name.

## 9. Before you use your test with children

- Ask a native reader of each language to read every item, question and accepted answer.
- Run the whole test yourself on the kind of phone the children will use, in both languages, with the sound on,
  and listen to every recording you added: a voice can drop or blur a word, a number most of all.
- Pilot it with a small group, then look at the results item by item before you decide anything from a score.
