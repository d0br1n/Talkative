import SwiftUI
import TalkativeCore

/// What a pairing code offers. Any web page can open such a link, and whoever made it hears this phone's microphone
/// afterwards. So the owner sees which computer or relay it is, and decides.
struct PairOffer: View {
    private let rows: [(name: String, value: String)]
    /// What to make sure of first.
    private let check: String
    private let warning: String?
    private let note: String?
    /// The code is good for one try: the computer shows a new one for the next.
    private let once: Bool
    private let pair: () async throws -> Credentials
    private let explain: (Error) -> String

    @ObservedObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.dismiss) private var dismiss
    @State private var phase = ActionPhase.ready
    @State private var failure: String?
    /// There was a pairing already when this opened.
    @State private var replaces = false

    init(_ link: PairLink, model: AppModel) {
        self.model = model
        rows = [("Address", link.address), ("Code", link.code)]
        check = "Pair only if your own computer shows this address and code right now. The computer you pair with hears your microphone, also while the phone is locked."
        warning = link.isPrivate ? nil : "This address is not on Tailscale or on your own network. If you didn't set it up yourself, don't pair."
        note = nil
        once = false
        pair = { try await model.pair(address: link.address, code: link.code) }
        explain = { error in
            guard let e = error as? PairingError else { return PairView.message(for: .unreachable(String(describing: error))) }
            return e == .wrongCode ? "That code was used already, or it is an old one. Show a new one on your computer." : PairView.message(for: e)
        }
    }

    init(_ relay: RelayOffer, model: AppModel) {
        self.model = model
        rows = [("Relay", relay.address)]
        check = "Pair only if you have just scanned this code from your own computer's screen. The computer you pair with hears your microphone, also while the phone is locked."
        warning = nil
        note = "The relay carries your voice and messages encrypted. It can't hear or read them."
        once = true
        pair = { try await model.pair(offer: relay) }
        explain = { PairOffer.message(for: $0 as? RelayPairingError ?? .silent) }
    }

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Pair this iPhone", button: "Cancel") { dismiss() }
                .disabled(isPairing)
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    VStack(alignment: .leading, spacing: 8) {
                        Card {
                            ForEach(rows, id: \.name) { row in
                                if row.name != rows.first?.name { RowLine() }
                                ValueRow(title: row.name, value: row.value)
                            }
                        }
                        CardNote(check)
                        if let note { CardNote(note) }
                        if replaces { CardNote("This phone is paired already. The new pairing replaces the old one.") }
                    }
                    if let warning {
                        Label { Text(verbatim: warning) } icon: { Image(systemName: "exclamationmark.triangle.fill") }
                            .font(.subheadline)
                            .foregroundStyle(tokens.danger)
                            .padding(16)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(tokens.dangerTint, in: .squircle(20))
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        ActionButton(title: "Pair with this computer", busyTitle: "Pairing", doneTitle: "Paired", phase: phase, action: start)
                        if let failure { CardNote(failure, isProblem: true) }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 32)
            }
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize)
        }
        .foregroundStyle(tokens.text)
        .presentationBackground(tokens.background)
        .presentationCornerRadius(30)
        .presentationDetents([.fraction(0.66), .large])
        .interactiveDismissDisabled(isPairing)
        .onAppear { replaces = model.credentials != nil }
        .sensoryFeedback(.error, trigger: failure) { _, now in now != nil }
    }

    private var isPairing: Bool { phase == .busy || phase == .done }

    private func start() {
        guard phase == .ready else { return }
        phase = .busy
        failure = nil
        Task {
            do {
                let paired = try await pair()
                phase = .done
                // long enough to see that it worked
                try? await Task.sleep(nanoseconds: 700_000_000)
                model.enter(paired)
                dismiss()
            } catch {
                failure = explain(error)
                phase = once ? .inactive : .ready
            }
        }
    }

    private static func message(for e: RelayPairingError) -> String {
        switch e {
        case .lapsed: return "This code is too old. Show a new one on your computer with talkative pair."
        case .refused: return "The answer didn't come from the computer that showed this code, so nothing was paired. Show a new code there."
        case .silent: return "Your computer didn't answer. The code may have been used already. Show a new one with talkative pair."
        case .unreachable: return "Can't reach the relay. Check that this phone is online, then show a new code on your computer."
        }
    }
}
