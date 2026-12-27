<p align="center">
  <img src="docs/assets/icon.svg" alt="" width="88" height="88">
</p>

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg">
    <img src="docs/assets/wordmark-light.svg" alt="Talkative" width="340">
  </picture>
</h1>

<p align="center">
  Talk to your coding agents from your iPhone, with speech that runs on your own computer.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="docs/harnesses.md">Agents</a> ·
  <a href="#what-you-can-say">Voice commands</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="https://github.com/d0br1n/Talkative/releases/latest">Latest release</a>
</p>

Talkative is an iPhone app and a program for your own computer. Together they let you talk to the agents that already
work there: ask one how far it is, tell it what to do next, approve a command, and go on to another. It is made for the
time away from your desk, with earbuds in and the phone locked in your pocket.

- **The sessions you have open.** Talk to Claude Code, Codex, OpenCode, Pi, Copilot CLI, Qwen Code and Antigravity CLI
  in your terminals, and to the sessions of a [T3 Code](https://github.com/pingdotgg/t3code) server.
- **One voice for all of them.** Switch to another session by saying its name. You hear when a session you have talked
  to finishes, and when any of them needs you.
- **A conversation, not dictation.** Replies are read aloud, and you can talk over them. Code, tables and commands are
  shown in the app instead of being read out.
- **Approvals are tapped.** When an agent asks before it runs something, you tap Approve or Deny. Nothing you say
  approves anything.
- **Your own voice commands.** "Ship it" can stand for a longer instruction, a new session, or a switch to one.
- **No hosted speech service.** Your computer recognises what you say and speaks the replies.

## Install

You need:

- **A computer** with Linux, macOS, or Windows with WSL2, and about 800 MB of disk. Only Linux has been tested so far.
- **An iPhone** with iOS 17 or later. The app is not in the App Store: you install it with SideStore and a free Apple
  ID, and it has to be renewed every 7 days, which SideStore can do by itself.
- **A way from one to the other:** [Tailscale](https://tailscale.com) on both, or
  [a relay](deploy/README.md#a-relay-instead-of-tailscale), which is a LiveKit project of your own.

Then:

1. **Add the plugin to your coding agent.** In Claude Code:

       claude plugin install talkative --marketplace d0br1n/Talkative

   [docs/harnesses.md](docs/harnesses.md) has the command for each of the others, and says what each one allows.

2. **Let your agent set it up.** Start a new session, type `/talkative-setup` and pick it from the list. In Codex type
   `$talkative-setup`, and in Pi `/skill:talkative-setup`. It installs the computer side, and asks before it downloads
   or starts anything.

3. **Install the app on the iPhone,** as [docs/ios/install.md](docs/ios/install.md) describes, and scan the QR code that
   pairs it with your computer.

Sessions that were open before the plugin was installed have to be restarted once.

## What you can say

What you say goes to the agent of the session you are in, except for commands like these:

| Say | What it does |
|---|---|
| "What's running" | Reads out your sessions, and what each one is doing |
| "Switch to" and a name | Goes to that session |
| "Tell" a session "to" do something | Goes to that session and tells it the rest. Needs its title, or two words of it |
| "Who am I talking to" | Says which session you are in |
| "New session" | Starts one in T3 Code. You can add "in" and a project, and "with" and an agent |
| "Stop" | Stops the voice, and what the agent is doing |
| "Audio off", "Audio on" | Stops reading aloud, and starts again |

Settings > Voice commands in the app has the whole list, and that is where you add your own. One of your own runs only
when it is all you say, so the same words in a longer sentence still go to the agent. "Say it once" shows what your
computer hears when you say it, and learns that too.

Talkative understands and speaks English only.

## How it works

Two programs run in the background. The **voice side** exchanges sound with the iPhone app, and turns speech into text
and back. The **agent side** exchanges that text with your sessions. Both usually run on one computer. They can also run
on two, with the voice side on a server that is always on and the agents on your laptop.

- **Speech** runs on the processor, without a graphics card: [Moonshine](https://github.com/moonshine-ai/moonshine)
  recognises what you say and a Piper voice speaks, both through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx).
  [LiveKit](https://livekit.io) carries the sound to the phone and back.
- **Your agents** get what you said as text, in the session they already have, with your own login. A short note is
  added to it: that you are talking by voice, and how to answer so that it can be read aloud. What they send to their
  model is up to them, as when you type.
- **On the way** everything stays in your own Tailscale network. By a relay, sound and messages are encrypted between
  the phone and your computer, so the relay cannot hear or read them. That has been tried with a LiveKit server of our
  own, and not yet with LiveKit's hosted service.
- **The plugin** runs in every session you sit at, and passes on what the agent says and asks.
  [Its page](plugins/talkative/README.md) says exactly what it does, and how to keep a session out. In Codex nothing of
  ours runs: Talkative reaches its sessions through Codex's own daemon.

## Setting it up by hand

These commands take the place of `/talkative-setup`. You still need the plugin and the iPhone app. Run them in a checkout
of this repository, with [Bun](https://bun.sh) and [uv](https://docs.astral.sh/uv/):

    bun install
    bun src/main.ts setup     # speech, LiveKit and the configuration, in ~/.talkative
    bun src/main.ts doctor    # what is there and what is missing
    bun src/main.ts start     # run everything now and at every login
    bun src/main.ts pair      # the QR code for the iPhone

[deploy/README.md](deploy/README.md) has the long way: every piece by itself, the two sides on two computers,
[the sessions of T3 Code](deploy/README.md#talking-to-all-your-sessions-through-t3-code), and the relay.

## Documents

- [docs/harnesses.md](docs/harnesses.md): the agents you can talk to, how to install the plugin in each, and what each
  allows.
- [docs/ios/install.md](docs/ios/install.md): installing and pairing the iPhone app.
  [docs/ios/device-checklist.md](docs/ios/device-checklist.md): what to check on a real iPhone.
- [docs/specs/](docs/specs/): how it was designed, and why.
- [docs/bench/CARD.md](docs/bench/CARD.md#running-the-benchmark): how to run the speech benchmark.

## Development

- `bun install` installs the TypeScript dependencies, for the voice side and the agent side.
- `bun test` runs the TypeScript tests, and `bun run typecheck` checks the types.
- `bun test/harness/<name>.ts` runs an agent's real program, with the plugin and a scripted model, through every
  scenario ([docs/harnesses.md](docs/harnesses.md#checking-a-harness)). It needs `tmux` and that program, and no login.
- [test/e2e/README.md](test/e2e/README.md) runs the whole system end to end, with a fake Claude.
- `scripts/swift-test` runs the tests of the app's core on Linux, in Docker. `scripts/app-test` does the same for
  its connection and microphone, against stand-ins for LiveKit and Apple's frameworks. The app itself is built on a Mac by
  [GitHub Actions](.github/workflows/ios.yml).
- `uv sync` installs the Python environment of the benchmark, and `uv run pytest -q` runs its tests.

## Licence

Copyright (C) 2026 Talkative contributors

From the release after 0.7.0 on, Talkative is free software under the [GNU GPL, version 3](LICENSE), without any
warranty. Version 0.7.0 and older stay under the MIT licence.

It adapts code from other projects, which [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists. The speech engine and
the models that the setup downloads have licences of their own:

- sherpa-onnx is under the Apache License 2.0, and contains espeak-ng, which is under the GNU GPL, version 3 or later.
  Both fit with Talkative's licence.
- Moonshine is under the MIT licence.
- Kristin, the Piper voice, was made from recordings in the public domain. Version 0.7.0 and older downloaded another
  one, Lessac, whose recordings are
  [for research only](https://www.cstr.ed.ac.uk/projects/blizzard/2013/lessac_blizzard2013/license.html). After an
  update, the setup changes to Kristin.

It is an independent project, not affiliated with or endorsed by the makers of the agents and services named here.
