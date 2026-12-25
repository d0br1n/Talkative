import SwiftUI
import TalkativeCore

/// What a code for a relay offers. Any web page can open such a link, and whoever made it hears this phone's
/// microphone afterwards. So the owner sees which relay it is, and decides.
struct RelayPairOffer: View {
    let offer: RelayOffer
    @ObservedObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var pairing = false
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Relay") { Text(verbatim: offer.address).textSelection(.enabled) }
                } footer: {
                    Text(verbatim: "Pair only if you have just scanned this code from your own computer's screen. The computer you pair with hears your microphone, also while the phone is locked.")
                }
                Section {
                    Text(verbatim: "The relay carries your voice and messages encrypted. It can't hear or read them.")
                }
                if model.credentials != nil {
                    Section { Text(verbatim: "This phone is paired already. The new pairing replaces the old one.") }
                }
                if let failure {
                    Section { Text(verbatim: failure).foregroundStyle(.red) }
                }
                Section {
                    Button { Task { await pair() } } label: {
                        HStack {
                            Text(verbatim: pairing ? "Pairing" : "Pair with this computer")
                            if pairing { Spacer(); ProgressView() }
                        }
                    }
                    // one code, one try: the computer shows a new one for the next
                    .disabled(pairing || failure != nil)
                }
            }
            .navigationTitle("Pair this iPhone")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(pairing) }
            }
        }
        .interactiveDismissDisabled(pairing)
        .presentationDetents([.medium, .large])
    }

    private func pair() async {
        pairing = true
        defer { pairing = false }
        do {
            try await model.pair(offer: offer)
            dismiss()
        } catch {
            failure = RelayPairOffer.message(for: error as? RelayPairingError ?? .silent)
        }
    }

    static func message(for e: RelayPairingError) -> String {
        switch e {
        case .lapsed: return "This code is too old. Show a new one on your computer with talkative pair."
        case .refused: return "The answer didn't come from the computer that showed this code, so nothing was paired. Show a new code there."
        case .silent: return "Your computer didn't answer. The code may have been used already. Show a new one with talkative pair."
        case .unreachable: return "Can't reach the relay. Check that this phone is online, then show a new code on your computer."
        }
    }
}
