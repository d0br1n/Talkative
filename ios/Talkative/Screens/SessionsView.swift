import SwiftUI
import TalkativeCore

/// Every session with its state, the focused one ticked. Tapping one switches to it, and the sheet
/// closes once the voice has. A new one is started from here too.
struct SessionsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.dismiss) private var dismiss
    /// The session being switched to.
    @State private var coming: String?
    /// The owner is choosing where a new one starts.
    @State private var choosing = false

    /// How long to wait for the switch before the list can be used again.
    private static let patience: UInt64 = 5_000_000_000

    var body: some View {
        let sessions = model.state.sessions
        VStack(spacing: 0) {
            SheetHeader(title: "Sessions") { dismiss() }
            ScrollView {
                VStack(spacing: 14) {
                    if sessions.isEmpty {
                        Text(verbatim: "No sessions yet.")
                            .foregroundStyle(tokens.muted)
                            .padding(.vertical, 24)
                    } else {
                        Card {
                            ForEach(sessions, id: \.id) { s in
                                if s.id != sessions.first?.id { RowLine() }
                                SessionRow(session: s, mark: mark(s)) { choose(s) }
                            }
                        }
                    }
                    ActionButton(title: "New session", isPrimary: false, systemImage: "plus") {
                        if NewSession(model.state) != nil { return choosing = true }
                        // it says what is missing
                        model.send(.command(.newConversation))
                        dismiss()
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 32)
            }
            .scrollIndicators(.hidden)
        }
        .foregroundStyle(tokens.text)
        .presentationBackground(tokens.background)
        .presentationCornerRadius(30)
        .presentationDetents([.fraction(0.66), .large])
        .sheet(isPresented: $choosing) {
            NewSessionView { dismiss() }
                .environmentObject(model)
        }
        .task {
            guard Demo.current?.opensNewSession == true else { return }
            // once this sheet has come up
            try? await Task.sleep(for: .seconds(1))
            choosing = true
        }
        .onChange(of: model.state.focus) { _, now in
            guard let coming, now == coming else { return }
            self.coming = nil
            // long enough to see the tick move
            Task {
                try? await Task.sleep(nanoseconds: 420_000_000)
                // not from under the choice of a new one
                if !choosing { dismiss() }
            }
        }
        .onChange(of: model.state.failures) { _, _ in coming = nil }
        .task(id: coming) {
            guard coming != nil else { return }
            try? await Task.sleep(nanoseconds: SessionsView.patience)
            if !Task.isCancelled { coming = nil }
        }
        .sensoryFeedback(.success, trigger: model.state.focus)
    }

    private func mark(_ s: SessionInfo) -> RowMark.Kind {
        if s.id == coming { return .coming }
        return s.id == model.state.focus ? .chosen : .none
    }

    private func choose(_ s: SessionInfo) {
        // while a switch is on its way, this one takes it back
        if s.id == model.state.focus, coming == nil { return dismiss() }
        coming = s.id
        model.focus(session: s.id)
    }
}

/// One session: title, project and harness, and its state in words.
private struct SessionRow: View {
    let session: SessionInfo
    let mark: RowMark.Kind
    let choose: () -> Void
    @Environment(\.tokens) private var tokens
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: session.title)
                        .fontWeight(mark == .chosen ? .semibold : .regular)
                        .foregroundStyle(tokens.text)
                        .lineLimit(2)
                    Text(verbatim: session.whereabouts)
                        .font(.footnote)
                        .foregroundStyle(tokens.muted)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if textSize.isAccessibilitySize { words }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if !textSize.isAccessibilitySize { words.fixedSize() }
                RowMark(kind: mark)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(minHeight: 66)
        }
        .buttonStyle(RowStyle())
        .accessibilityLabel(Text(verbatim: session.title))
        .accessibilityValue(Text(verbatim: "\(session.state.words), \(session.whereabouts)"))
        .accessibilityHint("Switches to this session")
        .accessibilityAddTraits(mark == .chosen ? [.isSelected] : [])
    }

    @ViewBuilder private var words: some View {
        if session.state != .idle {
            Text(verbatim: session.state.words)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(ink)
        }
    }

    private var ink: Color {
        if session.state.needsOwner { return tokens.accentText }
        return session.state == .failed ? tokens.danger : tokens.muted
    }
}
