import Foundation

public struct RGB: Equatable, Sendable {
    public let r: UInt8
    public let g: UInt8
    public let b: UInt8

    public init(hex: UInt32) {
        r = UInt8((hex >> 16) & 0xFF)
        g = UInt8((hex >> 8) & 0xFF)
        b = UInt8(hex & 0xFF)
    }
}

/// The app's colours. Amber means live, on, or waiting for the owner; red means it stops or removes
/// something. Everything else is neutral.
public struct Palette: Equatable, Sendable {
    public let background: RGB
    /// Cards, and buttons with nothing to do.
    public let surface: RGB
    /// Buttons.
    public let control: RGB
    /// The chosen part of a control.
    public let raised: RGB
    public let line: RGB
    public let text: RGB
    public let muted: RGB
    /// Filled buttons and switches; `onAccent` is their text.
    public let accent: RGB
    public let onAccent: RGB
    /// Amber as text or as a tick, and the ground of an amber badge.
    public let accentText: RGB
    public let accentTint: RGB
    /// The voice bars.
    public let bars: RGB
    public let danger: RGB
    public let dangerTint: RGB
    public let good: RGB

    public static let dark = Palette(
        background: RGB(hex: 0x0C0A07), surface: RGB(hex: 0x1A1713), control: RGB(hex: 0x28231C),
        raised: RGB(hex: 0x3A332A), line: RGB(hex: 0x2C2720), text: RGB(hex: 0xF6F0E6), muted: RGB(hex: 0xA99F90),
        accent: RGB(hex: 0xFFAE33), onAccent: RGB(hex: 0x1A1003), accentText: RGB(hex: 0xFFAE33),
        accentTint: RGB(hex: 0x33240D), bars: RGB(hex: 0xFFAE33), danger: RGB(hex: 0xFF7A66),
        dangerTint: RGB(hex: 0x3A1A14), good: RGB(hex: 0x7FD18B))

    public static let light = Palette(
        background: RGB(hex: 0xF5F3EF), surface: RGB(hex: 0xFFFFFF), control: RGB(hex: 0xE9E5DD),
        raised: RGB(hex: 0xDAD4C8), line: RGB(hex: 0xE4DFD5), text: RGB(hex: 0x1B1409), muted: RGB(hex: 0x6A6050),
        accent: RGB(hex: 0xF59A14), onAccent: RGB(hex: 0x1A1003), accentText: RGB(hex: 0x9A4B00),
        accentTint: RGB(hex: 0xFCEBCF), bars: RGB(hex: 0xE07B00), danger: RGB(hex: 0xB3261E),
        dangerTint: RGB(hex: 0xFBE3DE), good: RGB(hex: 0x23743A))
}

private func luminance(_ c: RGB) -> Double {
    func lin(_ v: UInt8) -> Double {
        let s = Double(v) / 255
        return s <= 0.03928 ? s / 12.92 : pow((s + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
}

/// WCAG 2.x contrast ratio, between 1 and 21.
public func contrastRatio(_ a: RGB, _ b: RGB) -> Double {
    let la = luminance(a), lb = luminance(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
}
