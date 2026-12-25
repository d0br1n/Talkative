import SwiftUI

/// Type instead of speaking. It closes once the voice has taken the message in, also when that takes
/// long; when it fails the text stays, to send again.
struct TypeBar: View {
    /// Goes up with every message the voice took in, typed or spoken; the last one's words.
    let heard: Int
    let lastHeard: String
    /// Goes up with everything that went wrong.
    let failures: Int
    let send: (String) -> Void
    let close: () -> Void
    @Environment(\.tokens) private var tokens
    @State private var text = ""
    @State private var sending = false
    /// The message sent last.
    @State private var sent: String?
    @FocusState private var focused: Bool

    /// How long to wait for the voice before the text can be sent again.
    private static let patience: UInt64 = 5_000_000_000

    var body: some View {
        let ready = !trimmed.isEmpty
        HStack(spacing: 8) {
            TextField("", text: $text, prompt: Text(verbatim: "Type a message").foregroundStyle(tokens.muted))
                .foregroundStyle(tokens.text)
                .focused($focused)
                .submitLabel(.send)
                .onSubmit(submit)
                .disabled(sending)
                .accessibilityLabel("Message")

            Button(action: submit) {
                ZStack {
                    if sending {
                        ProgressView().controlSize(.small).tint(tokens.onAccent)
                    } else {
                        Image(systemName: "arrow.up").font(.system(size: 18, weight: .bold))
                    }
                }
                .foregroundStyle(ready ? tokens.onAccent : tokens.muted)
                .frame(width: 44, height: 44)
                .background(ready ? tokens.accent : tokens.control, in: .squircle(14))
                .contentShape(.squircle(14))
            }
            .buttonStyle(PressStyle())
            .disabled(!ready || sending)
            .animation(.easeOut(duration: 0.18), value: ready)
            .accessibilityLabel(sending ? "Sending" : "Send")
        }
        .padding(.leading, 16)
        .padding([.trailing, .vertical], 6)
        .background(tokens.surface, in: .squircle(20))
        .onAppear { focused = true }
        .onChange(of: heard) { _, _ in
            if let sent, lastHeard == sent, trimmed == sent { close() }
        }
        .onChange(of: failures) { _, _ in retry() }
        .task(id: sending) {
            guard sending else { return }
            try? await Task.sleep(nanoseconds: TypeBar.patience)
            if !Task.isCancelled { retry() }
        }
    }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func submit() {
        guard !trimmed.isEmpty, !sending else { return }
        sending = true
        sent = trimmed
        send(trimmed)
    }

    private func retry() {
        guard sending else { return }
        sending = false
        focused = true
    }
}
