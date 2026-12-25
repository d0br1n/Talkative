import Foundation

public enum AgentHealth: String {
    case ready, restarting, down
}

/// The mark: five slanted bars, the same as in the app icon. They follow whoever is speaking, and
/// otherwise show what is going on.
public enum VoiceBars {
    public enum Mode: Equatable { case speaking, listening, working, waiting, muted, down }

    /// Each bar at its fullest, as in the icon.
    public static let shape: [Double] = [0.42, 0.78, 1, 0.62, 0.34]
    /// The bands of `BandMeter` that move each bar: the low ones, which carry a voice, in the middle.
    private static let bands: [Range<Int>] = [8..<11, 0..<2, 2..<5, 5..<8, 11..<14]
    /// Louder than this is a voice.
    public static let loud = 0.01
    private static let flat = 0.1

    /// `busy`: the agent works. `waiting`: it waits for the owner.
    public static func mode(connected: Bool, agent: AgentHealth, busy: Bool, waiting: Bool,
                            outputRMS: Double, micRMS: Double, micOn: Bool) -> Mode {
        if !connected || agent == .down { return .down }
        if outputRMS > loud { return .speaking }
        if micOn && micRMS > loud { return .listening }
        if waiting { return .waiting }
        if busy { return .working }
        return micOn ? .listening : .muted
    }

    /// The bars' heights, 0...1, `t` seconds after the mark appeared. `output` and `mic` are band levels.
    public static func heights(mode: Mode, t: Double, output: [Double], mic: [Double]) -> [Double] {
        switch mode {
        case .speaking: return follow(output).map { max(0.12, $0) }
        case .listening: return zip(follow(mic), wave(t, from: 0.16, to: 0.28, speed: 1.8)).map { max($0, $1) }
        case .working: return wave(t, from: 0.18, to: 0.62, speed: 3.3)
        case .waiting: return shape.map { $0 * 0.4 }
        case .muted, .down: return shape.map { _ in flat }
        }
    }

    /// Nothing in this mode moves by itself or with a voice.
    public static func isStill(_ mode: Mode) -> Bool { mode == .waiting || mode == .muted || mode == .down }

    private static func follow(_ levels: [Double]) -> [Double] {
        shape.indices.map { b in
            let level = bands[b].filter { $0 < levels.count }.map { levels[$0] }.max() ?? 0
            return shape[b] * min(1, max(0, level))
        }
    }

    private static func wave(_ t: Double, from low: Double, to top: Double, speed: Double) -> [Double] {
        shape.indices.map { b in low + (top - low) * pow(0.5 + 0.5 * sin(t * speed - Double(b) * 0.9), 2) }
    }

    /// A corner of a bar; y goes down.
    public struct Point: Equatable {
        public let x: Double, y: Double
        public init(x: Double, y: Double) { self.x = x; self.y = y }
    }

    /// Every bar's four corners, in a mark `height` tall and centred on 0,0. A bar is a fifth as wide as
    /// the mark is tall, the gaps are half a bar, and the slant is that of the letters in the logo.
    public static func outlines(_ heights: [Double], height: Double) -> [[Point]] {
        let w = height / 5, step = w * 1.5, slant = tan(10 * Double.pi / 180)
        let left = -(Double(heights.count - 1) * step + w) / 2
        return heights.indices.map { b in
            let x = left + Double(b) * step, y = heights[b] * height / 2
            return [Point(x: x + y * slant, y: -y), Point(x: x + w + y * slant, y: -y),
                    Point(x: x + w - y * slant, y: y), Point(x: x - y * slant, y: y)]
        }
    }

    /// The width of a mark `height` tall, slant included.
    public static func width(height: Double) -> Double {
        let corners = outlines(shape, height: height).flatMap { $0 }.map(\.x)
        return max(corners.max()!, -corners.min()!) * 2
    }
}

/// Whether a voice is speaking, without letting go in the short silences between words.
public struct VoiceHold {
    public static let hold: TimeInterval = 0.7
    private var lastLoud: Date?

    public init() {}

    public mutating func heard(rms: Double, now: Date) {
        if rms > VoiceBars.loud { lastLoud = now }
    }

    public func isOn(now: Date) -> Bool {
        guard let lastLoud else { return false }
        return now.timeIntervalSince(lastLoud) < VoiceHold.hold
    }
}
