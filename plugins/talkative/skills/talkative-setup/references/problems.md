# When something does not work

Look at what `~/.talkative/bin/talkative doctor` says first. It changes nothing.

## The logs

- Linux: `journalctl _SYSTEMD_USER_UNIT=talkative-voice.service -n 50 --no-pager` (also `talkative-agent`, `talkative-livekit`)
- Mac: `tail -n 50 ~/.talkative/logs/voice.log` (also `agent.log`, `livekit.log`)
- What the phone reports: `tail -n 50 ~/.talkative/phone.log`

## The phone cannot reach this computer

By a relay, when `doctor` has a step `relay`:

1. The step is `ok`. Otherwise its `detail` says what is wrong: no answer, keys that LiveKit refuses, or a clock that is off.
2. The voice side runs. It joins only while the phone is there, which can take a few seconds. Its log says so when somebody was in the phone's room without the right key: then pair again.
3. The plan's minutes may be used up. The project's page on LiveKit's site shows them.
4. A relay does not work from behind a web proxy (`https_proxy`).

By Tailscale:

1. Tailscale is on, on both, with the same account: `tailscale status` lists the iPhone.
2. The address in the app is the one `doctor` names. If this computer's address changed, `doctor` says so and gives the fix.
3. A firewall on this computer lets the phone in on TCP 7880 and 7890 and UDP 50000 to 50019. The user runs one of these, which open them to Tailscale only:
   - firewalld: `sudo firewall-cmd --permanent --zone=trusted --add-interface=tailscale0 && sudo firewall-cmd --reload` (it trusts everything on the user's Tailscale network; if others share that network, open the single ports instead)
   - ufw: `sudo ufw allow in on tailscale0 to any port 7880,7890 proto tcp` and `sudo ufw allow in on tailscale0 to any port 50000:50019 proto udp`
   - Mac: allow `bun` and `livekit-server` when it asks, or in System Settings, Network, Firewall.

## "That code didn't match"

A code works once, and changes when the voice side restarts. Show a new one (the `talkative-pair` skill). Five wrong codes lock pairing for a minute.

## A session is not in the list

- It started before the plugin was installed: restart it.
- The plugin is installed but not on: look in the harness's list of plugins.
- `TALKATIVE_LIVE=off` is set in that terminal.
- `doctor` has a step for that program that begins with `harness-`, for example a line that is missing in the user's shell.
- The program is turned off in the app, under "This computer".
- Nobody sits at it: headless runs and subagents are left out on purpose.

## It stops when the user logs out (Linux)

`loginctl enable-linger` keeps it running. Some systems ask for a password; then the user runs it with `sudo` and their user name.

## Port 7880 is taken

Another LiveKit runs here. If it is an older Talkative's, in Docker, leave it: `start` uses it as it is.
