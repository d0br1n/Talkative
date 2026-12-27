---
name: talkative-pair
description: Pair an iPhone with Talkative on this computer, by QR code. Use when the user wants to pair, connect or add a phone, or to show the pairing code or QR code.
license: GPL-3.0-only
---

# Pair an iPhone

The user shows the QR code to themselves. **Do not run the pairing command:** your output is folded, so they would not see the code, and it would enter this conversation.

1. Run `~/.talkative/bin/talkative doctor --json`. If that file does not exist, or a step other than `phone` is `todo` or `owner`, use the `talkative-setup` skill first: `../talkative-setup/SKILL.md`.
2. Tell the user to show the code, in whichever way fits where you run:
   - Claude Code, OpenCode or Pi: type `/talkative-qr`. Only they see what it shows.
   - Codex in a terminal: type `! ~/.talkative/bin/talkative pair`.
   - Copilot in a terminal: type `$` and Enter, which opens a shell, then `~/.talkative/bin/talkative pair`. `exit` leads back. Not with an exclamation mark: that puts the code into this conversation.
   - Anywhere else: run `~/.talkative/bin/talkative pair` in a terminal.
3. They point the iPhone's camera at it, or tap Scan in the Talkative app. The app names the address it will use and asks before it pairs: this computer's, or that of the user's relay. Without a camera they can type the address and the three words above the code. By a relay there are no words: `~/.talkative/bin/talkative code`, in a terminal of their own while the code shows, prints a link to open on the iPhone.
4. Run `doctor --json` again: `phone` is `ok` once it has paired.

The code works once. If it does not match, or it was used, show a new one. If the phone cannot reach this computer, read `../talkative-setup/references/problems.md`.
