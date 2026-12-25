import XCTest
@testable import TalkativeCore

final class ThemeTests: XCTestCase {
    func testBlackOnWhiteIs21() {
        XCTAssertEqual(contrastRatio(RGB(hex: 0x000000), RGB(hex: 0xFFFFFF)), 21, accuracy: 0.01)
    }

    /// Every text colour on every ground the app puts it on: WCAG AA for small text.
    func testTextCanBeRead() {
        for (name, p) in [("dark", Palette.dark), ("light", Palette.light)] {
            let pairs: [(String, RGB, RGB)] = [
                ("text on background", p.text, p.background), ("text on surface", p.text, p.surface),
                ("text on control", p.text, p.control), ("text on raised", p.text, p.raised),
                ("muted on background", p.muted, p.background), ("muted on surface", p.muted, p.surface),
                ("muted on control", p.muted, p.control), ("text on accent", p.onAccent, p.accent),
                ("amber on background", p.accentText, p.background), ("amber on surface", p.accentText, p.surface),
                ("amber on its tint", p.accentText, p.accentTint), ("red on background", p.danger, p.background),
                ("red on surface", p.danger, p.surface), ("red on its tint", p.danger, p.dangerTint),
                ("green on background", p.good, p.background), ("green on surface", p.good, p.surface),
            ]
            for (pair, a, b) in pairs { XCTAssertGreaterThanOrEqual(contrastRatio(a, b), 4.5, "\(name): \(pair)") }
        }
    }

    func testDrawingsCanBeSeen() {
        XCTAssertGreaterThanOrEqual(contrastRatio(Palette.dark.bars, Palette.dark.background), 3)
        XCTAssertGreaterThanOrEqual(contrastRatio(Palette.light.bars, Palette.light.background), 2.5)
    }
}
