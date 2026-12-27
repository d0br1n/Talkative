# Talkative in your harness

Install the plugin with your harness's own command, start a new session, and run the setup skill: type
`/talkative-setup` and pick it from the list (in Codex `$talkative-setup`, in Pi `/skill:talkative-setup`), or just
say "set up Talkative". It asks before it downloads or starts anything.

One setup serves every harness on the computer. Install the plugin in each one you want to talk to.

## Harnesses you can talk to

A session you have open in a terminal shows up on the phone by itself.

| Harness | Install |
|---|---|
| **Claude Code** | `claude plugin install talkative --marketplace d0br1n/Talkative` |
| **Codex** (CLI) | `codex plugin marketplace add d0br1n/Talkative`, then `codex plugin add talkative@talkative` |
| **OpenCode 2** | `opencode plugin add "git+https://github.com/d0br1n/Talkative.git#path:plugins/talkative"` |
| **OpenCode 1** (1.14.49 or later) | `opencode plugin "talkative-plugin@github:d0br1n/Talkative#path:plugins/talkative" --global` |
| **Pi** | `pi install git:github.com/d0br1n/Talkative` (it needs `npm`) |
| **Copilot CLI** | `copilot plugin marketplace add d0br1n/Talkative`, `copilot plugin install talkative@talkative`, `copilot config experimental true` |
| **Qwen Code** | `qwen extensions install https://github.com/d0br1n/Talkative:talkative-qwen`, and the alias below |
| **Antigravity CLI** | `agy plugin install https://github.com/d0br1n/Talkative/tree/main/plugins/talkative`, and the alias below |

Qwen Code and Antigravity can only be linked when they start, so they are started through a small script. Add the line
for yours to `~/.bashrc` or `~/.zshrc` and open a new terminal; without Talkative it starts the plain program:

    [ -f ~/.qwen/extensions/talkative-qwen/qwen/qwen ] && alias qwen='sh ~/.qwen/extensions/talkative-qwen/qwen/qwen'
    [ -f ~/.gemini/config/plugins/talkative/antigravity/agy ] && alias agy='sh ~/.gemini/config/plugins/talkative/antigravity/agy'

What each one allows:

| | Claude Code | Codex | OpenCode 2 | OpenCode 1 | Pi | Copilot | Qwen Code | Antigravity |
|---|---|---|---|---|---|---|---|---|
| Replies word by word | yes | yes | yes | yes | yes | yes | yes | yes, a table or code at the end of the message |
| Talk while it works | after the running command | at once | after the running command | after the running command | after the running command | after the running command | after the running command | after the running command |
| Stop, the running command too | yes | yes | yes, not a subagent's | yes | yes | yes | yes, but a reply it is writing runs to its end | yes |
| Approve or deny on the phone | yes | yes | yes | yes | it never asks | yes | yes, not a subagent's | commands and files, not a subagent's |
| Answer its questions | yes | yes | yes | yes | it has none | yes | yes | yes, one choice each |

Whoever answers first, at the desk or on the phone, has answered. The phone allows one call at a time, never a rule.

Good to know:

- **Claude Code**: after Esc at the desk it takes no words from the phone until somebody types there; you hear so. A
  plan, and a command that would leave the sandbox, are approved at the desk. What a subagent asks goes to the phone
  for 30 seconds, then to the desk.
- **Codex**: it is reached through the daemon its sessions run on, which OpenAI calls experimental. A session started
  with `--no-daemon` cannot be reached. After `/new` the old conversation stays in the list for about a minute. When
  Codex does not say what a tool of an MCP server gets, that tool is allowed at the desk.
- **Copilot**: extensions need its experimental mode. It asks once per folder whether to launch ours: choose "always
  allow". If somebody types at the desk while a command runs, Copilot moves that command to the background, where a stop
  from the phone may not reach it.
- **OpenCode 1** is another program than OpenCode 2, with its own command. Keep the name in front of the `@`: without it
  OpenCode asks GitHub at every start. It has no command to update a plugin: delete
  `~/.cache/opencode/packages/talkative-plugin@github:d0br1n` and start it again. Sessions of `opencode --mini` are not
  linked.
- **Qwen Code** shows `(voice 1)` before what you say, so that it can never be taken for a shell command. What you
  answered to a question on the phone reaches the agent, although the terminal says that no answer was given.
- **Antigravity** runs in a terminal inside yours, and the link reads its screen and types for you. An answer from the
  phone waits until nobody has typed at the desk for two seconds. Words are refused while something is half typed there.
  Other requests than commands and files are announced and answered at the desk. A session is not linked with
  `sharedServer` set to attach or auto-start, with `agentViewOnStart`, or with options the script does not know.
- `TALKATIVE_LIVE=off` before the command keeps a session out. Not in Codex, where nothing of ours runs in the session:
  start that one with `--no-daemon`.
- `claude -p`, `codex exec` and the like, and subagents, are not in the list: nobody sits at them.

## Harnesses that can do the setup

These get the skills. Their own sessions cannot be talked to, except through [T3 Code](../deploy/README.md#talking-to-all-your-sessions-through-t3-code)
where it runs them.

| Harness | Install |
|---|---|
| **Factory Droid** | `droid plugin marketplace add https://github.com/d0br1n/Talkative`, then `droid plugin install talkative@Talkative --scope user` |
| **Grok Build** | `grok plugin install 'd0br1n/Talkative#plugins/talkative' --trust` |
| Goose, Gemini CLI, Kimi Code, Crush, Cline, Kiro, Cursor | `npx skills add d0br1n/Talkative -g -y -a universal` |

The last line copies the skills to `~/.agents/skills`, which these programs read. Cursor was not tried: its command
line does nothing without an account.

## What was tested

On Linux (arm64), December 2026: Claude Code 2.1.358, Codex 0.180.0, OpenCode 2.6.7 and 1.19.6, Pi 1.11.0,
Copilot CLI 1.0.129, Qwen Code 0.31.1 and Antigravity CLI 1.6.4, each in its real program with a scripted model, and Claude Code with a real one too. The Mac and Windows
(WSL2) are supported by the setup and were not tried.

## Checking a harness

    bun test/harness/claude.ts              # also codex, opencode, opencode1, pi, copilot, qwen, antigravity; add names to run single scenarios

This installs the plugin into an empty home, opens the real program in `tmux`, and talks to it through the real agent
side. It needs `tmux`, `git` and that program, uses no login, and touches nothing of yours. `TALKATIVE_CHECK_CODEX`
and the like name a program that is not on the `PATH`.
