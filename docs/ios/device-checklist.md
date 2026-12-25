# Device checklist

Checks to run on a real iPhone, with the Talkative app installed through SideStore (see
[install.md](install.md)). The design behind them is in section 9 of
[the iOS app design](../specs/2026-11-25-ios-app-design.md).

No results are recorded yet. Fill in each `Result:` line, with the date, the iPhone model, the iOS
version and the earbuds you used. Write what happened, not just pass or fail.

Before you start:

- The voice side and the agent are running (`bun src/main.ts voice`, `bun src/main.ts agent`).
- Tailscale is up on the phone and on the voice side.
- In another terminal, run `tail -f ~/.talkative/phone.log`. You need it for checks 13 and 14.

Run the checks in order. Some depend on the phone being paired.

## The eight checks from the design

### 1. Pair

Do: Open the app, enter the voice side's Tailscale IP in `pair › voice side` and the code in
`pair › code`, tap `[ connect ]`, and allow the microphone.

Expect: The pairing screen goes away and the main screen shows the connection coming up. Say
something and the agent answers.

Result:

### 1b. Pair by QR code

Do: Run `talkative pair` on the computer. Scan the code (a) with `[ scan the code ]` in the app, (b) with the
iPhone's own camera while the app is closed, (c) the same while Options is open and the phone is paired already.
Show the code in a dark and in a light terminal.

Expect: Each time the app shows the computer's address and pairs only after a tap. In (c) it says that the new
pairing replaces the old one, and the conversation goes on. `talkative pair` says `Paired.`

Result:

### 1c. A relay

Do: Run `talkative relay` on the computer with a LiveKit project of your own, then `start` and `pair`. Turn Tailscale
off on the phone and scan the code. Then, by the relay: talk, mute and unmute, turn on flight mode for ten seconds,
lock the phone while the agent answers, and change to Tailscale and back in Options, under This computer.

Expect: The app shows the relay's whole address before it pairs. The agent hears you and you hear it, each time.
After a change the old connection stays until the new one works. The first half second after connecting is not heard.

Result:

### 1d. This computer

Do: In Options, open This computer. Change the voice and the speech recognition, turn one harness off and on.

Expect: Each change says that it is being saved, and counts once the computer has answered. The new voice is heard in
the next reply. The sessions of a harness that is off leave the list, and come back with it.

Result:

### 2. Talk with the screen locked

Do: Start a conversation, put earbuds in, and lock the phone. Ask a question that takes the agent a
little while to answer. Keep talking for at least 5 minutes, with the phone locked the whole time.

Expect: The conversation keeps going. You hear replies and the agent hears you. The app does not
drop out when the screen goes dark. Unlock the phone and the transcript matches what was said.

Result:

### 3. Switch AirPods in and out

Do: During a conversation, take the earbuds out, talk to the phone's speaker and mic, then put them
back in. Also try switching to another Bluetooth output and back, if you have one.

Expect: Audio moves to the new route without a restart. The conversation keeps going, and the
voice does not stay silent after the switch.

Result:

### 4. Take a phone call mid-conversation

Do: While talking, call the iPhone from another phone and answer. Talk, hang up, and wait.

Expect: The conversation pauses for the call. After you hang up, it comes back without you opening
the app, or with one tap if it does not. Note which one happened.

Result:

### 5. Cross from Wi-Fi to cellular

Do: Start a conversation on Wi-Fi. Turn Wi-Fi off, or walk out of range, so the phone moves to
cellular. Then turn Wi-Fi on again.

Expect: The status line shows `… reconnecting` while the network changes. The app reconnects on its own, and
you can keep talking. You do not need to open Options or pair again.

Result:

### 6. Approve from the panel

Do: Ask the agent to do something that needs approval. An `┌─ approval needed` panel shows up with
`[ approve ]`, `[ deny ]` and a 30-minute countdown. Tap `[ approve ]`. Then ask for another and
tap `[ deny ]`.

Expect: Approving lets the agent go on. Denying makes it stop that action and say so. The panel
goes away after you choose.

Result:

### 7. Press an AirPods stem to stop

Do: While the voice is speaking a long reply, press the stem on your AirPods. This is iOS 17
press-to-mute, and it only works on AirPods that support it. If yours do not, write that down and
use `[ stop ]` on the main screen instead.

Expect: The voice stops. The agent is not interrupted and keeps working. You can then speak or
type as normal.

Result:

### 8. The 7-day SideStore refresh

Do: Leave the app installed for a week. After about 6 days, open SideStore and look at the days
left on Talkative. Refresh it (or let SideStore do it), then repeat check 2 for a minute or two.

Expect: The app opens after the refresh and still keeps audio running with the screen locked. This
is not known in advance: whether background audio survives re-signing is only found out here.

Result:

## Added checks

### 9. Approvals survive locking the phone for 5 minutes

Do: Get an approval panel on screen, lock the phone, and wait 5 minutes. Unlock it.

Expect: The panel is still there, the countdown has run down by about 5 minutes, and `[ approve ]`
still works.

Result:

### 10. Reduce Motion freezes the mark

Do: Open Settings, then Accessibility, then Motion, and turn on Reduce Motion. Return to
Talkative while the agent is working or speaking.

Expect: The voice-bar mark (the 15 rows of bars under the status line on the main screen) freezes
to a still frame, and the wordmark's flicker stops too. Turn Reduce Motion off and both move again.

Result:

### 11. The light theme (amber printout)

Do: Set the iPhone to Light appearance (Settings, Display & Brightness). Open the main screen,
Options and the pairing screen.

Expect: The app shows its light theme, the amber printout: a cream background (#F5EEE0), dark ink
text (#1B1409) and a burnt-orange accent (#A85200). There is no glow, no scanlines and no vignette.
Text is readable everywhere. It fails if a screen stays dark, if you see glow, scanlines or a
vignette, or if any text is hard to read. Note which screen. Dark appearance is the phosphor
monitor theme, so switching back should bring that one back.

Result:

### 12. The options work

Do: Open Options (the gear). Change verbosity, model and effort, and turn the voice audio and
microphone switches off and on. Try `[ new conversation ]`, then `[ leave ]` and `[ rejoin ]`.

Expect: Each change takes effect: the agent's replies change with verbosity, silence follows the
audio switch, and nothing is heard from you while the microphone is off. A new conversation starts
fresh. Leave and rejoin work without pairing again.

Result:

### 13. The phone log receives the app's connection lines

Do: With `tail -f ~/.talkative/phone.log` running on the voice side, open the app, pair or
reconnect, and then turn the Wi-Fi off and on (check 5).

Expect: Lines appear in the form `<UTC time> <info|error> <text>`, covering the connection and the
reconnect, within a few seconds of each event while the app is connected. Copy a few of them
below. This repository is public: before pasting, replace device names with a placeholder (for
example `<Name>'s AirPods` instead of the real name in a route line).

Result:

### 14. Reconnect while locked, without opening the app

Do: Join, lock the phone, and turn its network off (Wi-Fi and cellular, or Airplane Mode) for more
than a minute. Turn it back on and leave the phone locked.

Expect: The app reconnects without being opened: speaking to it from the lock screen works again,
and the phone log shows the reconnect. If it only reconnects once you open it, record that.

Result:

## Sessions through T3 Code

These need the agent side connected to T3 Code (`bun src/main.ts t3`, see section 10 of
[the T3 connector design](../specs/2026-12-24-t3-connector-design.md)), with at least two sessions
open in T3 Code. The name of the session you are talking to shows under the status line.

### 15. Switch sessions by voice with the screen locked

Do: Talk to one session, put earbuds in and lock the phone. Say "what's running", then "switch to"
and the name of another session. Ask it something only that session knows. Then say "who am I
talking to". Unlock the phone.

Expect: You hear the numbered list, then the new session's title and harness, and the answer comes
from that session. The last question names it too. After unlocking, its name is under the status
line, and the transcript has a `###` heading with its title and harness where you switched, once.

Result:

### 16. Switch sessions on screen

Do: While the voice is speaking a reply, tap the session's name under the status line. Read the
list, then tap another session. Open the list again. Repeat once with VoiceOver on, and once with
the largest text size.

Expect: The list shows each session's title, project, harness and state in words, with `[current]`
on the one you are talking to. Tapping one closes the list, stops the reply being spoken, and the
voice says the new title and harness. `[current]` has moved when you open the list again. With
VoiceOver, each row reads its title, state, project and harness, and the current one is announced
as selected. At the largest text size nothing overlaps.

Result:

### 17. An approval from a session you are not talking to

Do: Ask one session for something that needs approval, and switch to another session before the
request arrives. Wait more than 30 minutes, then tap `[ approve ]`. Then get a second request, lock
the phone, turn on Airplane Mode, and answer that request in T3 Code at the desk. Turn Airplane
Mode off and unlock the phone.

Expect: The panel names the session it came from, shows no countdown, and says "Waits until you
answer here or in T3 Code." It is still there after 30 minutes, and approving lets that session go
on while you keep talking to the other one. The second panel goes away by itself once the phone has
reconnected, and the transcript keeps a `No longer waiting:` line for it.

Result:

### 18. A Codex session

Do: With Codex installed and signed in on the T3 Code machine, switch to a Codex session. Ask it a
question, interrupt it with `[ stop ]`, ask it for something that needs approval, and answer the
panel. Then open Options and change the model.

Expect: The name under the status line and the heading say Codex. Replies are spoken and shown as
they are for Claude, stop and approve work, and the app says why the model did not change.

Result:

### 19. The voice side restarts while the app is open

Do: Get two approval panels from T3 Code sessions, turn the voice audio off in Options, and leave the
app open. Stop the voice side, answer one of the two requests in T3 Code, and start the voice side
again. Say "switch to" and the name of another session, then turn the voice audio back on.

Expect: Without a tap, the answered panel goes away and the other stays, with no countdown and no
second vibration. The voice stays silent until you turn it on. The name under the status line
follows the switch, and the list in the sessions sheet is never empty. The phone log has
a line that ends in `joined the room`.

Result:

### 20. Mute and auto mode

Do: Tap `[ mute ]` on the main screen, talk, and tap `[ unmute ]`. In a T3 Code session, ask for a
command that needs approval. While the panel waits, open Options, set approvals to `auto`, and approve
the panel. When the agent has finished, ask for another command. Then set approvals back to `ask` and
ask for a third.

Expect: While muted the button is filled, the status line says so, and nothing you say appears. Options
says that auto starts when the agent finishes. After that the name under the status line ends in
`auto` and the second command runs without a panel. The third one asks again.

Result:

## Failures

For each check that fails, write it up as a follow-up: the check number, what you did, what
happened, and the matching lines from `~/.talkative/phone.log` if there are any, with device names
replaced as in check 13.
