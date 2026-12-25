import SwiftUI
import TalkativeCore

/// Stop, type and mute. Mute is the wide one, and away from stop: a slip there would end the agent's work.
struct ControlBar: View {
    @EnvironmentObject private var model: AppModel
    @Binding var typing: Bool

    var body: some View {
        HStack(spacing: 10) {
            StopButton(phase: model.stop.phase(busy: model.canStop)) { model.stopAgent() }
            TypeButton(open: $typing)
            MuteButton(on: model.state.mic, link: model.state.connection) { model.send(.mic(on: $0)) }
        }
        .frame(height: 64)
    }
}

/// An icon over a word.
private struct ControlLabel<Icon: View>: View {
    let title: String
    let ink: Color
    let ground: Color
    @ViewBuilder let icon: Icon

    var body: some View {
        VStack(spacing: 4) {
            icon.frame(width: 26, height: 24)
            Text(verbatim: title)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .foregroundStyle(ink)
        .frame(width: 76)
        .frame(maxHeight: .infinity)
        .background(ground, in: .squircle(20))
        .contentShape(.squircle(20))
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
}

/// Coloured only while there is something to stop, but it always works: see `StopControl`.
private struct StopButton: View {
    let phase: StopControl.Phase
    let stop: () -> Void
    @Environment(\.tokens) private var tokens

    var body: some View {
        let live = phase == .ready || phase == .stopping
        Button(action: stop) {
            ControlLabel(title: title, ink: live ? tokens.danger : tokens.muted, ground: live ? tokens.dangerTint : tokens.surface) {
                ZStack {
                    if phase == .stopping { Spinner() }
                    if phase == .stopped {
                        Image(systemName: "checkmark")
                            .font(.system(size: 19, weight: .bold))
                            .transition(.scale(scale: 0.4).combined(with: .opacity))
                    } else {
                        let side: CGFloat = phase == .stopping ? 9 : 16
                        RoundedRectangle.squircle(phase == .stopping ? 2.5 : 4.5)
                            .fill(.foreground.opacity(live ? 1 : 0))
                            .strokeBorder(.foreground, lineWidth: 2)
                            .frame(width: side, height: side)
                    }
                }
            }
        }
        .buttonStyle(PressStyle())
        .animation(.spring(response: 0.3, dampingFraction: 0.7), value: phase)
        .sensoryFeedback(.success, trigger: phase) { before, now in before == .stopping && now == .stopped }
        .accessibilityLabel(Text(verbatim: title))
        .accessibilityHint(phase == .quiet ? "Nothing is running" : "Stops the agent")
    }

    private var title: String {
        switch phase {
        case .quiet, .ready: return "Stop"
        case .stopping: return "Stopping"
        case .stopped: return "Stopped"
        }
    }
}

/// Three quarters of a ring, turning. Still with Reduce Motion.
private struct Spinner: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var turning = false

    var body: some View {
        Circle()
            .trim(from: 0, to: 0.75)
            .stroke(style: StrokeStyle(lineWidth: 2.2, lineCap: .round))
            .frame(width: 22, height: 22)
            .rotationEffect(.degrees(turning ? 360 : 0))
            .animation(turning ? .linear(duration: 0.8).repeatForever(autoreverses: false) : nil, value: turning)
            .onAppear { turning = !reduceMotion }
    }
}

private struct TypeButton: View {
    @Binding var open: Bool
    @Environment(\.tokens) private var tokens

    var body: some View {
        Button { open.toggle() } label: {
            ControlLabel(title: open ? "Close" : "Type", ink: tokens.text, ground: open ? tokens.raised : tokens.control) {
                Image(systemName: open ? "keyboard.chevron.compact.down" : "keyboard")
                    .font(.system(size: 20, weight: .medium))
                    .contentTransition(.symbolEffect(.replace))
            }
        }
        .buttonStyle(PressStyle())
        .animation(.easeOut(duration: 0.2), value: open)
        .accessibilityLabel(open ? "Close the keyboard" : "Type a message")
    }
}

/// Turns the microphone off and on. Amber while it is off, so a muted phone is plain to see.
private struct MuteButton: View {
    /// The microphone is on.
    let on: Bool
    let link: Connection
    let set: (Bool) -> Void
    @Environment(\.tokens) private var tokens

    var body: some View {
        // the choice counts from the moment it is made, so it can be made before the room is there
        let joining = link == .connecting || link == .reconnecting
        let away = !joining && link != .connected
        Button { set(!on) } label: {
            HStack(spacing: 10) {
                ZStack {
                    if joining && on {
                        ProgressView().controlSize(.small).tint(tokens.text)
                    } else {
                        Image(systemName: on ? "mic.fill" : "mic.slash.fill")
                            .font(.system(size: 21, weight: .medium))
                            .contentTransition(.symbolEffect(.replace))
                    }
                }
                .frame(width: 28, height: 28)
                Text(verbatim: on ? "Mute" : "Unmute")
                    .font(.body.weight(.semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            .foregroundStyle(on ? (away ? tokens.muted : tokens.text) : tokens.onAccent)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(on ? (away ? tokens.surface : tokens.control) : tokens.accent, in: .squircle(20))
            .contentShape(.squircle(20))
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        }
        .buttonStyle(PressStyle(shrink: 0.96))
        .animation(.easeOut(duration: 0.2), value: on)
        .accessibilityLabel(on ? "Mute the microphone" : "Unmute the microphone")
    }
}
