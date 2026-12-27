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

Do: Open the app. Enter the voice side's Tailscale IP under Address and the three words under Code,
tap Connect, and allow the microphone.

Expect: Connect is grey until both are filled in, says "Connecting" and then "Paired". The pairing screen goes away and the main screen shows the connection coming up. Say
something and the agent answers.

Result:

### 1b. Pair by QR code

Do: Run `talkative pair` on the computer. Scan the code (a) with Scan the code in the app, (b) with the
iPhone's own camera while the app is closed, (c) the same while Settings is open and the phone is paired already.
Show the code in a dark and in a light terminal.

Expect: Each time the app shows the computer's address and pairs only after a tap. In (c) it says that the new
pairing replaces the old one, and the conversation goes on. `talkative pair` says `Paired.`

Result:

### 1c. A relay

Do: Run `talkative relay` on the computer with a LiveKit project of your own, then `start` and `pair`. Turn Tailscale
off on the phone and scan the code. Then, by the relay: talk, mute and unmute, turn on flight mode for ten seconds,
lock the phone while the agent answers, and change to Tailscale and back in Settings, under This computer.

Expect: The app shows the relay's whole address before it pairs. The agent hears you and you hear it, each time.
After a change the old connection stays until the new one works. The first half second after connecting is not heard.

Result:

### 1d. This computer

Do: In Settings, open This computer. Change the voice and the speech recognition, turn one harness off and on.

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

Do: During a conversation, take the earbuds out, talk to the phone's loudspeaker and mic, then put them
back in. Also try switching to another Bluetooth output and back, if you have one. Then take the earbuds out
again, turn the volume all the way up, put the phone on a table, ask for a long reply, and say nothing while
it is read.

Expect: Without earbuds the voice comes from the loudspeaker at the bottom of the phone, not from the
earpiece at the top, and with earbuds in only from those. Audio moves to the new route without a restart. The
conversation keeps going, and the voice does not stay silent after the switch. At full volume it reads the whole
reply: it does not stop as if you had cut in, and nothing it said turns up in the transcript as your words.

Result:

### 4. Take a phone call mid-conversation

Do: While talking, call the iPhone from another phone and answer. Talk, hang up, and wait.

Expect: The conversation pauses for the call. After you hang up, it comes back without you opening
the app, or with one tap if it does not. Note which one happened.

Result:

### 5. Cross from Wi-Fi to cellular

Do: Start a conversation on Wi-Fi. Turn Wi-Fi off, or walk out of range, so the phone moves to
cellular. Then turn Wi-Fi on again.

Expect: The status line shows "Reconnecting" while the network changes. The app reconnects on its own, and
you can keep talking. You do not need to open Settings or pair again.

Result:

### 6. Approve from the card

Do: Ask the agent to do something that needs approval. A card ("Approve this command?") shows up
with Deny, Approve and a 30-minute countdown. Tap Approve. Then ask for another and tap Deny.

Expect: Approving lets the agent go on. Denying makes it stop that action and say so. The card
goes away after you choose.

Result:

### 7. Press an AirPods stem to stop

Do: While the voice is speaking a long reply, press the stem on your AirPods. This is iOS 17
press-to-mute, and it only works on AirPods that support it. If yours do not, write that down and
use Stop on the main screen instead.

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

Do: Get an approval card on screen, lock the phone, and wait 5 minutes. Unlock it.

Expect: The card is still there, the countdown has run down by about 5 minutes, and Approve
still works.

Result:

### 10. Reduce Motion freezes the mark

Do: Open Settings, then Accessibility, then Motion, and turn on Reduce Motion. Return to
Talkative while the agent is working or speaking.

Expect: The five voice bars stand still, and buttons dim under your finger instead of shrinking. Turn
Reduce Motion off and both move again.

Result:

### 11. Light mode

Do: Set the iPhone to Light appearance (Settings, Display & Brightness). Open the main screen,
Settings, Sessions and the pairing screen.

Expect: A light grey ground, white cards, dark text and orange bars. Text is readable everywhere. It
fails if a screen stays dark or if any text is hard to read. Note which screen.

Result:

### 12. The settings work

Do: Open Settings (the button at the top right). Change the reply length, model and effort, and turn
"Read replies aloud" and "Microphone" off and on. When there are no sessions, start a new conversation
there too. Then tap Disconnect and Connect.

Expect: Each change says "Saving" and then "Saved", and takes effect: replies get shorter or longer,
silence follows the switch, and nothing is heard from you while the microphone is off. Disconnecting
and connecting work without pairing again.

Result:

### 13. The phone log receives the app's connection lines

Do: With `tail -f ~/.talkative/phone.log` running on the voice side, open the app, pair or
reconnect, and then turn the Wi-Fi off and on (check 5).

Expect: Lines appear in the form `<UTC time> <info|error> <text>`, covering the connection and the
reconnect, within a few seconds of each event while the app is connected. Copy a few of them
below. This repository is public: before pasting, replace device names with a placeholder (for
example `<Name>'s AirPods` instead of the real name in a route line).

Result:

### 14. A long outage while locked

Do: Without earbuds, talk to a session, then lock the phone and put it on the table. On the locked screen, open Control
Centre and turn on Airplane Mode; see that Wi-Fi goes off with it. Leave the phone alone for five minutes. Turn
Airplane Mode off in the same way, without unlocking, and wait half a minute. Then speak. If nothing answers, wait two
more minutes and speak again. Only then unlock the phone and open the app.

Expect: The app comes back without being opened: you are heard from the locked phone, and hear the answer. If you hear
the voice but it does not hear you, write down whether that changed after a minute or two, or only when you opened the
app. Then the microphone is on again at once, unless you had muted it yourself. If the phone had a connection for a
moment during the five minutes, do it again: after that the app may stay asleep until it is opened.

Copy the lines of the phone log from "connection lost" on, with device names replaced as in check 13. They say what the
sound engine did at each step, and how long ago each line was written. "microphone published: the app is in the
background" means that it works. "microphone: could not turn on" with a number after "error code" means that iOS refused
it: see [the design](../specs/2026-12-27-long-outages-design.md) for what comes next.

Result:

## Sessions through T3 Code

These need the agent side connected to T3 Code (`bun src/main.ts t3`, see section 10 of
[the T3 connector design](../specs/2026-12-24-t3-connector-design.md)), with at least two sessions
open in T3 Code. The session you are talking to shows at the top of the main screen.

### 15. Switch sessions by voice with the screen locked

Do: Talk to one session, put earbuds in and lock the phone. Say "what's running", then "switch to"
and the name of another session. Ask it something only that session knows. Then say "who am I
talking to". Unlock the phone.

Expect: You hear the numbered list, then the new session's title and harness, and the answer comes
from that session. The last question names it too. After unlocking, its name is at the
top, and the transcript has a line with its title where you switched, once.

Result:

### 16. Switch sessions on screen

Do: While the voice is speaking a reply, tap the session at the top of the screen. Read the
list, then tap another session. Open the list again. Repeat once with VoiceOver on, and once with
the largest text size.

Expect: The list shows each session's title, project, harness and state in words, with a tick
on the one you are talking to. Tapping one shows a spinner, then the tick, and closes the list. It stops
the reply being spoken, and the voice says the new title and harness. With
VoiceOver, each row reads its title, state, project and harness, and the current one is announced
as selected. At the largest text size nothing overlaps.

Result:

### 17. An approval from a session you are not talking to

Do: Ask one session for something that needs approval, and switch to another session before the
request arrives. Wait more than 30 minutes, then tap Approve. Then get a second request, lock
the phone, turn on Airplane Mode, and answer that request in T3 Code at the desk. Turn Airplane
Mode off and unlock the phone.

Expect: The card names the session it came from, shows no countdown, and says "Waits until you
answer, here or at the computer". It is still there after 30 minutes, and approving lets that session go
on while you keep talking to the other one. The second card goes away by itself once the phone has
reconnected, and the transcript keeps a `No longer waiting:` line for it.

Result:

### 18. A Codex session

Do: With Codex installed and signed in on the T3 Code machine, switch to a Codex session. Ask it a
question, interrupt it with Stop, ask it for something that needs approval, and answer the
card. Then open Settings and change the model.

Expect: The session at the top says Codex. Replies are spoken and shown as
they are for Claude, stop and approve work, and the app says why the model did not change.

Result:

### 19. The voice side restarts while the app is open

Do: Get two approval cards from T3 Code sessions, turn "Read replies aloud" off in Settings, and leave the
app open. Stop the voice side, answer one of the two requests in T3 Code, and start the voice side
again. Say "switch to" and the name of another session, then turn "Read replies aloud" back on.

Expect: Without a tap, the answered card goes away and the other stays, with no countdown and no
second vibration. The voice stays silent until you turn it on. The session at the top
follows the switch, and the list in the sessions sheet is never empty. The phone log has
a line that ends in `joined the room`.

Result:

### 20. Mute and auto mode

Do: Tap Mute, talk, and tap Unmute. In a T3 Code session, ask for a command that needs approval. While
the card waits, open Settings, choose "Run without asking", and approve the card. When the agent has
finished, ask for another command. Then choose "Ask me first" and ask for a third.

Expect: While muted the button is amber, the screen says "Muted", the bars are short dashes, and
nothing you say appears. In Settings the tick stays on "Ask me first", with a spinner on the other, until
the agent has finished. After that the session shows "Auto" and the second command runs without a
card. The third one asks again.

Result:

### 21. The buttons

Do: With the microphone on, tap each button on the main screen and hold one for a moment. Ask for
something long, then tap Stop while the agent works, and again while it speaks. Type a message and send
it. Turn on Airplane Mode, type another and send it.

Expect: Every tap can be felt, also while the microphone is on, and a tap does not cut the agent off or
put words in the transcript. Stop is grey when nothing runs, red while the agent works or speaks, and says
"Stopping" and then "Stopped". The first message appears and the field closes. The second one stays in the
field, and the transcript says that it was not sent.

Result:

### 22. A new session with another agent

Do: With two projects and two agents ready in T3 Code (Claude and Codex, say), talk to a Claude session.
Tap the session at the top, then New session. Look at what is chosen, pick the other agent and another
project, and tap Start. Say what it should do. Then uninstall or switch off one of the agents in T3 Code,
switch it on again, and open New session once more. Repeat once with VoiceOver on, and once with the
largest text size.

Expect: The agent and project of the session you were in are chosen at first. After Start both sheets
close, the voice says that you are talking to a new session, with its agent and project, and the top of
the screen shows them too. The session appears in T3 Code once you have said something. An agent that got
ready meanwhile is in the list within about 15 seconds, without closing anything. One that you had
chosen and that is gone leaves nothing chosen, and the button says "Choose an agent". With VoiceOver the
chosen agent is announced as selected. At the largest text size the project and the agents can be read.

Result:

### 23. Your own voice commands

Do: Open Settings, then Voice commands, and read what is built in. Tap Add a command, write "ship it" and tap
Say it once, and say it. Let Talkative tell the agent something of two lines, and save. Close Settings and say
"ship it" to a session. Add one that starts a session in another project with another agent, and one that
switches to a session, and say both from a third session. Try to save "stop", "yes" and "ship it" once more as new
commands. Tap Say it once and stay silent, and once more and start Siri. Mute the microphone on the main screen,
and say a phrase in the editor once. Type a misspelt last word that the keyboard would correct, and tap Save without
a space. Change the text of "ship it",
then delete it. Restart the voice side and look at the list again. Repeat once with VoiceOver on, and once
with the largest text size.

Expect: What was heard is shown under Say it once and appears nowhere else: not in the transcript, and no agent
answers it. If it was "Chip it", that runs the command too once it is saved. In the transcript both lines of the
text stand under "ship it", and the agent does what they say. The other two are confirmed aloud, with the session
you are in now. "Stop", "yes" and the second "ship it" are refused with a reason, and the editor stays open.
Silence ends Say it once within half a minute, and Siri at once, with a line that says so. What you say after that,
with the microphone on, goes to the agent. Muted, the button says "Unmute and say it once", and the microphone is off
again afterwards. The corrected word is what is saved.
Delete asks first, and "ship it" then goes to the agent as you say it. The rest of the list is still there after the
restart. At the largest text size every phrase and what it does can be read.

Result:

### 24. What comes and goes

Do, over Tailscale:

1. Stop the voice side on the computer while the app is connected, type a message, then start the voice side again.
2. Turn "Read replies aloud" off, and restart the voice side.
3. End a call while a second one waits.
4. Turn on Airplane Mode for some minutes, turn it off, and open the app.
5. Turn the microphone off for Talkative in the Settings app, open Talkative again, and tap Unmute.

Expect:

1. The screen says "Connecting", the message gets "Not connected; that wasn't sent.", and "Listening" is back by
   itself. After an ordinary connect, "Connecting" does not stay.
2. It is still off, on the phone and in what you hear.
3. The app says "Muted" until the microphone is really back. Opening the app, or Unmute, brings it back.
4. It connects within a few seconds, not after half a minute.
5. The conversation says that Talkative may not use the microphone, and where to allow it.

Result:

### 25. The licences

Do: Open Settings, scroll to the end, and tap Licences. Scroll fast to the end of the text and back. Tap the
address. Hold a finger on a paragraph and copy it. Repeat once with VoiceOver on, and once with the largest text
size.

Expect: Talkative's own licence comes first, then a list of what is in the app, then the texts. Scrolling does not
stick. The address opens the project in the browser. VoiceOver reads paragraph by paragraph and announces the headings.
At the largest text size no line is cut off.

Result:

## Failures

For each check that fails, write it up as a follow-up: the check number, what you did, what
happened, and the matching lines from `~/.talkative/phone.log` if there are any, with device names
replaced as in check 13.
