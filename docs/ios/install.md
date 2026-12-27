# Installing the Talkative iPhone app

The app is not signed and is not on the App Store. You install it with SideStore, which signs it
with your own free Apple ID. It needs iOS 17 or later.

## What a free Apple ID allows

- An app signed with a free Apple ID expires after 7 days. SideStore re-signs it before then (see
  "Keeping it alive" below). If it expires, the app will not open until you refresh it.
- You can have 3 sideloaded apps at a time, and SideStore is one of them.
- You can create 10 App IDs a week. Each new app you sign uses one. Re-signing the same app does not.

## 1. Install SideStore

Follow SideStore's own instructions at <https://sidestore.io>. They change, so they are not copied
here. You need a computer once, to set it up, and Tailscale is not involved yet.

## 2. Get the app

Pick one.

**From the source (easier to update).** In SideStore, open Sources, tap `+`, and add:

    https://github.com/d0br1n/Talkative/releases/latest/download/source.json

Then open Talkative in the source and tap Get. The link follows the latest release, so a new
release shows up as an update.

**From the `.ipa` file.** Download `Talkative.ipa` from the
[latest release](https://github.com/d0br1n/Talkative/releases/latest), save it in Files on the
iPhone, then in SideStore tap `+` on My Apps and choose the file.

## 3. Keeping it alive

SideStore refreshes apps on its own when it can run in the background, and you can refresh by hand
from My Apps. Check it once a few days in: open My Apps and look at the days left on Talkative.
Whether a refresh leaves background audio working is not known until the device check
(item 8 in [device-checklist.md](device-checklist.md)).

## 4. Start the voice side

If the plugin's setup skill has set up your computer, it runs already: go on with step 5. The skill is described in
[docs/harnesses.md](../harnesses.md).

Otherwise, in a checkout on the laptop or server that runs Talkative, with Tailscale up:

    bun src/main.ts voice

It prints `voice: ready.` when it is ready. To show the code for the iPhone:

    bun src/main.ts code

Setting up the voice side from a clean clone is in [deploy/README.md](../../deploy/README.md).
Both the phone and the voice side must be on the same tailnet, unless they meet at
[a relay](../../deploy/README.md#a-relay-instead-of-tailscale).

## 5. Pair the phone

On the computer, show the pairing code:

    ~/.talkative/bin/talkative pair        # or, in a checkout: bun src/main.ts pair

In Claude Code, `/talkative-qr` shows it too, without passing it to the model.

1. Open Talkative and tap Scan the code, or point the iPhone's own camera at the code and tap
   the link it finds.
2. The app shows the address of the computer. Check that it is yours, and tap Pair with this computer.
   Whoever runs the computer you pair with hears your microphone.
3. iOS asks for microphone access. Allow it.

To type it instead: enter the address and the three words shown above the QR code, and tap Connect.
By a relay there is nothing to type: the app shows the relay's address in step 2. Without a camera, `talkative code` prints
the code as a link while `talkative pair` shows it. Open that link on the phone.

The code changes after every successful pair and each time `voice` starts, so read it again before
you pair a second phone. Five wrong codes lock pairing for 60 seconds. Use one phone at a time: tap Disconnect on
the first before you go on with the second, or it takes the connection back when its network returns.

The phone keeps its pairing for 30 days. If the app says that the pairing doesn't work any more, pair
again. To pair with a different voice side, open Settings (at the top right) and tap "Unpair this iPhone".

## If it does not connect

Read the phone's own log on the voice side:

    tail -f ~/.talkative/phone.log

The app sends its connection lines there. More in the Phone log section of
[deploy/README.md](../../deploy/README.md).
