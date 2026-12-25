import SwiftUI
import TalkativeCore

extension Color {
    init(_ rgb: RGB) {
        self.init(.sRGB, red: Double(rgb.r) / 255, green: Double(rgb.g) / 255, blue: Double(rgb.b) / 255, opacity: 1)
    }
}

/// `Palette` as SwiftUI colours, for the current appearance.
struct Tokens {
    let background, surface, control, raised, line, text, muted: Color
    let accent, onAccent, accentText, accentTint, bars, danger, dangerTint, good: Color

    init(scheme: ColorScheme) {
        let p = scheme == .dark ? Palette.dark : Palette.light
        background = Color(p.background); surface = Color(p.surface); control = Color(p.control)
        raised = Color(p.raised); line = Color(p.line); text = Color(p.text); muted = Color(p.muted)
        accent = Color(p.accent); onAccent = Color(p.onAccent); accentText = Color(p.accentText)
        accentTint = Color(p.accentTint); bars = Color(p.bars); danger = Color(p.danger)
        dangerTint = Color(p.dangerTint); good = Color(p.good)
    }
}

extension EnvironmentValues {
    /// Read with `@Environment(\.tokens)`; follows `colorScheme`.
    var tokens: Tokens { Tokens(scheme: colorScheme) }
}

extension Font {
    /// JetBrains Mono, for code only. Scales with Dynamic Type.
    static let code = Font.custom("JetBrainsMono-Regular", size: 13, relativeTo: .footnote)
}

extension Shape where Self == RoundedRectangle {
    /// The app's corner: Apple's continuous curve.
    static func squircle(_ radius: CGFloat) -> RoundedRectangle {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
    }
}

/// The name, drawn in the text colour. `height` is that of the letters.
struct Wordmark: View {
    let height: CGFloat
    @Environment(\.tokens) private var tokens

    var body: some View {
        Image("Wordmark")
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(height: height)
            .foregroundStyle(tokens.text)
            .accessibilityLabel("Talkative")
            .accessibilityAddTraits(.isHeader)
    }
}
