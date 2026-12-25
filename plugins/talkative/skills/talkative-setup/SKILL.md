---
name: talkative-setup
description: Set up Talkative on this computer, so that the user can talk to their coding agents from an iPhone. Also repairs and updates it. Use when they want to install, set up, fix, update or remove Talkative.
license: MIT
compatibility: Linux, macOS, or Windows inside WSL2. Needs a network connection and a shell on the user's own computer.
---

# Set up Talkative

Take the user from what they have now to talking with their agents. One program does the work, `~/.talkative/bin/talkative`; you explain, ask, run it and look again. Say in a sentence what comes next before each step. Paths below that start with `scripts/` or `references/` are in the folder that holds this file.

## Rules

- **Ask before** the first download, before `talkative start` (from then on it runs at every login, and devices on the user's private network can reach it), and before anything outside `~/.talkative`.
- **Never run `sudo`.** Show the command and what it does, and let the user run it.
- **Never show a secret.** Do not run `talkative pair` or `talkative code` yourself, and do not read `config.json`, `keys.json`, `live.json`, `t3-token` or `code` in `~/.talkative`. The pairing code lets a phone listen and speak here.
- **If your sandbox or a safety check stops a command,** do not look for a way around it. If you can ask for permission to run it outside the sandbox, ask at once and say why. Otherwise give the user the exact command to run in a terminal.
- Run the program by its full path, `~/.talkative/bin/talkative`.

## 1. Look

Run `~/.talkative/bin/talkative doctor --json`. If that file does not exist, tell the user what is about to happen and ask:

> Talkative goes into `~/.talkative`: about 680 MB, with the speech models. Your voice is processed on this computer and is not sent to a speech service. Nothing starts, and nothing outside that folder changes, until you say so.

Then run `sh scripts/install.sh` by its full path, and `doctor --json` again. The same script updates an older version.

## 2. Go through what is missing

`steps` is in the order in which things have to happen. Skip those that are `ok`, and mention `info` only if it matters to the user.

- `todo`: run its `fix`, after asking where the rules say so.
- `owner`: only the user can do it. Tell them what `detail` and `fix` say, and wait until they have.

About single steps:

- **tailscale**: the private network that joins the phone and this computer, free for personal use. The user signs in themselves, and installs the Tailscale app on the iPhone with the same account.
- **config, models, speech, livekit**: one `talkative setup` does all of them, in two or three minutes. Give it a time limit of at least ten.
- **voice, live**: `talkative start`. It asks no questions, so ask yours first.
- **phone**: section 3.

Run `doctor --json` after each fix, until only `phone` is left. If a step does not change after its fix, read `references/problems.md`.

## 3. The iPhone

1. **The app.** It is not in the App Store; the user installs it with SideStore, which takes a while the first time. Give them <https://github.com/d0br1n/Talkative/blob/main/docs/ios/install.md>, and wait. If they have it, go on.
2. **Pairing.** Follow the `talkative-pair` skill: `../talkative-pair/SKILL.md`.

## 4. Try it

A session shows up on the phone when it starts, so sessions that were open before the plugin was installed have to be restarted. Tell the user to open a new one, then to say to the phone "what's running", and "switch to" and the name they hear.

Which harnesses can be talked to, and what each allows, is in <https://github.com/d0br1n/Talkative/blob/main/docs/harnesses.md>. Name only what matters for the one you run in.

## Other wishes

- **T3 Code**: Talkative can also use its sessions. The user runs this in a terminal, so that the token stays out of this conversation, and then `~/.talkative/bin/talkative start`:

      t3 auth session issue --scope orchestration:read --scope orchestration:operate --label talkative --ttl 90d --token-only | ~/.talkative/bin/talkative t3 --url http://127.0.0.1:3773

- **Remove it**: `~/.talkative/bin/talkative uninstall` stops everything. Then ask before you delete `~/.talkative`, because the pairing and the models go with it.
