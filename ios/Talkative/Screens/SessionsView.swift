import SwiftUI
import TalkativeCore

/// The sessions sheet: every session with its state, the focused one marked. Tapping one switches to it.
struct SessionsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let p = tokens.palette
        ZStack {
            Color(p.background).ignoresSafeArea()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    WordmarkHeader {
                        Button { dismiss() } label: {
                            Text(verbatim: "✕")
                                .font(.mono(20))
                                .foregroundStyle(Color(p.text))
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Close")
                    }
                    Text(verbatim: "## sessions")
                        .font(.mono(15, bold: true))
                        .foregroundStyle(Color(p.accent))
                        .phosphorGlow()

                    if model.state.sessions.isEmpty {
                        Text(verbatim: "No sessions.")
                            .font(.mono(13))
                            .foregroundStyle(Color(p.muted))
                    }
                    ForEach(model.state.sessions, id: \.id) { s in
                        SessionRow(session: s, focused: s.id == model.state.focus) {
                            model.focus(session: s.id)
                            dismiss()
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
            CRTOverlay()
        }
        .foregroundStyle(Color(p.text))
    }
}

/// One session: title, state in words, project and harness.
private struct SessionRow: View {
    let session: SessionInfo
    let focused: Bool
    let choose: () -> Void
    @Environment(\.tokens) private var tokens

    var body: some View {
        let p = tokens.palette
        Button(action: choose) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: session.title)
                        .font(.mono(15, bold: focused))
                        .foregroundStyle(Color(p.text))
                        .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    if focused {
                        Text(verbatim: "[current]")
                            .font(.mono(13, bold: true))
                            .foregroundStyle(Color(p.accent))
                            .lineLimit(1)
                    }
                }
                Text(verbatim: session.state.words)
                    .font(.mono(13, bold: session.state.needsOwner))
                    .foregroundStyle(stateColor)
                Text(verbatim: "\(session.project) · \(session.harness)")
                    .font(.mono(12))
                    .foregroundStyle(Color(p.muted))
                    .multilineTextAlignment(.leading)
            }
            .padding(12)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .overlay(Rectangle().stroke(focused ? Color(p.accent) : Color(p.border), lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: session.title))
        .accessibilityValue(Text(verbatim: "\(session.state.words), \(session.project), \(session.harness)"))
        .accessibilityHint("Switches to this session")
        .accessibilityAddTraits(focused ? [.isSelected] : [])
    }

    private var stateColor: Color {
        let p = tokens.palette
        if session.state.needsOwner { return Color(p.accent) }
        return session.state == .failed ? Color(p.danger) : Color(p.muted)
    }
}
