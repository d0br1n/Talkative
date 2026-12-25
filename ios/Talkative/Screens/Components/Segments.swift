import SwiftUI

/// A few options side by side; the chosen one lies on a piece that slides over. Above it stand the
/// setting's name and whether a change is being saved, or has been.
struct Segments<Value: Hashable & RawRepresentable & CaseIterable>: View where Value.RawValue == String {
    let title: String
    /// Nil when what is in force is none of the options; `other` then names it.
    let selection: Value?
    var other: String?
    let saving: Bool
    let choose: (Value) -> Void

    @Environment(\.tokens) private var tokens
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var space
    /// What is being saved.
    @State private var wanted: Value?
    @State private var saved = false

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text(verbatim: title)
                    .foregroundStyle(tokens.text)
                Spacer()
                Text(verbatim: note)
                    .font(.footnote)
                    .foregroundStyle(saved && !saving ? tokens.good : tokens.muted)
                    .contentTransition(.opacity)
                    .animation(.easeOut(duration: 0.2), value: note)
            }
            HStack(spacing: 0) {
                ForEach(Array(Value.allCases), id: \.self) { segment($0) }
            }
            .padding(.horizontal, 3)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .background(tokens.background, in: .squircle(13))
            .animation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.72), value: selection)
            .opacity(isEnabled ? 1 : 0.5)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .onChange(of: saving, initial: true) { _, now in
            if now {
                wanted = selection
                saved = false
            } else if wanted != nil {
                // it went through only if what was wanted is what is in force now
                saved = selection == wanted
                wanted = nil
            }
        }
        .onChange(of: selection) { _, now in
            if saving { wanted = now }
        }
        .task(id: saved) {
            guard saved else { return }
            try? await Task.sleep(nanoseconds: 1_300_000_000)
            if !Task.isCancelled { saved = false }
        }
    }

    private var note: String {
        if saving { return "Saving" }
        if saved { return "Saved" }
        return selection == nil ? other ?? "" : ""
    }

    private func segment(_ option: Value) -> some View {
        let chosen = option == selection
        let name = option.rawValue.capitalized
        return Button { choose(option) } label: {
            Text(verbatim: name)
                .font(.subheadline.weight(chosen ? .semibold : .medium))
                .foregroundStyle(chosen ? tokens.text : tokens.muted)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background {
                    if chosen {
                        RoundedRectangle.squircle(10)
                            .fill(tokens.raised)
                            .matchedGeometryEffect(id: "chosen", in: space)
                            .padding(.vertical, 3)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(Text(verbatim: "\(title): \(name)"))
        .accessibilityAddTraits(chosen ? [.isSelected] : [])
    }
}
