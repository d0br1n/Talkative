# Talkative

Talkative lets you hold spoken conversations with your coding agents from an iPhone, using self-hosted speech recognition and synthesis rather than a hosted speech service. It talks to the sessions you have open in your terminals, and to those of a [T3 Code](https://github.com/pingdotgg/t3code) server: pick a session by name, talk to its agent, approve what it asks, and hear when another one finishes or needs you.

## Install

Talkative is a plugin for your coding agent. Install it there, and its setup skill does the rest, up to the QR code that pairs your iPhone. In Claude Code:

    claude plugin install talkative --marketplace d0br1n/Talkative

then start `claude`, type `/talkative-setup` and pick it from the list. [docs/harnesses.md](docs/harnesses.md) has the commands for the other harnesses, and says what each of them allows.

You need a computer with Linux or macOS (or Windows with WSL2), about 800 MB of disk, and a way for the phone to reach it: [Tailscale](https://tailscale.com) on both, or [a relay](deploy/README.md#a-relay-instead-of-tailscale), which is a LiveKit project of your own and carries everything encrypted. The iPhone app is installed with SideStore: [docs/ios/install.md](docs/ios/install.md).

Talkative is not affiliated with or endorsed by Anthropic, OpenAI, GitHub, Google, Cursor or T3 Tools, Inc.

## Documents


- Design specs: [docs/specs/](docs/specs/)
- Implementation plans: [docs/superpowers/plans/](docs/superpowers/plans/)
- Benchmarks (milestone 1): how to record, run and read them is in [Running the benchmark](docs/bench/CARD.md#running-the-benchmark).

## Setting it up by hand

[deploy/README.md](deploy/README.md) takes a clean clone to a working setup: prerequisites (Bun,
uv, Docker, Tailscale, Claude Code logged in), `bun install`, `uv sync`, the speech models,
`bun src/main.ts init`, LiveKit, running `voice` and `agent` by hand and then as systemd user
units (with `loginctl enable-linger`), a check with the fake phone, and the split shape with the
agent on a laptop. In short, on one machine:

    bun install
    bun src/main.ts setup            # speech engine, models, LiveKit and configuration, in ~/.talkative
    bun src/main.ts doctor           # what is there and what is missing
    bun src/main.ts start            # run everything now and at every login
    bun src/main.ts pair             # the QR code for the iPhone

or, piece by piece, with a single Claude of its own instead of your sessions:

    bun install && uv sync && scripts/fetch_models.sh
    bun src/main.ts init --bind "$(tailscale ip -4)" --project <dir>
    bun src/main.ts livekit          # then run the docker command it prints
    bun src/main.ts voice            # one terminal
    bun src/main.ts agent            # another
    bun scripts/fake-phone.ts --pair "http://$(tailscale ip -4):7890" --code "$(bun src/main.ts code)" \
      --text "What is two plus two?" --wait 30

To talk to all your T3 Code sessions instead of a single Claude, see
[Talking to all your sessions](deploy/README.md#talking-to-all-your-sessions-through-t3-code).

[test/e2e/README.md](test/e2e/README.md) runs the whole system end to end, with a fake Claude.

## iPhone app

The app is built unsigned in CI and installed with SideStore on a free Apple ID.

Settings > Voice commands lists what you can say to the voice itself, such as "switch to" and the name of a
session. You add your own there: "ship it" can stand for a longer instruction to the agent, for a new session in a
certain project, or for going to a certain session. One of your own runs only when it is all you say.

- [docs/ios/install.md](docs/ios/install.md): installing it and pairing with the voice side.
- [docs/ios/device-checklist.md](docs/ios/device-checklist.md): what to check on a real iPhone.

## Development

- `bun install` installs the TypeScript dependencies (voice side and agent side).
- `bun test` runs the TypeScript tests.
- `bun test/harness/<name>.ts` runs a harness's real program, with the plugin and a scripted model, through every
  scenario ([docs/harnesses.md](docs/harnesses.md#checking-a-harness)). It needs `tmux` and that program, and no login.
- `scripts/swift-test` runs the Swift core package tests on Linux in Docker (no Mac needed).
- `uv sync` installs the Python benchmark environment; `uv run pytest -q` runs its tests.
