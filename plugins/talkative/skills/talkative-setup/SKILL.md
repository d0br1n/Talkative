---
name: talkative-setup
description: Set up Talkative on this computer, so that the user can talk to their coding agents from an iPhone. Also repairs and updates it. Use when they want to install, set up, fix, update or remove Talkative.
license: GPL-3.0-only
compatibility: Linux, macOS, or Windows inside WSL2. Needs a network connection and a shell on the user's own computer.
---

# Set up Talkative

Take the user from what they have now to talking with their agents. One program does the work, `~/.talkative/bin/talkative`; you explain, ask, run it and look again. Say in a sentence what comes next before each step. Paths below that start with `scripts/` or `references/` are in the folder that holds this file.

## Rules

- **Ask before** the first download, before `talkative start` (from then on it runs at every login, and devices on the user's private network can reach it), and before anything outside `~/.talkative`.
- **Never run `sudo`.** Show the command and what it does, and let the user run it.
- **Never show a secret, and never ask for one.** Do not run `talkative pair`, `talkative code` or `talkative relay` yourself, and do not read `config.json`, `keys.json`, `relay.json`, `live.json`, `t3-token` or `code` in `~/.talkative`. The pairing code lets a phone listen and speak here.
- **If your sandbox or a safety check stops a command,** do not look for a way around it. If you can ask for permission to run it outside the sandbox, ask at once and say why. Otherwise give the user the exact command to run in a terminal.
- Run the program by its full path, `~/.talkative/bin/talkative`.

## 1. Look

Run `~/.talkative/bin/talkative doctor --json`. If that file does not exist, tell the user what is about to happen and ask:

> Talkative goes into `~/.talkative`: about 800 MB, with the speech models. Your voice is processed on this computer and is not sent to a speech service. Nothing starts, and nothing outside that folder changes, until you say so.

Then run `sh scripts/install.sh` by its full path, and `doctor --json` again. The same script updates an older version. After an update, run `talkative setup`, and then, after asking, `talkative start`, also when `doctor` finds nothing to do: it does not see that the old version still runs.

## 2. Go through what is missing

`steps` is in the order in which things have to happen. Skip those that are `ok`, and mention `info` only if it matters to the user.

- `todo`: run its `fix`, after asking where the rules say so.
- `owner`: only the user can do it. Tell them what `detail` and `fix` say, and wait until they have.

About single steps:

- **tailscale**: how the phone reaches this computer. If it is `ok`, use it and do not ask. If not, this is the one choice the user makes. Put it to them like this, and wait:

  > The iPhone needs a way to this computer. **Tailscale** joins the two in a private network, free for personal use: you install it on both, with the same account, and nothing passes through a service. **A relay** needs nothing else on the phone: both connect to a LiveKit project of your own, which carries your voice and messages encrypted and cannot read them. LiveKit has a free plan, with room for about 40 hours of talking a month. You can change this later, in the app.

  - Tailscale: they do what `fix` says, sign in themselves, and install the Tailscale app on the iPhone.
  - A relay: they make an account and a project on <https://livekit.io>, with a short name for the project (19 characters at most keep the QR code small), and an API key in its settings. Then they run `~/.talkative/bin/talkative relay` in a terminal of their own. It asks for the address and the two keys. These do not belong in this conversation: if the user pastes them here anyway, tell them to make new ones. From then on `doctor` has a step **relay** in place of this one.
- **config, models, speech, livekit**: one `talkative setup` does all of them, in two or three minutes. Give it a time limit of at least ten.
- **voice, live**: `talkative start`. It asks no questions, so ask yours first.
- **phone**: section 4.

Do not ask about the voice, the speech model or which programs take part. The app changes those, under "This computer".

Run `doctor --json` after each fix, until only `phone` is left. If a step does not change after its fix, read `references/problems.md`.

## 3. The program you run in

A step whose `id` begins with `harness-` says what a program on this computer still needs before the phone can talk to its sessions. Finish the one for the program you run in, after asking. Name the others at the end, and leave them as they are unless the user wants them too.

If its `fix` is a line with `alias`, add that line to the file the user's shell reads: `~/.zshrc` for zsh, `~/.bashrc` for bash. Put it at the end, once, and change nothing else there. It counts from the next terminal on.

## 4. The iPhone

1. **The app.** It is not in the App Store; the user installs it with SideStore, which takes a while the first time. Give them <https://github.com/d0br1n/Talkative/blob/main/docs/ios/install.md>, and wait. If they have it, go on.
2. **Pairing.** Follow the `talkative-pair` skill: `../talkative-pair/SKILL.md`.

## 5. Try it

A session shows up on the phone when it starts, so sessions that were open before the plugin was installed have to be restarted, this one too. Tell the user to open a new one in a new terminal, then to say to the phone "what's running", and "switch to" and the name they hear.

Which harnesses can be talked to, and what each allows, is in <https://github.com/d0br1n/Talkative/blob/main/docs/harnesses.md>. Name only what matters for the one you run in.

## Other wishes

- **Another way for the phone**: `talkative relay` changes to a relay, and `talkative relay off` back to Tailscale. The user runs the first one, in a terminal of their own. Then `talkative start` (after `relay off`, `talkative setup` first), and pair again.
- **A lost iPhone**: `~/.talkative/bin/talkative unpair` shuts it out at once. Run it on the computer with the voice side: on one that has only the agents it changes nothing and says so. The next one pairs with a new code.
- **T3 Code**: Talkative can also use its sessions. The user runs this in a terminal, so that the token stays out of this conversation, and then `~/.talkative/bin/talkative start`:

      t3 auth session issue --scope orchestration:read --scope orchestration:operate --label talkative --ttl 90d --token-only | ~/.talkative/bin/talkative t3 --url http://127.0.0.1:3773

- **Remove it**: `~/.talkative/bin/talkative uninstall` stops everything. Then ask before you delete `~/.talkative`, because the pairing and the models go with it.
