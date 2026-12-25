import SwiftUI

/// The session the owner is talking to, under the status line. Tapping it opens the sessions.
struct SessionBar: View {
    /// `SessionLine.text`
    let line: String
    let open: () -> Void
    @Environment(\.tokens) private var tokens

    var body: some View {
        let p = tokens.palette
        Button(action: open) {
            HStack(spacing: 8) {
                // Cut in the middle, so a long title never hides the harness.
                Text(verbatim: line)
                    .font(.mono(15, bold: true))
                    .foregroundStyle(Color(p.accent))
                    .lineLimit(2)
                    .truncationMode(.middle)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Text(verbatim: "▾")
                    .font(.mono(15))
                    .foregroundStyle(Color(p.muted))
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: "Session: \(line)"))
        .accessibilityHint("Opens the list of sessions")
    }
}
