# Design: the owner's own voice commands (milestone 10)

Date: 2026-12-26. Status: approved by the owner in conversation. It extends 8.1 and 8.2 of
[`2026-12-24-t3-connector-design.md`](2026-12-24-t3-connector-design.md).

## 1. Intent

Nobody can know what the voice understands: the phrases were only in the code. A **Voice commands** page in the
app's settings lists them, and the owner adds their own there: words that, said alone, stand for something else.

## 2. What one can do

| Kind | Example | Does |
|---|---|---|
| `say` | "ship it" | The focused agent gets a longer text of the owner's instead of these words |
| `new` | "work mode" | A new session, in a project and with an agent, or like the one the owner is in |
| `switch` | "back to the site" | Goes to one session |

Not: approving, denying, or changing the mode, model or any setting; running a program; several steps in one
command; a phrase with a blank in it. Whatever one does, the owner could have said or tapped. It never reaches
`decide`, `settings` or `setup`, and the text of a `say` is never read as a command itself.

## 3. When one runs

Only when it is all that was said. In this order, and the first that fits wins:

1. "Stop".
2. An answer that plainly names an option of the question the owner has heard.
3. The other fixed commands ("audio off").
4. An answer to what the voice asked itself ("Which session do you mean?").
5. The session commands ("switch to …").
6. **The owner's own.**
7. Everything else is for the agent.

A `say` goes the way the owner's words go, with every guard they have: it can answer a question that waits, it is
held while the focus moves, and it is refused, aloud, when the focus moved meanwhile, when a question was not heard
yet or when the agent is away. A typed message is treated like a spoken one, as everywhere.

For a project or agent that is gone the voice says so, by its name, and asks for another; a session that is gone gets "I can't find that
session". Nothing is guessed. Without sessions (the single Claude), `new` and `switch` say that they could not.

### 3.1 The same words

Measured on 2026-12-26 with Piper as the speaker and Moonshine as the listener, 44 short phrases, 12 clips each
(three speeds, with and without noise): the exact words came back in 382 of 528. What went wrong is systematic:

- "ship it" was "chip it" in 10 of 12, "make a pull request" was "make a poll request" in 12 of 12, "sync up" was
  "sink up".
- Short clips come back repeated: "Run the tests run the tests".
- Words are joined or split: "stand up", "standup".

So the words are compared by `words()` (as session names are: no case, accents or punctuation, numbers as digits)
and without the spaces, and a whole repetition counts, also one that breaks off. **Nothing else is forgiven.**
Allowing one wrong letter in longer words helped in none of the clips, and in short ones it would make "skip it" run
"ship it".

What is systematic is learnt instead: in the editor the owner says the phrase, sees what was heard, and those words
then count too (`heard`, at most five). A clip that came back repeated is learnt once.

### 3.2 What cannot be a phrase

Checked by the computer when it is saved, for the phrase and for everything in `heard`:

- no words in it, or more than eight, or more than 60 characters;
- a fixed command, a whole session command, or "top" (what a weak "stop" is heard as);
- an opening of a session command: "switch to", "talk to", "new session", "tell", "ask", and what "switch to" is misheard as;
- only words that are ordinary answers or numbers: "yes", "ok do it", "number two", "approve";
- the same words as another of the owner's commands.

## 4. The computer

`src/voice/phrases.ts` owns them: what is saved, the checks, the matching, and the list of what is built in. They are
in `~/.talkative/phrases.json`, apart from the config, mode 600, written whole. A file that cannot be read is kept as
`phrases.broken.json` and does not stop the voice. At most 50, a text of at most 2,000 characters, and 45,000 bytes
altogether: one message carries them all.

The built-in list differs with and without sessions. A test says every phrase in it to the matchers, and checks that no
fixed command is missing from it.

The agent side knows nothing of this, and its link does not change.

## 5. The phone protocol

It stays 3. A voice that has this sends `phrases`; an app that never gets one shows no page. An older app drops it.

- To the phone: `phrases { own, builtIn, request?, error? }`, `meant { text }` right after the `heard` it explains,
  `listened { phrase, text, fits, problem? }`.
- From the phone: `savePhrase { request, …phrase }`, `dropPhrase { request, id }`, `listen { phrase?, id? }`.

The phone makes up the id of a new one, so a save that is sent twice does not make two. Every save and drop is
answered, also when it is refused: with its `request`, and `error` in words for the owner.

`listen` with a phrase: the next utterance goes back as `listened` and nowhere else: not to the agent, not into the
transcript. A recording that is open when it comes ends there, or right after the word it is in, and is for the agent.
What is said again before the answer is there is for nobody. It ends with that utterance, with a `listen` without a phrase, after 20 seconds, or
when the phone leaves. "Stop" still stops.

## 6. The app

Settings, under Voice: **Voice commands** opens the page.

- **Yours**: each with what it does. Tapping one edits it. With none, a line says what they are for. **Add a command**.
- **Built in**: each phrase with what it does.

The editor: **When you say**, with **Say it once** below it; **Talkative should**: tell the agent something, start a new
session, or switch to a session, each only when it can be chosen; then the text, the project and agent, or the session.
Save says what is missing, waits for the computer, and stays open with the reason when it says no. Delete asks first.

A muted microphone goes on for "Say it once" and off again after it. A project, agent or session that is not in the
list just now can be kept: it may be back tomorrow.

In the transcript, the text stands under the words that were said, also when it was then refused aloud.

## 7. Security

- A phrase is as powerful as speaking, no more. The harness and the owner's mode still decide what needs approval.
- The microphone is open, so a phrase that others say in the room runs too, like any other words. A short phrase now
  stands for a long instruction, which is why ordinary answers are refused as phrases.
- They come from the phone only, over the same encrypted way as everything it says. Titles and messages of agents
  are never matched.

## 8. Testing

- Unit tests of matching, the checks, the file and the order in section 3; the conversation with both kinds of agent side.
- Codec fixtures for every new message, and store tests in Swift.
- The clips of 3.1 again, through the finished matching.
- Pictures of the page and the editor, on a small iPhone and at the largest text size too.
- By hand on the phone: check 23 of the device checklist.
