# A relay instead of Tailscale, and the computer's settings on the phone

Status: design, 2026-12-25. Builds on [harness plugins](2026-12-25-harness-plugins-design.md).

## What the owner decided

- Tailscale must not be required. An optional **relay** takes its place: the phone and the computer both connect out to LiveKit, on the user's own account. Tailscale stays as a choice.
- **No desktop app.** The plugin is enough: the agent the user is talking to sets up Talkative, and the harness it runs in.
- What can be set on the computer is also **set from the phone app**, which sends a change when the user makes it.

## What was measured

LiveKit's own end-to-end encryption, `@livekit/rtc-node` 1.2.3 on both ends, a local server, 2026-12-25:

| Question | Result |
|---|---|
| Two ends with the same key | messages and sound arrive |
| A guest without the key listens | about 200 rounds: noise only. The few "hits" came equally often when another tone was played |
| A guest **without** a key sends a message | **delivered** to both ends, and nothing marks it as unencrypted |
| A guest without a key speaks as `phone` | **heard**; the track's `encryptionType` is 0 |
| A guest with a wrong key speaks | not heard |
| A track marked encrypted that carries plain sound | not heard (3 of 3), while a guest without a key hears it |

From the source of the encryption layer (`frame_crypto_transformer.cc`): a frame that ends in a marker is let through unencrypted, and the **server** chooses the marker (`sif_trailer` in its join response). Not tried out yet.

So the library gives secrecy and not authenticity. What follows does not rely on it for messages, and closes the marker for sound.

Not tested: the iPhone library against the computer's, and anything on LiveKit's own service.

## Who is trusted

The relay, and anybody who has a room token but not the key, may drop, delay and count traffic. They must not be able to read or hear anything, act as the phone, act as the computer, or replay something. Whoever holds the paired phone, or can read `~/.talkative`, has everything, as before.

## The key and the envelope

- Pairing gives the phone and the computer one 32-byte **pair key**. HKDF-SHA256 derives from it the media key and one key for each direction.
- In relay mode **every** phone-protocol message travels in an envelope: AES-256-GCM, with the direction, both ends' connection nonces and a counter as authenticated data. Each end picks a fresh nonce for each connection. A counter that does not go up is dropped. A message without an envelope is dropped, and never answered.
- Nothing is done for the phone, and no sound is listened to, until its first valid envelope on this connection.
- **Sound** uses the library's encryption, with **a key for each sender and each connection**. One media key for both, as this design first had it, is unsafe. Measured: a guest with a room token and no key could send the computer's own voice back as the phone's track, and could replay the phone's sound from an earlier room; both were heard in full. With the keys below neither is heard, and a normal conversation is.
  - `sound.X = hex(HKDF-SHA256(key = the 32 bytes of the media key, salt = computer nonce | phone nonce, info = "talkative/2 sound from the phone"` or `"... from the computer", 32 bytes))`, with the nonces of the open connection. In TypeScript: `SealedEnd.sound`.
  - Each time the envelope opens, both ends set both keys, as text, at index 0: `sound.phone` for the participant `phone`, `sound.computer` for the computer's participant, whose identity starts with `voice-`.
  - Options, set explicitly on both ends because the defaults differ: not a shared key, salt `LKFrameEncryptionKey`, ratchet window 0, ring size 16, failure tolerance -1, PBKDF2, 128 bits, frames dropped while there is no key.
  - Known answer: media key `518db635a35ec3cf7c6501729ec876f7ae91000e0065b97e63a26eaa227b4704`, computer nonce `da67dd232c9780975651a805e35bd9ef`, phone nonce `a5860012e0e2dd313c0ef8c6784046bd` give phone `5782d88f51937ac1dc4b6ce3ae89f9a9d012909081b0c1c5b4a2f991c73faefb` and computer `39644a2dfae8d1ab22d2ed987f100bfae640f9118bd4a91766c8c60946bf7ce5`.
  - Use the option that encrypts **sound only**: `e2ee` in `@livekit/rtc-node`, `RoomOptions(e2eeOptions:)` on the iPhone, although both are marked as old. The newer one also encrypts data, and the envelope's greeting, which the sound keys come from, travels as data: nothing would ever open.
  - A track whose `encryptionType` is not GCM is never listened to.
  - **The relay must not be able to switch encryption off.** Both libraries encrypt a track only if the *relay's* answer says that it is encrypted (`TrackInfo.encryption`). Measured on the computer's library: with a relay that answers "not encrypted", a guest heard the computer in full; one that first said GCM and then "none" got plain sound accepted. On the computer, the signalling proxy writes GCM into every track it passes on.
  - **On the iPhone** (LiveKit 2.20.0, from its source, `E2EEManager.swift`: not run) the same rule holds, there is no proxy, and the encryption is attached a moment *after* the track is published. So in relay mode the app fails closed:
    - The microphone's samples are zeroed at the source, in `AudioManager.shared.capturePostProcessingDelegate`, until the room delegate has reported `didUpdateE2EEState` `.ok` for **the publication in use now**, its `encryptionType` is GCM, and the envelope is open. The library reports `.ok` only after it has encrypted a frame, and the silent frames bring that about. If it does not come within a few seconds, the track is unpublished and the owner is told that the relay does not allow encrypted sound.
    - Any other state, a new publication, the start of any reconnect, or the envelope closing silences it again **at once**. On a full reconnect the library publishes again by itself without its encryptors: either leave and join anew, or show from the source that no sample can get out in between.
    - The computer's track is played only under the same three conditions.
    - The gate is a small type in TalkativeCore without LiveKit in it, with tests: its default is silence.
- **The marker**: the computer connects to the relay through a small signalling proxy of its own on loopback, which replaces `sif_trailer` in the join response with random bytes. If that turns out not to hold, the docs say plainly that a dishonest relay could speak to the agent.
- Approvals are already made only by a tap in the app, never by voice. That stays.

## Pairing without a direct path

- The QR code (link version 2) holds the relay's address, what is needed to join a pairing room for a few minutes, and a one-time secret of 128 bits. Never the pair key, nor LiveKit's API secret. It has to fit an 80×24 terminal, or say how to make it fit.
- In the pairing room both ends make an X25519 key each. The one-time secret authenticates the exchange. The computer then sends the room name, the room token and the pair key, sealed. A picture of the QR code taken later is worth nothing.
- One code pairs one phone, and lapses after a few minutes. A wrong attempt uses it up; `talkative pair` shows a new one.
- The three words are too weak for this. They stay for Tailscale and the same network, as they are now, along with version 1 of the link.

## Tokens, unpairing, minutes

- Room tokens last 30 days. The computer sends the phone a new one, sealed, when the one in use is more than a day old.
- `talkative unpair`, or a button in the app, changes the room name and the pair key. An old token then opens an empty room.
- The computer joins only while the phone is there: it asks the relay's API every few seconds who is in the room. **To be found out:** whether that counts towards the free minutes. It cannot be checked without an account.

## Settings on the phone

Already there: before it runs a command, model, effort, reply length. New, under "This computer":

| Setting | Notes |
|---|---|
| Voice, and speech recognition | from what is installed; says that the voice restarts |
| Sessions in terminals on or off, and each harness | off means its sessions are not listed. Shows a harness that needs one more step, and which |
| Connection | shows Tailscale or relay. Changing it: see below |
| Unpair this iPhone | as above |
| Version | and whether the computer has a newer one waiting |

- Two new messages: `setup` to the phone (all values, the choices for each, and what cannot be changed now) and `setup` from it (`id` and what changes). The computer checks, saves to `config.json`, applies, and answers with the values **in force**. The app shows a change as saving until then. An older app or computer never sees these messages (`PHONE_PROTOCOL` 3).
- For the relay, protocol 3 also has, in `src/shared/phone.ts`: to the phone `move` `{id, to, address, room, token, key?}` (join there now), `token` `{token}` (keep this one from now on), and `ways` in `setup` (which connections can be chosen, and why not); from the phone `setup` with `connection` and, for a relay not yet known, `relayAddress`, `relayKey` and `relaySecret`: all three or none, and nothing else with them.
- The first connection cannot be set from the phone, since it carries the settings. After that, the relay's address and keys may be typed in the app, but are only sent over Tailscale or in an envelope, and never sent back.
- **Changing the connection keeps the old one** until the phone has joined by the new one, and goes back to it after a minute without the phone.
- Never from the phone: addresses to listen on, any stored secret, installing software, T3 Code's full access.

## The setup skill

- It asks how the phone should reach the computer, and explains both ways in a sentence each: relay (one sign-up, no other app) or Tailscale (an account, and an app on both devices).
- For the relay the user runs `talkative relay` in a terminal of their own. It asks for the address, key and secret without showing them, so that they never enter the conversation.
- It finishes **the harness it runs in**, from a table with a check for each: what to switch on, what to restart, which starter to use. `doctor --json` reports it as a step, `harness`.
- Whatever can be changed later in the app is not asked during setup.

## Order of work

1. Envelope, keys and pairing exchange, in TypeScript and Swift, on shared samples.
2. The computer's side of the relay: proxy, joining on demand, `talkative relay` and `unpair`, `doctor`.
3. `setup` messages, and applying and saving settings.
4. The app: link version 2, envelope, "This computer". In files of its own, because the redesign replaces the present options screen.
5. The setup skill.
6. An attack on the whole by somebody who did not build it, including real sound with the marker.
7. In CI, on a Mac: the iPhone library and the computer's in one room.

Everything is off until the user chooses the relay. A computer that is already set up behaves as before.
