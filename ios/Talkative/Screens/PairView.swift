import SwiftUI
import TalkativeCore

/// Pair this phone with the voice server.
struct PairView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @State private var address = ""
    @State private var code = ""
    @State private var phase = ActionPhase.ready
    @State private var failure: String?
    @FocusState private var field: Field?

    private enum Field { case address, code }

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                VStack(spacing: 22) {
                    PairMark()
                    Wordmark(height: 38)
                }
                .padding(.top, 44)
                .padding(.bottom, 8)

                if model.state.connection == .expired {
                    Text(verbatim: "Your pairing doesn't work any more. Pair again to go on.")
                        .font(.subheadline)
                        .foregroundStyle(tokens.danger)
                        .multilineTextAlignment(.center)
                }
                if model.stillPairedThere {
                    Text(verbatim: "Your computer couldn't be told, so it still waits for this phone. Run talkative unpair there.")
                        .font(.subheadline)
                        .foregroundStyle(tokens.danger)
                        .multilineTextAlignment(.center)
                }

                VStack(alignment: .leading, spacing: 8) {
                    // one amber button at a time: this one, until there is something typed in to connect with
                    ActionButton(title: "Scan the code", isPrimary: !filled, systemImage: "qrcode.viewfinder",
                                 phase: phase == .ready ? .ready : .inactive) {
                        field = nil
                        model.scanning = true
                    }
                    CardNote("Run talkative pair on your computer to show it.")
                }

                VStack(alignment: .leading, spacing: 8) {
                    Card {
                        row("Address", text: $address, placeholder: "100.101.102.103", focus: .address)
                            .keyboardType(.URL)
                            .submitLabel(.next)
                            .onSubmit { field = .code }
                        RowLine()
                        row("Code", text: $code, placeholder: "amber wire lantern", focus: .code)
                            .submitLabel(.go)
                            .onSubmit(connect)
                    }
                    CardNote(failure ?? "Or type in what is written under the code.", isProblem: failure != nil)
                }

                ActionButton(title: "Connect", busyTitle: "Connecting", doneTitle: "Paired",
                             phase: filled || phase != .ready ? phase : .inactive, action: connect)

                Text(verbatim: "Your voice goes only to your own computer: over Tailscale, or through a relay that gets nothing but encrypted sound.")
                    .font(.footnote)
                    .foregroundStyle(tokens.muted)
                    .multilineTextAlignment(.center)
                    .padding(.top, 8)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .foregroundStyle(tokens.text)
        .onAppear { if address.isEmpty { address = model.lastAddress } }
        .sensoryFeedback(.error, trigger: failure) { _, now in now != nil }
    }

    private var filled: Bool {
        !address.trimmingCharacters(in: .whitespaces).isEmpty && !code.trimmingCharacters(in: .whitespaces).isEmpty
    }

    private func row(_ label: String, text: Binding<String>, placeholder: String, focus: Field) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: label)
                .frame(minWidth: 76, alignment: .leading)
                .accessibilityHidden(true)
            TextField("", text: text, prompt: Text(verbatim: placeholder).foregroundStyle(tokens.muted))
                .focused($field, equals: focus)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .accessibilityLabel(label)
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 54)
        .contentShape(Rectangle())
        .onTapGesture { field = focus }
    }

    private func connect() {
        guard filled, phase == .ready else { return }
        field = nil
        phase = .busy
        failure = nil
        Task {
            do {
                let paired = try await model.pair(address: address, code: code)
                phase = .done
                // long enough to see that it worked
                try? await Task.sleep(nanoseconds: 700_000_000)
                model.enter(paired)
            } catch let e as PairingError {
                failure = PairView.message(for: e)
                phase = .ready
            } catch {
                failure = PairView.message(for: .unreachable(String(describing: error)))
                phase = .ready
            }
        }
    }

    static func message(for e: PairingError) -> String {
        switch e {
        case .wrongCode: return "That code didn't match. Check the one your computer shows."
        case .locked: return "Too many tries. Wait a minute, then try again."
        case .invalidAddress: return "That address doesn't look right. Use the Tailscale IP, like 100.101.102.103."
        case .unreachable: return "Can't reach the voice server at that address."
        case .badResponse: return "The voice server answered oddly. Is it Talkative's?"
        }
    }
}

/// The mark at rest, as in the icon.
private struct PairMark: View {
    @Environment(\.tokens) private var tokens

    var body: some View {
        BarsFrame(heights: VoiceBars.shape, height: 140)
            .foregroundStyle(tokens.bars)
            .accessibilityHidden(true)
    }
}
