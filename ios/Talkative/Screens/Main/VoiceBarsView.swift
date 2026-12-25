import SwiftUI
import TalkativeCore

/// The voice bars. They move only while the scene is active, Reduce Motion is off and the mark is on
/// screen; otherwise they stand still, so the ~30 Hz level updates that keep arriving in the
/// background never redraw them.
struct VoiceBarsView: View {
    let height: CGFloat
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var onScreen = false

    var body: some View {
        let mode = model.barsMode(output: model.speaking ? 1 : 0, mic: 0)
        let dim = mode == .muted || mode == .down
        // A ZStack, not a Group: a Group would hand onAppear/onDisappear to each branch, so every
        // switch would flip `onScreen`. The ZStack appears and disappears only with the mark.
        ZStack {
            if scenePhase == .active && !reduceMotion && onScreen {
                LiveBars(model: model, height: height, paused: dim)
            } else {
                BarsFrame(heights: dim ? VoiceBars.heights(mode: mode, t: 0, output: [], mic: []) : VoiceBars.shape.map { $0 * 0.6 },
                          height: height)
            }
        }
        .foregroundStyle(tokens.bars)
        .opacity(dim ? 0.4 : 1)
        .animation(.easeOut(duration: 0.3), value: dim)
        .frame(maxWidth: .infinity)
        .onAppear { onScreen = true }
        .onDisappear { onScreen = false }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Voice activity")
        .accessibilityAddTraits(.isImage)
    }
}

/// Holds the model without observing it, so between two renders of its parent only the timeline
/// redraws it, reading the latest levels (which are not published) and state on each tick.
private struct LiveBars: View {
    let model: AppModel
    let height: CGFloat
    /// Muted or not connected: nothing moves, so nothing ticks.
    let paused: Bool
    @State private var start = Date()

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 24, paused: paused)) { context in
            let mode = model.barsMode(output: model.outputRMS, mic: model.micRMS)
            let heights = VoiceBars.heights(mode: mode, t: context.date.timeIntervalSince(start),
                                            output: model.outputBars, mic: model.micBars)
            BarsFrame(heights: heights, height: height)
                .animation(paused ? .spring(response: 0.35, dampingFraction: 0.8) : .linear(duration: 0.07), value: heights)
        }
    }
}

/// The bars at the given heights, in the foreground colour.
struct BarsFrame: View {
    let heights: [Double]
    let height: CGFloat

    var body: some View {
        BarsShape(levels: Levels(heights))
            .frame(width: VoiceBars.width(height: height), height: height)
    }
}

private struct BarsShape: Shape {
    var levels: Levels

    var animatableData: Levels {
        get { levels }
        set { levels = newValue }
    }

    func path(in rect: CGRect) -> Path {
        var path = Path()
        for bar in VoiceBars.outlines(levels.values, height: rect.height) {
            path.addLines(bar.map { CGPoint(x: rect.midX + $0.x, y: rect.midY + $0.y) })
            path.closeSubpath()
        }
        return path
    }
}

/// The bars' heights as something SwiftUI can move between.
private struct Levels: VectorArithmetic {
    var values: [Double]

    init(_ values: [Double]) { self.values = values }

    static var zero: Levels { Levels([]) }

    static func + (a: Levels, b: Levels) -> Levels { combine(a, b, +) }
    static func - (a: Levels, b: Levels) -> Levels { combine(a, b, -) }

    mutating func scale(by k: Double) { values = values.map { $0 * k } }
    var magnitudeSquared: Double { values.reduce(0) { $0 + $1 * $1 } }

    /// `zero` has no values of its own: what is missing counts as 0.
    private static func combine(_ a: Levels, _ b: Levels, _ op: (Double, Double) -> Double) -> Levels {
        Levels((0..<max(a.values.count, b.values.count)).map { i in
            op(i < a.values.count ? a.values[i] : 0, i < b.values.count ? b.values[i] : 0)
        })
    }
}
