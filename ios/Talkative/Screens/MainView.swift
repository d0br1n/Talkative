import SwiftUI
import TalkativeCore

/// The main screen: the name and settings, the session, the voice bars with what is going on, the
/// transcript, pending approvals, and stop, type and mute.
struct MainView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var typing = Demo.isTyping
    /// The main screen's height (less the keyboard), for bounding the approvals.
    @State private var height: CGFloat = 0
    let openSettings: () -> Void
    let openSessions: () -> Void

    /// The title of the session on screen, unless another has the same: then a card must say which it is from.
    private var onScreen: String? {
        guard let title = model.state.focusedSession?.title else { return nil }
        return model.state.sessions.filter { $0.title == title }.count == 1 ? title : nil
    }

    /// Nothing has been said yet, by either side.
    private var isFresh: Bool {
        model.state.entries.allSatisfy { if case .session = $0 { return true } else { return false } }
    }

    private var rise: AnyTransition { reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity) }
    private var spring: Animation { reduceMotion ? .easeOut(duration: 0.2) : .spring(response: 0.38, dampingFraction: 0.82) }

    var body: some View {
        let cards = model.cards
        // the keyboard of a small phone leaves room for little more than an approval and the controls
        let cramped = typing && !cards.isEmpty && height < 480
        VStack(spacing: 12) {
            if !cramped { top }
            // Hidden while typing, and smaller next to an approval on a small phone, so the controls stay.
            if !typing { mark(height: cards.isEmpty || height > 700 ? 140 : 96) }
            // The approvals get what they need of this, before the transcript, and never more than there is: so a
            // card shows what it asks for, and the controls stay on screen. (A layout priority is lost while they slide in.)
            GeometryReader { room in
                VStack(spacing: 12) {
                    transcript
                    if !cards.isEmpty { approvals(cards, maxHeight: min(height * 0.45, room.size.height)) }
                }
            }
            if typing { typeBar }
            ControlBar(typing: $typing)
        }
        .animation(spring, value: typing)
        .animation(spring, value: cards.map(\.id))
        .animation(.easeOut(duration: 0.25), value: model.state.sessions.isEmpty)
        .background(
            GeometryReader { g in
                Color.clear
                    .onAppear { height = g.size.height }
                    .onChange(of: g.size.height) { _, h in height = h }
            })
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 8)
        .sensoryFeedback(.warning, trigger: model.state.newApprovals) { before, now in now > before }
        .sensoryFeedback(.error, trigger: model.state.unsent) { before, now in now > before }
    }

    // MARK: - Pieces

    @ViewBuilder private var top: some View {
        HStack {
            Wordmark(height: 24)
            Spacer()
            IconButton(systemImage: "slider.horizontal.3", label: "Settings", action: openSettings)
        }
        if let header = SessionHeader(model.state) {
            SessionBar(header: header, open: openSessions)
                .transition(.opacity)
        }
    }

    private func mark(height: CGFloat) -> some View {
        VStack(spacing: 8) {
            VoiceBarsView(height: height)
            StatusView(status: StatusLine(model.state, speaking: model.speaking))
        }
        .padding(.top, 4)
        .transition(.opacity)
    }

    private var transcript: some View {
        TranscriptView(entries: model.state.entries)
            .equatable()
            .frame(maxHeight: .infinity)
            .overlay {
                if isFresh, model.state.connection == .connected, model.state.agent == .ready {
                    Text(verbatim: model.state.mic ? "Start talking." : "Unmute to start talking.")
                        .foregroundStyle(tokens.muted)
                }
            }
    }

    private func approvals(_ cards: [Approval], maxHeight: CGFloat) -> some View {
        ApprovalStack(cards: cards, answered: Set(model.answered.map(\.card.id)), here: onScreen, maxHeight: maxHeight) { id, allow in
            model.decide(id: id, allow: allow)
        }
        .transition(rise)
    }

    private var typeBar: some View {
        TypeBar(heard: model.state.heard, lastHeard: model.state.lastHeard, failures: model.state.failures,
                send: { model.say($0) }, close: { typing = false })
            .transition(rise)
    }
}

/// `StatusLine`: the words, and under them what else is worth knowing.
private struct StatusView: View {
    let status: StatusLine
    @Environment(\.tokens) private var tokens

    var body: some View {
        VStack(spacing: 2) {
            Text(verbatim: status.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(ink)
                .contentTransition(.opacity)
            // keeps its place, so nothing below moves when it comes and goes
            Text(verbatim: status.detail ?? " ")
                .font(.footnote)
                .foregroundStyle(tokens.muted)
                .contentTransition(.opacity)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .animation(.easeOut(duration: 0.2), value: status)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: [status.title, status.detail].compactMap { $0 }.joined(separator: ", ")))
        .accessibilityAddTraits(.updatesFrequently)
    }

    private var ink: Color {
        switch status.tone {
        case .normal: return tokens.text
        case .needsOwner: return tokens.accentText
        case .problem: return tokens.danger
        }
    }
}

/// The pending approvals, the newest at the bottom: as tall as they are, up to `maxHeight`, then
/// they scroll, so the controls stay on screen.
private struct ApprovalStack: View {
    let cards: [Approval]
    /// Ids of those whose answer has arrived.
    let answered: Set<String>
    /// The title of the session on screen.
    let here: String?
    let maxHeight: CGFloat
    let decide: (String, Bool) -> Void
    @State private var contentHeight: CGFloat = 0

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical) {
                VStack(spacing: 10) {
                    ForEach(cards, id: \.id) { card in
                        ApprovalCard(approval: card, done: answered.contains(card.id),
                                     session: card.session == here ? nil : card.session) { decide(card.id, $0) }
                            .equatable()
                            .id(card.id)
                    }
                }
                .background(
                    GeometryReader { g in
                        Color.clear
                            .onAppear { contentHeight = g.size.height }
                            .onChange(of: g.size.height) { _, h in contentHeight = h }
                    })
            }
            .frame(height: min(contentHeight, max(maxHeight, 0)))
            .scrollBounceBehavior(.basedOnSize)
            .defaultScrollAnchor(.bottom)
            .clipShape(.squircle(22))
            .onChange(of: cards.last?.id) { _, id in
                if let id { proxy.scrollTo(id, anchor: .bottom) }
            }
        }
    }
}
