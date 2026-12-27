# Deploying Talkative

**The short way** is the plugin's setup skill, or the same by hand: `bun src/main.ts setup`, `start`, `pair`
(`bun src/main.ts` alone lists every command, and `doctor` says what is missing). It needs neither Docker nor the
benchmark models, keeps everything in `~/.talkative`, and talks to the sessions open in your terminals
([docs/harnesses.md](../docs/harnesses.md)). This page is the long way: every piece by hand, a single Claude of its
own, and the voice side on another computer than the agents.

Two programs: `voice` (speech, pairing, LiveKit room, the link server the agent dials) and
`agent` (the Claude CLI in your project). LiveKit runs in Docker next to `voice`.
Everything lives in `~/.talkative/` (override with `TALKATIVE_HOME`): `config.json`,
`keys.json`, `livekit.yaml` and `code` are mode 600, the directory is 700.

`bind` is one address, never `0.0.0.0`: `init` and `loadConfig` refuse it.

The steps below set up one machine first (the simplest shape); the split shape, with the
agent on a laptop, is at the end. Every command runs from the repository root, as the user
who will run the services.

## Prerequisites

- Linux, x86-64 or aarch64.
- [Bun](https://bun.sh) in `~/.bun/bin` (the units run `%h/.bun/bin/bun`).
- [uv](https://docs.astral.sh/uv/), for the Python speech worker.
- Docker, usable by your user without `sudo` (LiveKit runs in it).
- Tailscale, up and logged in (`tailscale ip -4` prints this host's address). For a local
  test only, `127.0.0.1` works instead; a phone cannot reach it.
- Claude Code installed and logged in **as the same user** who runs the agent (`claude` works
  in a terminal). The agent runs your normal login; it never uses `--bare`.
- `curl`, `tar` and `bzip2` (the model download), and `ffmpeg` only if you play WAVs with the fake phone.

## Single machine

1. Install the dependencies and the speech models:

       bun install
       uv sync
       scripts/fetch_models.sh

   `uv sync` makes `.venv/`, the Python the voice runs (`voice.python` in `config.json`).
   `fetch_models.sh` downloads every benchmark model into `models/` (a few GB; it skips what is
   there). The voice needs two of them: `models/sherpa-onnx-moonshine-base-en-int8`
   (`moonshine-base`, STT) and `models/vits-piper-en_US-kristin-medium` (`piper-kristin`, TTS).

   Up to 0.7.0 the voice was `piper-medium` (Lessac), whose recordings are for research only. To change
   an installation from then, run `fetch_models.sh` again, restart `voice`, and choose Kristin in the
   app, under Settings > This computer. If `voice` does not start because Lessac is not there, set
   `voice.tts` in `config.json` to `piper-kristin`.

2. Write the config. `--project` is the (existing) directory Claude Code works in; `--bind` is this host's
   Tailscale IP (or `127.0.0.1` for a local test):

       bun src/main.ts init --bind "$(tailscale ip -4)" --project ~/code/myproject

   It writes `~/.talkative/config.json`, with a fresh `linkSecret`. It refuses to overwrite an
   existing config; `--force` does, and rotates the secret (a copied agent config then stops
   working).

3. Configure and start LiveKit:

       bun src/main.ts livekit

   It writes `~/.talkative/livekit.yaml` and prints a `docker run` command. Run that command
   as printed. The container is named `livekit` and restarts with Docker (`--restart
   unless-stopped`), so it needs no unit of its own.

4. Start both sides by hand first, each in its own terminal, and watch their logs:

       bun src/main.ts voice     # waits for LiveKit, loads the models, then: voice: ready.
       bun src/main.ts agent     # agent: started in <project>, dialling ws://<bind>:7891, then: agent: link up

   If `claude` is not on your `PATH` (or you want a different one), set `TALKATIVE_CLAUDE` to
   its full path before starting the agent.

5. Check it works with the fake phone (it pairs, joins the room as the phone, and prints one
   JSON line per event). With both sides still running:

       bun scripts/fake-phone.ts --pair "http://$(tailscale ip -4):7890" --code "$(bun src/main.ts code)" \
         --text "What is two plus two?" --wait 30

   (Use `http://127.0.0.1:7890` if you bound to `127.0.0.1`.) Expect `joined`, a `status` with
   `"agent":"ready"`, then `sentence` lines with the answer and a `firstAudio`. This is a real
   Claude turn and costs a few cents. A `status` with `"agent":"down"` or an `error` line means
   the agent is not linked or claude cannot start: the agent's log says why.

   Each successful pair changes the pairing code: run `bun src/main.ts code` again for the
   next phone.

6. Stop both (ctrl-c), then install them as user units. Edit `WorkingDirectory` in both
   files if the repository is not at `~/Talkative`:

       mkdir -p ~/.config/systemd/user
       cp deploy/talkative-voice.service deploy/talkative-agent.service ~/.config/systemd/user/
       systemctl --user daemon-reload
       systemctl --user enable --now talkative-voice talkative-agent
       loginctl enable-linger "$USER"

   **`loginctl enable-linger` is required**: without it, user units stop when you log out and
   do not start at boot. On a server you reach over SSH this is essential.

   The agent unit's `PATH` is `~/.local/bin:~/.bun/bin:/usr/local/bin:/usr/bin:/bin`. If
   `claude` lives elsewhere, uncomment `Environment=TALKATIVE_CLAUDE=...` in
   `talkative-agent.service` and set its full path. If your shell sets `CLAUDE_CONFIG_DIR`,
   `CODEX_HOME`, `XDG_CONFIG_HOME` or `PI_CODING_AGENT_DIR`, add an `Environment=` line for each;
   `talkative start` does that by itself.

   Logs: `journalctl --user -u talkative-voice -f` and `journalctl --user -u talkative-agent -f`.
   `bun src/main.ts code` prints the current pairing code.

## Split shape: voice and LiveKit on a server, agent on the laptop

The server does steps 1 to 3 and runs only `voice` (step 4, then its unit in step 6, with
`enable-linger`). `--project` in `init` does not matter there.

The laptop needs Bun, `bun install`, and Claude Code logged in; not uv, the models or Docker.

1. Copy the server's `~/.talkative/config.json` to the laptop's `~/.talkative/config.json`
   (keep it mode 600 and the directory 700). It holds the shared `linkSecret`: the server
   refuses an agent with any other (close code 4001, logged on both ends). Do not run `init`
   on the laptop: it would write a new secret.
2. In the copy, set `agent.project` to the laptop's project directory. `agent.voiceUrl` stays
   `ws://<server-tailscale-ip>:7891`.
3. Run `bun src/main.ts agent` by hand (it logs `agent: link up`), then install only
   `talkative-agent.service` as in step 6, with `loginctl enable-linger` if it should keep
   running while you are logged out. The agent redials whenever the link drops (a sleeping
   laptop, a restarted server).
4. Check from either machine with the fake phone, pairing against the server's address.

## Talking to the sessions in your terminals

    bun src/main.ts live on

and restart `agent`. The plugins report to it on `127.0.0.1`, port 7892, with a token from `~/.talkative/live.json`
(mode 600). That token puts words into your sessions: it is for this computer alone, and nothing forwards that port.
It works beside T3 Code, whose sessions are in the same list. `bun src/main.ts live off` ends it, and
`TALKATIVE_LIVE=off` in a terminal keeps its sessions out, except Codex, which needs `--no-daemon`.

## Talking to all your sessions, through T3 Code

By default the agent side runs one Claude of its own. It can use the sessions of a
[T3 Code](https://github.com/pingdotgg/t3code) server instead: Claude Code, Codex and the others,
on the logins T3 Code already uses. T3 Code is not part of this project and runs unmodified. Install
it and add your projects first; it must be running on the machine that runs `agent`.

1. Issue a token that can read and drive sessions and nothing else, and hand it over. It is read from
   standard input and kept in `~/.talkative/t3-token` (mode 600):

       t3 auth session issue --scope orchestration:read --scope orchestration:operate \
         --label talkative --ttl 90d --token-only | bun src/main.ts t3 --url http://127.0.0.1:3773

   It prints what it found: the version, sessions, projects and the agents that are ready.
2. Restart `agent`. It logs `agent: started on T3 Code at ...`.
3. Check it with the fake phone: `--text "list sessions"`, then `--text "switch to <a session's name>"`.

- The token expires after the `--ttl` (30 days without one). The voice then says "T3 Code won't let me
  in.": repeat step 1. `t3 auth session list` and `t3 auth session revoke` manage tokens.
- **The token lets its holder run agents as you.** It is only sent to this machine, a Tailscale
  address or an `https` URL.
- Sessions you start by voice can edit files without asking and ask on the phone for the rest
  (`auto-accept-edits`). `--mode approval-required` asks for everything. Sessions started in T3 Code
  keep their own mode, which is full access unless you changed it: those never ask.
- **Auto mode:** "Run without asking" in the app's Settings lets the session you are talking to run commands
  without asking you. It is the harness's own auto mode (Claude Code's, for Claude): it checks each
  command, may still refuse or ask, and can let through something you regret. It acts on whatever the
  microphone hears, so mute when you talk to someone else. T3 Code changes the mode only when the
  session is at rest: a choice made while the agent or its background work runs counts from then on.
  A session started from one in auto mode starts in it too. Nothing spoken turns it on.
- `bun src/main.ts t3 --off` goes back to the sessions in your terminals when those are on, and otherwise to the
  single Claude.
- This was tested with T3 Code 0.1.17. Its connection is not a public interface and an update can
  break this. `bun scripts/t3-live-check.ts --project <name>` checks a new version and times it.

**On Oracle Linux** T3 Code fails with `cannot execute binary file`, because Oracle's kernel refuses
programs packed the way it is ([pingdotgg/t3code#12628](https://github.com/pingdotgg/t3code/issues/12628)).
Extract the release archive and run `python3 scripts/t3-uek-fix.py <path to t3>`, again after each
T3 Code update. It changes one size field in the file's header and none of its code.

## LiveKit

The printed command runs `livekit/livekit-server:v1.13.11`, the version the end-to-end test
(`test/e2e/README.md`) runs against; change the tag deliberately and rerun that test.
`livekit.yaml` binds the signalling port (7880) and the ICE UDP ports (50000-50019) to `bind`
alone, and turns ICE over TCP off (`tcp_port: 0`): livekit cannot bind its TCP listener to one
address, and Tailscale carries the phone's UDP even when it relays through DERP.

## Pairing

`bun src/main.ts pair` shows a QR code for the phone, with the address and the one-time code in it and nothing else.

The phone posts the three-word code to `http://<bind>:7890/pair` and receives a 30-day room token.
Five wrong codes in 60 s lock pairing for 60 s. The code changes each time `voice` starts and
after each successful pair; `bun src/main.ts code` prints the current one.

`bun src/main.ts unpair` forgets the phone: the room gets another name, and an old token opens an empty one.
In the split shape, run it on the server: on the laptop it changes nothing and says so.

## A relay instead of Tailscale

    bun src/main.ts relay        # in a terminal of your own: it asks for keys, and shows nothing of what you type
    bun src/main.ts start        # or restart `voice`
    bun src/main.ts pair

The phone and this computer both connect out to a LiveKit project of yours. Neither the pairing port nor the LiveKit
server on this computer is used then, and `start` runs neither. `bun src/main.ts setup --relay` sets up a computer that
has no Tailscale. `relay off` goes back: run `setup`, `start` and `pair` after it.

- The address and keys, the phone's room and the pair key are in `~/.talkative/relay.json` (mode 600). It stays on this
  computer: the phone only gets a token for its one room, for 30 days, and a new one when that is a day old.
- `voice` asks the relay every 3 seconds whether the phone is in its room (28,800 requests a day), joins it there, and
  leaves a minute after the phone. The phone waits 1.6 seconds for that on average, and 3.2 at most, measured on a
  local server. When the relay does not answer, `voice` asks less and less often, so after an outage it can take up to
  half a minute. Whether the requests count towards a plan's limits is not known.
- Every message is sealed between the phone and this computer (`src/shared/sealed.ts`), and the sound is encrypted
  with a key for each direction that is new for each connection.
- **What the relay can still do:** see when you talk and for how long, cut you off, play something you said again
  within the same connection, and make the phone sound for a moment. It cannot read or hear anything, or put words of
  its own into it. An approval is a tap, never something heard.
- The first half second after the phone has come is not listened to: by then it is certain that what is heard was
  encrypted (`src/voice/unsealed-sound.ts`).
- `voice` reaches the relay through a proxy of its own on `127.0.0.1` (`src/voice/relay-proxy.ts`), because the LiveKit
  library lets the server decide whether sound is encrypted. A relay behind a web proxy (`https_proxy`) does not work.

## Phone log

What the iPhone app reports (its `log` messages) is appended to `~/.talkative/phone.log` (mode 600),
one line each: `<UTC time> <info|error> <text>`, with newlines and control characters escaped. Lines
are cut at 2 KB, at most 20 a second are kept (the rest are counted in a `dropped N lines` line), and
at 5 MB the file moves to `phone.log.1`. The time is when a line arrived; one that had to wait for the
connection says how old it is: `74 s ago: ...`. Read it with `tail -f ~/.talkative/phone.log`.
