import Foundation
import UIKit

/// About half a minute more from iOS. With the phone locked it puts the app to sleep soon after the last sound, and
/// between two connections there is none.
@MainActor
final class Grace {
    private var id = UIBackgroundTaskIdentifier.invalid

    func begin() {
        guard id == .invalid else { return }
        id = UIApplication.shared.beginBackgroundTask(withName: "reconnect") { [weak self] in
            MainActor.assumeIsolated { self?.end() }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
