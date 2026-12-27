# Known and not fixed

Found in the review of 2026-12-27 and left as they are, because they are rare, or because fixing them needs a decision or an iPhone. Take a line out when it is done.

## The app

- A microphone that takes too long to get through on a stalled network is shown as "Muted" when the app is open. Unmute brings it back.
- "Audio on", said while the phone is reconnecting and after reading aloud had been off, is lost. Saying it again works.
- After `talkative unpair` on the computer over Tailscale, the phone stays in the old, empty room and says "Connecting". A line in the conversation says that it was unpaired.
- Unmute during a phone call says "Listening" although nobody can be heard until the call ends.
- A few seconds of reception in the middle of a long outage, at a station for example, can put the app to sleep until it is opened.
- When a call ends with the phone locked and iOS does not give the sound back, the microphone stays off until the app is opened.

## The voice side

- Lines that are no announcements, such as "I've lost the agent.", are still spoken while no phone is there.
- A question that is asked while no phone is there counts as heard. When the focus moves to another session before the phone is back, nobody tells the owner of it.
- Text with very many control characters and quotes takes the sentence splitter up to half a second.

## The agent side and the plugins

- Codex's approval to connect to a host names the host, but not the command that wants to.
- In OpenCode, a tool called `patch` of an MCP server called `apply` is told as an edit in the activity lines. Approvals are not affected.
- When a plugin is newer than the program and asks something the program does not know, the owner is not told that something waits at the desk. No plugin of today does that.

## Never tried for real

- A relay with LiveKit's cloud; macOS or WSL2 as the computer; more than one phone at a time.
- A Claude Code older than 2.1.358 with a single Claude that gets several messages at once.
- A Mac that slept: whether its link to the voice side comes back by itself, as it does on Linux.
