import SwiftUI

/// Every button gives way under the finger, taps back, and springs up again. With Reduce Motion it dims instead.
struct PressStyle: ButtonStyle {
    var shrink: CGFloat = 0.94
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        let down = configuration.isPressed
        configuration.label
            .scaleEffect(down && !reduceMotion ? shrink : 1)
            .opacity(down ? (reduceMotion ? 0.6 : 0.85) : 1)
            .animation(down ? .easeOut(duration: 0.07) : .spring(response: 0.32, dampingFraction: 0.5), value: down)
            .sensoryFeedback(.impact(weight: .light), trigger: down) { _, now in now }
    }
}

/// A row in a card: it lights up under the finger.
struct RowStyle: ButtonStyle {
    @Environment(\.tokens) private var tokens

    func makeBody(configuration: Configuration) -> some View {
        let down = configuration.isPressed
        configuration.label
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .background(down ? tokens.control : Color.clear)
            .animation(.easeOut(duration: down ? 0.05 : 0.25), value: down)
            .sensoryFeedback(.impact(weight: .light, intensity: 0.7), trigger: down) { _, now in now }
    }
}

/// Where an action is.
enum ActionPhase: Equatable {
    /// Something is missing first.
    case inactive
    case ready
    case busy
    case done
}

/// A wide button for one action: it says when it can be used, when it is on its way and when it is done.
struct ActionButton: View {
    let title: String
    /// Its title while busy and once done.
    var busyTitle: String?
    var doneTitle: String?
    /// The one the screen is for: amber.
    var isPrimary = true
    var systemImage: String?
    var phase: ActionPhase = .ready
    let action: () -> Void
    @Environment(\.tokens) private var tokens
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let filled = isPrimary && phase != .inactive
        let ink = filled ? tokens.onAccent : phase == .inactive ? tokens.muted : tokens.text
        Button(action: action) {
            HStack(spacing: 8) {
                switch phase {
                case .busy:
                    ProgressView().controlSize(.small).tint(ink)
                case .done:
                    Image(systemName: "checkmark").transition(.scale(scale: 0.4).combined(with: .opacity))
                case .inactive, .ready:
                    if let systemImage { Image(systemName: systemImage) }
                }
                Text(verbatim: label)
                    .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                    .minimumScaleFactor(0.7)
            }
            .font(.body.weight(.semibold))
            .foregroundStyle(ink)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(filled ? tokens.accent : isPrimary ? tokens.surface : tokens.control, in: .squircle(17))
            .contentShape(.squircle(17))
        }
        .buttonStyle(PressStyle(shrink: 0.96))
        .disabled(phase != .ready)
        .animation(.spring(response: 0.3, dampingFraction: 0.65), value: phase)
        .sensoryFeedback(.success, trigger: phase) { _, now in now == .done }
        .accessibilityLabel(Text(verbatim: label))
    }

    private var label: String {
        switch phase {
        case .busy: return busyTitle ?? title
        case .done: return doneTitle ?? title
        case .inactive, .ready: return title
        }
    }
}

/// A 44 pt square with an icon.
struct IconButton: View {
    let systemImage: String
    let label: String
    let action: () -> Void
    @Environment(\.tokens) private var tokens

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(tokens.text)
                .frame(width: 44, height: 44)
                .background(tokens.surface, in: .squircle(14))
                .contentShape(.squircle(14))
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(Text(verbatim: label))
    }
}
