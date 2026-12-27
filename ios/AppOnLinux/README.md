# The app's own classes on Linux

The screens and LiveKit build only on a Mac, but most of what goes wrong with a connection is in `AppModel` and in `Talkative/Room`. Here they are tested on Linux, as they are, against stand-ins:

    scripts/app-test

- `Sources/LiveKit` has what the app uses of LiveKit 2.20.0. A test says through `Lab` who is in the room, which joins and microphones fail, and when a connection drops; with `Adm` the sound engine follows the rules of the real one.
- `Sources/AVFoundation`, `Combine`, `Security` and `UIKit` have the little the app needs of Apple's frameworks.
- `Tests/AppTests/AppCase.swift` has a computer that answers as version 0.7.0 does.

`ios/scripts/test-app-linux.sh` puts a copy together, and turns the app's waits of seconds and minutes into moments.

What passes here fits what LiveKit's and WebRTC's sources say. What iOS does, above all with the phone locked, only [the checks on an iPhone](../../docs/ios/device-checklist.md) show. When LiveKit is updated, look through `Sources/LiveKit` again.
