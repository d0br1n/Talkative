# Design: the iPhone app's new look

Date: 2026-12-25. The owner chose this look from a working mock-up. It replaces the look, the wording and the screens in sections 1, 2 (items 2, 3, 4 and 7), 4 and 7 of [the app's first design](2026-11-25-ios-app-design.md); the rest of that document still holds.

## 1. What the owner asked for

- No CRT effect: "it's too tacky".
- An app that looks more like other iPhone apps, with squircle buttons.
- Buttons that feel tactile, confirm what was done, and show when they are inactive, active or in progress. Stop must not be coloured when there is nothing to stop.
- A new settings screen.
- A new logo for the name: the same font without the ASCII, with something done to the letters.
- Clean slanted bars, as in the new icon, in place of the ASCII sound bars.

## 2. The look

- **Amber means live, on, or waiting for the owner. Red means it stops or removes something.** Everything else is neutral. The colours are in `Theme.swift`, for dark and light; a test holds every text colour to 4.5:1 on every ground it is used on.
- **Type:** the system font, in Dynamic Type styles. JetBrains Mono is for code only.
- **Shapes:** Apple's continuous corner everywhere (`.squircle`).
- **The logo** is `Wordmark.svg`: Archivo Black Italic, the font under the old ASCII, with the letters nested into each other at one even gap (T and a, k and a, v and e) and the hole of the second a cut into three sound bars. It is drawn as outlines, so the font is not in the app.
- **The mark** is five slanted bars (`VoiceBars.swift`), leaning like the letters. The icon is the same five, a little slimmer (`ios/scripts/render-icon.py`).

## 3. The voice bars

| Mode | The bars |
|---|---|
| Speaking | follow the agent's voice: its low bands move the middle bar |
| Listening | ripple, and follow the owner's voice |
| Working | a slow wave |
| Waiting for the owner | stand still at 40% |
| Muted, not connected | short dashes, faded |

They stand still with Reduce Motion, and draw nothing new while the app is in the background.

## 4. Buttons

Every button shrinks under the finger, gives a light tap, and springs back. With Reduce Motion it dims instead. iOS silences haptics while an app records, so the audio session asks for them.

| Button | Inactive | Active | In progress | Confirmed |
|---|---|---|---|---|
| Stop | grey outline: nothing to stop | red: the agent works or speaks | "Stopping", until it has stopped or 6 s passed | "Stopped", 1 s |
| Mute | faded: not connected | plain: the microphone is on | a spinner while connecting | amber "Unmute": muted |
| Approve, Deny | faded: the other was chosen | ready | "Approving", until the voice confirms it | "Approved", then the card goes |
| Send | grey: nothing typed | amber | a spinner until the voice has the words | the bar closes |
| Connect (pairing) | grey: something is missing | amber | "Connecting" | "Paired" |
| Settings | | | "Saving", or a spinner on the mode that is coming | "Saved", or the tick moves |

- **Stop always works, whatever it looks like.** The phone may have missed something, and in auto mode stop is the brake.
- **"In progress" never outlasts its cause.** Each one ends with the voice's answer, with an error, with a lost connection, or after a few seconds. Then the button shows what is really in force.
- **The mode in force keeps its tick until the chosen one takes over**, so the app never says that the agent asks while it still does not.
- A typed message that did not arrive stays in the field.

## 5. Screens

- **Main:** the logo and settings; the session with its project, harness and an "Auto" or "Full access" badge; the bars with one or two words on what is going on, and a second line for background jobs, mute and silent replies; the transcript, the owner's words in bubbles and the agent's as plain text; approvals; stop, type and a wide mute.
- **Settings:** before it runs a command (ask me first, or run without asking), the agent's model and effort, the voice, and the connection.
- **Sessions:** every session with its state. The sheet closes once the voice has switched.
- **Pairing:** the mark, the logo, two fields and Connect.

## 6. Looking at it without a Mac

`Demo.swift` puts the app into one situation in the simulator, and `ios/scripts/screens.sh` takes a picture of each: a big and a small iPhone, dark and light. The `screens` job in `ios.yml` does it for every pull request that touches the app and keeps the pictures as an artifact. Haptics, the motion and the microphone still need a phone: see [the device checklist](../ios/device-checklist.md).
