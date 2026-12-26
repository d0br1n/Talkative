import SwiftUI

// The rows of a card: what they are, and what is being saved of them.

struct SwitchRow: View {
    let title: String
    var detail: String?
    /// `detail` says what the owner still has to do.
    var needsOwner = false
    let on: Bool
    /// Shown as chosen, but not in force yet.
    var saving = false
    let set: (Bool) -> Void
    @Environment(\.tokens) private var tokens
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Toggle(isOn: Binding(get: { on }, set: set)) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title)
                        .foregroundStyle(tokens.text)
                    if let detail {
                        Text(verbatim: detail)
                            .font(.footnote)
                            .foregroundStyle(needsOwner ? tokens.accentText : tokens.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
                if saving { Spinner(label: "Saving") }
            }
            .opacity(isEnabled ? 1 : 0.5)
        }
        .tint(tokens.accent)
        .padding(.horizontal, 16)
        .padding(.vertical, detail == nil ? 0 : 10)
        .frame(minHeight: 52)
    }
}

/// One of several, all in sight: the chosen one has the tick.
struct ChoiceRow: View {
    let title: String
    var detail: String?
    let chosen: Bool
    let choose: () -> Void
    @Environment(\.tokens) private var tokens
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title)
                        .foregroundStyle(tokens.text)
                    if let detail {
                        Text(verbatim: detail)
                            .font(.footnote)
                            .foregroundStyle(tokens.muted)
                    }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                RowMark(kind: chosen ? .chosen : .none)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(minHeight: 52)
            .opacity(isEnabled ? 1 : 0.5)
        }
        .buttonStyle(RowStyle())
        .accessibilityLabel(Text(verbatim: title))
        .accessibilityValue(Text(verbatim: detail ?? ""))
        .accessibilityAddTraits(chosen ? [.isSelected] : [])
    }
}

/// Words that can be said, and what they do.
struct PhraseRow: View {
    let phrase: String
    let does: String
    /// The most lines of what it does; nil for all of them.
    var lines: Int?
    /// It leads to a screen of its own.
    var opens = false
    @Environment(\.tokens) private var tokens
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "“\(phrase)”")
                    .foregroundStyle(tokens.text)
                Text(verbatim: does)
                    .font(.footnote)
                    .foregroundStyle(tokens.muted)
                    // the largest text has only a few words on a line
                    .lineLimit(textSize.isAccessibilitySize ? lines.map { $0 * 2 } : lines)
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if opens { RowIcon("chevron.right") }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(minHeight: 60)
        .accessibilityElement(children: .combine)
    }
}

/// The words of a row that does something.
struct RowLabel: View {
    let title: String
    var ink: Color?
    /// It leads to a screen of its own.
    var opens = false
    var busy = false
    @Environment(\.tokens) private var tokens
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        HStack(spacing: 8) {
            Text(verbatim: title).foregroundStyle(ink ?? tokens.text)
            Spacer(minLength: 0)
            if busy { Spinner(label: "In progress") }
            if opens { RowIcon("chevron.right") }
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 52)
        .opacity(isEnabled || busy ? 1 : 0.5)
    }
}

/// Something to read.
struct ValueRow: View {
    let title: String
    let value: String
    var saving = false
    @Environment(\.tokens) private var tokens

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(verbatim: title)
            Spacer(minLength: 0)
            Text(verbatim: value)
                .foregroundStyle(tokens.muted)
                .multilineTextAlignment(.trailing)
                .textSelection(.enabled)
            if saving { Spinner(label: "Saving") }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 52)
        .accessibilityElement(children: .combine)
    }
}

/// One of several, chosen from a menu.
struct MenuRow: View {
    let title: String
    let options: [(id: String, name: String)]
    let selection: String
    var saving = false
    let choose: (String) -> Void
    @Environment(\.tokens) private var tokens
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let isLarge = textSize.isAccessibilitySize
        let name = options.first { $0.id == selection }?.name ?? selection
        Menu {
            Picker(title, selection: Binding(get: { selection }, set: { if $0 != selection { choose($0) } })) {
                ForEach(options, id: \.id) { Text(verbatim: $0.name).tag($0.id) }
            }
        } label: {
            HStack(spacing: 8) {
                // the largest text has no room for both on one line
                let words = isLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 8))
                words {
                    Text(verbatim: title)
                        .foregroundStyle(tokens.text)
                    if !isLarge { Spacer(minLength: 4) }
                    // names can differ only at their end
                    Text(verbatim: name)
                        .foregroundStyle(tokens.muted)
                        .lineLimit(isLarge ? 2 : 1)
                        .truncationMode(.middle)
                        .multilineTextAlignment(.leading)
                }
                if isLarge { Spacer(minLength: 0) }
                if saving { Spinner(label: "Saving") } else if options.count > 1 { RowIcon("chevron.up.chevron.down") }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, isLarge ? 10 : 0)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
            .opacity(isEnabled || options.count < 2 ? 1 : 0.5)
        }
        .disabled(options.count < 2)
        .accessibilityLabel(Text(verbatim: title))
        .accessibilityValue(Text(verbatim: saving ? "\(name), saving" : name))
    }
}

private struct RowIcon: View {
    let name: String
    @Environment(\.tokens) private var tokens

    init(_ name: String) { self.name = name }

    var body: some View {
        Image(systemName: name)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(tokens.muted)
            .accessibilityHidden(true)
    }
}

private struct Spinner: View {
    let label: String
    @Environment(\.tokens) private var tokens

    var body: some View {
        ProgressView().controlSize(.small).tint(tokens.muted).accessibilityLabel(Text(verbatim: label))
    }
}
