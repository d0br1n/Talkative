---
name: talkative-status
description: Check whether Talkative runs on this computer and whether an iPhone is paired. Use when the user asks if Talkative works, is running or is connected.
license: GPL-3.0-only
---

# Is Talkative running?

Run `~/.talkative/bin/talkative doctor --json` and tell the user in one or two sentences. It changes nothing.

If the file does not exist, Talkative is not installed: offer the `talkative-setup` skill. If a step is `todo` or `owner`, name it and offer to fix it with the `talkative-setup` skill.
