import SwiftUI

/// A code block or table from a reply: shown, never spoken. Scrolls sideways, never wraps.
struct CodePanel: View {
    enum Kind: Equatable { case code, table }

    let kind: Kind
    let text: String
    @Environment(\.tokens) private var tokens

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(verbatim: kind == .code ? "Code" : "Table")
                Spacer(minLength: 0)
                Text(verbatim: "Not read aloud")
            }
            .font(.caption)
            .foregroundStyle(tokens.muted)
            .padding(.horizontal, 14)
            .padding(.top, 10)
            .accessibilityElement(children: .combine)

            ScrollView(.horizontal) {
                Text(verbatim: CodePanel.trimmed(text))
                    .font(.code)
                    .foregroundStyle(tokens.text)
                    .lineLimit(nil)
                    .fixedSize(horizontal: true, vertical: true)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tokens.surface, in: .squircle(16))
    }

    /// Drops the newline the closing fence leaves behind, keeping the code's own indentation.
    static func trimmed(_ s: String) -> String {
        var out = Substring(s)
        while let last = out.last, last.isNewline { out = out.dropLast() }
        return String(out)
    }
}
