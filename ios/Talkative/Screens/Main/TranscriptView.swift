import SwiftUI
import TalkativeCore

/// The conversation, newest at the bottom. It follows new text while the owner is at the bottom;
/// once they scroll up it stays where they are until they scroll back down.
///
/// Equatable on `entries`, so the ~30 Hz level updates that re-render the main screen skip it.
struct TranscriptView: View, Equatable {
    let entries: [Entry]
    /// Whether the view follows new content; cleared when the owner scrolls up.
    @State private var pinned = true
    @State private var lastContentHeight: CGFloat = 0
    @State private var viewportHeight: CGFloat = 0

    private static let bottomID = "transcript-bottom"
    private static let space = "transcript"
    /// How close to the bottom still counts as at the bottom, in points.
    private static let slack: CGFloat = 24

    init(entries: [Entry]) {
        self.entries = entries
    }

    static func == (a: TranscriptView, b: TranscriptView) -> Bool { a.entries == b.entries }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(entries.indices, id: \.self) { i in
                        EntryRow(entry: entries[i]).equatable()
                    }
                    Color.clear
                        .frame(height: 1)
                        .id(TranscriptView.bottomID)
                }
                .padding(.top, 18)
                // a short conversation sits at the bottom, by the controls
                .frame(maxWidth: .infinity, minHeight: viewportHeight, alignment: .bottomLeading)
                .background(
                    GeometryReader { g in
                        let m = ContentMetrics(
                            height: g.size.height,
                            bottom: g.frame(in: .named(TranscriptView.space)).maxY)
                        Color.clear
                            .onAppear { follow(m, proxy) }
                            .onChange(of: m) { _, m in follow(m, proxy) }
                    })
            }
            .coordinateSpace(.named(TranscriptView.space))
            .scrollIndicators(.hidden)
            // the text leaves under the bars softly
            .mask {
                VStack(spacing: 0) {
                    LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 18)
                    Color.black
                }
            }
            .background(
                GeometryReader { g in
                    Color.clear
                        .onAppear { viewportHeight = g.size.height }
                        .onChange(of: g.size.height) { _, h in viewportHeight = h }
                })
            .onChange(of: viewportHeight) { _, _ in
                // The keyboard, the type bar or an approval took room: stay at the bottom.
                if pinned { proxy.scrollTo(TranscriptView.bottomID, anchor: .bottom) }
            }
        }
    }

    /// A change in the content's height is new content, not the owner scrolling: follow it if
    /// pinned. Otherwise the owner scrolled: pinned again once they are back at the bottom.
    private func follow(_ m: ContentMetrics, _ proxy: ScrollViewProxy) {
        if m.height != lastContentHeight {
            lastContentHeight = m.height
            // all of it is in view, so the owner is at the bottom
            if m.height <= viewportHeight + 1 { pinned = true }
            if pinned { proxy.scrollTo(TranscriptView.bottomID, anchor: .bottom) }
        } else {
            pinned = m.bottom - viewportHeight <= TranscriptView.slack
        }
    }
}

private struct ContentMetrics: Equatable {
    let height: CGFloat
    let bottom: CGFloat
}

/// One transcript entry. Equatable so unchanged rows are skipped while a reply streams.
private struct EntryRow: View, Equatable {
    let entry: Entry
    @Environment(\.tokens) private var tokens

    static func == (a: EntryRow, b: EntryRow) -> Bool { a.entry == b.entry }

    var body: some View {
        switch entry {
        case .you(let text, let meant):
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: text)
                    .font(.callout)
                    .foregroundStyle(tokens.text)
                    .textSelection(.enabled)
                if let meant {
                    Text(verbatim: meant)
                        .font(.footnote)
                        .foregroundStyle(tokens.muted)
                        .lineLimit(3)
                        // else it gives way first when the transcript just fits
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(tokens.control, in: .squircle(18))
            .padding(.leading, 60)
            .frame(maxWidth: .infinity, alignment: .trailing)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: "You: \(text)"))
            .accessibilityValue(Text(verbatim: meant.map { "It stands for: \($0)" } ?? ""))
        case .agent(let reply):
            AgentReply(segments: ReplyLayout.layout(reply))
        case .narration(let text):
            Text(verbatim: text)
                .font(.footnote)
                .foregroundStyle(tokens.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .error(let text):
            Note(symbol: "exclamationmark.triangle.fill", tint: tokens.danger, text: text, ink: tokens.danger)
        case .decision(let summary, let allow, let by):
            let subject = Approval.subject(of: summary)
            if by == .timeout {
                Note(symbol: "clock", tint: tokens.danger, text: "Timed out: \(subject)")
            } else if allow {
                Note(symbol: "checkmark", tint: tokens.good, text: "Approved: \(subject)")
            } else {
                Note(symbol: "xmark", tint: tokens.danger, text: "Denied: \(subject)")
            }
        case .gone(let summary):
            Note(symbol: "minus", tint: tokens.muted, text: "No longer waiting: \(Approval.subject(of: summary))")
        case .session(_, let title, let harness):
            HStack(spacing: 10) {
                tokens.line.frame(height: 1)
                Text(verbatim: title)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(tokens.muted)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .layoutPriority(1)
                tokens.line.frame(height: 1)
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: "Now with \(title), \(harness)"))
            .accessibilityAddTraits(.isHeader)
        }
    }
}

/// Something that happened, with a symbol in front.
private struct Note: View {
    let symbol: String
    let tint: Color
    let text: String
    var ink: Color?
    @Environment(\.tokens) private var tokens

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol)
                .font(.footnote.weight(.bold))
                .foregroundStyle(tint)
                .accessibilityHidden(true)
            Text(verbatim: text)
                .font(.footnote)
                .foregroundStyle(ink ?? tokens.muted)
                .lineLimit(4)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// A reply: prose, code and tables. An empty code panel (a fence that has only just opened) is not drawn.
private struct AgentReply: View {
    let segments: [LaidSegment]

    var body: some View {
        let shown = segments.filter { s in
            switch s {
            case .prose: return true
            case .code(let t), .table(let t): return !t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
        }
        VStack(alignment: .leading, spacing: 10) {
            ForEach(shown.indices, id: \.self) { i in
                switch shown[i] {
                case .prose(let runs): ProseText(runs: runs)
                case .code(let text): CodePanel(kind: .code, text: text)
                case .table(let text): CodePanel(kind: .table, text: text)
                }
            }
        }
    }
}

/// A reply's prose, coloured by how far the voice has got: spoken in the text colour, the sentence
/// being spoken in amber, the rest muted.
private struct ProseText: View {
    let runs: [Run]
    @Environment(\.tokens) private var tokens

    var body: some View {
        Text(attributed)
            .font(.callout)
            .lineSpacing(3)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var attributed: AttributedString {
        var out = AttributedString()
        for run in runs {
            var part = AttributedString(run.text)
            switch run.kind {
            case .plain, .spoken: part.foregroundColor = tokens.text
            case .current: part.foregroundColor = tokens.accentText
            case .pending: part.foregroundColor = tokens.muted
            }
            out.append(part)
        }
        return out
    }
}
