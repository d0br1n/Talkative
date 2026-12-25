# Talkative

Hold spoken conversations with the coding agents on your own computer, from your iPhone. Say which session you mean, talk to its agent, hear when another one finishes, and approve what it asks from your phone. Speech is recognised and spoken on your computer.

The plugin adds three skills: **setup** installs Talkative and gets it running, **pair** joins your iPhone by QR code, and **status** says whether all is well. It also links the sessions you have open in the terminal to your phone, in the harnesses that allow it: [docs/harnesses.md](https://github.com/d0br1n/Talkative/blob/main/docs/harnesses.md) lists them, with how to install the plugin in each.

After installing it, run the setup skill: `/talkative:setup` in Claude Code and Copilot, `$talkative:setup` in Codex, `/talkative-setup` in OpenCode, `/skill:setup` in Pi.

**What it does in your sessions.** The plugin's code runs in every session you sit at. It tells the Talkative program on this computer what the agent says and asks, and passes on what you say. That stays on this computer until your own phone, on your own Tailscale network, asks for it. Without that program it does nothing. `TALKATIVE_LIVE=off` in a terminal keeps its session out.

Talkative is not affiliated with Anthropic, OpenAI, GitHub, Google, Cursor or T3 Tools. MIT licence.
