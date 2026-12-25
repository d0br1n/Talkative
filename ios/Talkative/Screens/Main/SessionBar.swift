import SwiftUI
import TalkativeCore

/// The session the owner is talking to. Tapping it opens the sessions.
struct SessionBar: View {
    let header: SessionHeader
    let open: () -> Void
    @Environment(\.tokens) private var tokens

    var body: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: header.title)
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(tokens.text)
                    if let detail = header.detail {
                        Text(verbatim: detail)
                            .font(.footnote)
                            .foregroundStyle(tokens.muted)
                    }
                }
                .lineLimit(1)
                .truncationMode(.middle)
                Spacer(minLength: 0)
                if let badge = header.badge {
                    Text(verbatim: badge)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(tokens.accentText)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(tokens.accentTint, in: .squircle(9))
                        .fixedSize()
                        .transition(.scale(scale: 0.5).combined(with: .opacity))
                }
                Image(systemName: "chevron.up.chevron.down")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(tokens.muted)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(minHeight: 60)
            .background(tokens.surface, in: .squircle(18))
            .contentShape(.squircle(18))
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
        .buttonStyle(PressStyle(shrink: 0.975))
        .animation(.spring(response: 0.35, dampingFraction: 0.6), value: header.badge)
        .accessibilityLabel(Text(verbatim: (["Session: \(header.title)", header.detail, header.badge] as [String?])
            .compactMap { $0 }.joined(separator: ", ")))
        .accessibilityHint("Opens the list of sessions")
    }
}
