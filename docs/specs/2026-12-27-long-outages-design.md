# Long outages, with the phone locked

The owner's decision of 2026-12-27: when the connection is away for long, the app comes back by itself, also with the phone locked. Nothing here was tried on an iPhone yet; check 14 of [the device checklist](../ios/device-checklist.md) is for that.

## What happens today

iOS keeps an app with the audio background mode awake while it plays or records. LiveKit tries ten times to get a lost connection back, for about a minute. Then it ends the room, and its sound engine stops. The app would try again every 30 seconds, but iOS has put it to sleep by then. It comes back when the owner opens it.

## Facts this rests on

Read in LiveKit's Swift SDK 2.20.0, the WebRTC it brings (`webrtc-sdk/webrtc` at `7c1a802a`) and the LiveKit server 1.13.11.

1. While LiveKit tries to resume, it does not close the connection, so the microphone goes on running.
2. The server forgets a phone it has not heard for about 20 seconds (`iceDisconnectedTimeout`, `iceFailedTimeout`, `disconnectCleanupDuration`). The first try that gets through is then answered with "join anew". For that LiveKit closes everything, and the microphone stops and starts again within a second or so.
3. LiveKit's "always prepared" recording does not keep the engine running after a room, although `Docs/audio.md` says so: it marks the input as enabled, and the engine runs only while something plays or records.
4. When LiveKit cannot publish the microphone again after such a join, it writes a line to its own log and tells nobody.
5. When the voice plays and the microphone then cannot start, the engine has been stopped to add the microphone, and nothing starts it again: the voice is silent too.

## What the app does

- **LiveKit goes on trying** 400 times instead of 10: from about 40 minutes, when each try fails at once, to under two hours. Until it gets through, the microphone runs, and that keeps the app awake. There is a limit because a computer that is off for the night must not empty the phone's battery. After it, opening the app brings it back, as before.
- **Half a minute more** is asked of iOS for the moment between the old connection and the new one.
- **A microphone that does not start with the phone locked is not off for good.** The app shows "Muted", keeps the owner's choice, tries three more times, and again when it is opened. Before, one refusal meant muted until the owner noticed.
- **The voice is brought back** after such a refusal, by taking the engine away and giving it back.
- **After every new join the app looks** whether the microphone is really published, and does it itself if not.
- **What is typed without a connection is not lost in silence.** LiveKit takes it, and loses it when it joins anew: the app then says that it was not sent. After 20 seconds it is refused at once.
- **A pairing that has run out meanwhile** is noticed when the app is opened. To LiveKit's own tries a refusal is one more failure.

What stays: a few seconds of reception in the middle of a long outage, at a station for example, can put the app to sleep until it is opened. LiveKit then closes the old connection, and its sound with it, and the new join fails. Only half a minute is left for the next one.

## The open question

Whether iOS lets the microphone start again, within that second, while the phone is locked. Apple's texts speak against starting a recording in the background and name only sessions that mix with others, which this one does not. Any outage of more than 20 seconds depends on it today already.

If check 14 shows that iOS refuses: the app comes back, the voice is heard, and the owner has to open the app to be heard. Then the next step is to keep a recording of the app's own running from before the old connection is closed, or CallKit.

## Decided against

- **Playing silence** to stay awake. It does not answer the open question, because the microphone would start after minutes instead of a second.
- **Hurrying when the app is opened** while LiveKit is still trying. A join of the app's own closes the connection that keeps it awake: whoever looks at the phone in a tunnel and locks it again would lose it. LiveKit waits at most 7 seconds between two tries.
