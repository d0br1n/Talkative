import SwiftUI

/// Rows on one surface.
struct Card<Content: View>: View {
    private let content: Content
    @Environment(\.tokens) private var tokens

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        VStack(spacing: 0) { content }
            .background(tokens.surface)
            .clipShape(.squircle(20))
    }
}

/// A card under its heading, with a line of help below.
struct SettingsSection<Content: View>: View {
    private let title: String
    private let help: String?
    private let content: Content
    @Environment(\.tokens) private var tokens

    init(_ title: String, help: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.help = help
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(tokens.muted)
                .padding(.horizontal, 16)
                .accessibilityAddTraits(.isHeader)
            Card { content }
            if let help {
                Text(verbatim: help)
                    .font(.footnote)
                    .foregroundStyle(tokens.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 16)
            }
        }
    }
}

/// Between two rows of a card.
struct RowLine: View {
    @Environment(\.tokens) private var tokens

    var body: some View {
        tokens.line.frame(height: 1).padding(.leading, 16)
    }
}

/// The title and Done of a sheet.
struct SheetHeader: View {
    let title: String
    let done: () -> Void
    @Environment(\.tokens) private var tokens

    var body: some View {
        HStack {
            Text(verbatim: title)
                .font(.title2.bold())
                .foregroundStyle(tokens.text)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            Button(action: done) {
                Text(verbatim: "Done")
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(tokens.text)
                    .padding(.horizontal, 18)
                    .frame(minHeight: 44)
                    .background(tokens.control, in: .squircle(14))
                    .contentShape(.squircle(14))
            }
            .buttonStyle(PressStyle())
        }
        .padding(.leading, 20)
        .padding(.trailing, 16)
        .padding(.top, 20)
        .padding(.bottom, 8)
    }
}

/// The end of a row: nothing, a tick for what is chosen, or a spinner for what is on its way.
struct RowMark: View {
    enum Kind { case none, chosen, coming }

    let kind: Kind
    @Environment(\.tokens) private var tokens

    var body: some View {
        ZStack {
            switch kind {
            case .none:
                EmptyView()
            case .chosen:
                Image(systemName: "checkmark")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(tokens.accentText)
                    .transition(.scale(scale: 0.4).combined(with: .opacity))
            case .coming:
                ProgressView().controlSize(.small).tint(tokens.accentText)
            }
        }
        .frame(width: 24, height: 24)
        .animation(.spring(response: 0.32, dampingFraction: 0.55), value: kind)
        .accessibilityHidden(true)
    }
}
