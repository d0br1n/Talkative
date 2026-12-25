import Foundation
import TalkativeCore

/// Comes to the computer by the other way, beside the one in use, which stays until the computer has heard the phone
/// there. So a mistake never locks the owner out. The computer decides, and says so: see `Move.verdict`.
@MainActor
final class WayChange {
    let move: Move
    let credentials: Credentials
    let room: RoomController
    /// The computer spoke on the new way: it is in use now.
    var onMoved: @MainActor (ToPhone) -> Void = { _ in }

    init(_ move: Move, credentials: Credentials, log: RemoteLog, audio: AudioSessionController) {
        self.move = move
        self.credentials = credentials
        room = RoomController(log: log, audio: audio, trial: true)
    }

    func start() {
        room.onMessage = { [weak self] m in
            guard let self, self.move.verdict(m) == .moved else { return }
            self.onMoved(m)
        }
        room.join(credentials, mic: false)
    }

    func stop() { room.retire() }
}
