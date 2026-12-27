# Talkative

Hold spoken conversations with the coding agents on your own computer, from your iPhone. Say which session you mean, talk to its agent, hear when another one finishes, and approve what it asks from your phone. Speech is recognised and spoken on your computer.

The plugin adds three skills: **talkative-setup** installs Talkative and gets it running, **talkative-pair** joins your iPhone by QR code, and **talkative-status** says whether all is well. It also links the sessions you have open in the terminal to your phone, in the harnesses that allow it: [docs/harnesses.md](https://github.com/d0br1n/Talkative/blob/main/docs/harnesses.md) lists them, with how to install the plugin in each.

After installing it, run the setup skill: type `/talkative-setup` and pick it from the list, or in Codex `$talkative-setup`.

**What it does in your sessions.** The plugin's code runs in every session you sit at. It tells the Talkative program on this computer what the agent says and asks, and passes on what you say. That stays on this computer until your own phone asks for it, over your own Tailscale network or, encrypted, by your own relay. Without that program it does nothing. `TALKATIVE_LIVE=off` in a terminal keeps its session out. Codex is different: none of this code runs in its sessions. Talkative reaches them through Codex's own daemon, and `codex --no-daemon` keeps one out.

Talkative is not affiliated with Anthropic, OpenAI, GitHub, Google, Cursor or T3 Tools. It is free software under the [GNU GPL, version 3](LICENSE), without any warranty.
