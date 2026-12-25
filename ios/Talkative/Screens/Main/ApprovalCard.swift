import SwiftUI
import TalkativeCore

/// One pending approval: what it asks, its session, the detail on request, deny and approve, and a
/// live countdown when it has a deadline.
///
/// Equatable on what it shows (`decide` always answers the same id), so redraws of the main screen skip it.
struct ApprovalCard: View, Equatable {
    let approval: Approval
    /// The owner's answer has arrived: shown for a moment before the card goes.
    let done: Bool
    /// Its session, when that is not the one on screen.
    let session: String?
    let decide: (Bool) -> Void
    @Environment(\.tokens) private var tokens
    @State private var showingDetail = false
    @State private var tickStart = Date()

    static func == (a: ApprovalCard, b: ApprovalCard) -> Bool {
        a.approval == b.approval && a.done == b.done && a.session == b.session
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: approval.question)
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(tokens.text)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    if approval.expiresAt != nil {
                        TimelineView(.periodic(from: tickStart, by: 1)) { context in
                            let left = approval.countdown(now: context.date) ?? ""
                            Text(verbatim: left)
                                .font(.footnote.weight(.semibold).monospacedDigit())
                                .foregroundStyle(tokens.accentText)
                                .accessibilityLabel("\(left) left")
                        }
                    }
                }
                Text(verbatim: note)
                    .font(.footnote)
                    .foregroundStyle(tokens.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 2)

            Text(verbatim: approval.subject)
                .font(.code)
                .foregroundStyle(tokens.text)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(tokens.background, in: .squircle(12))

            if let more = approval.more {
                Button { withAnimation(.easeOut(duration: 0.2)) { showingDetail.toggle() } } label: {
                    HStack(spacing: 6) {
                        Text(verbatim: showingDetail ? "Hide details" : "Show details")
                        Image(systemName: "chevron.down")
                            .font(.caption2.weight(.bold))
                            .rotationEffect(.degrees(showingDetail ? 180 : 0))
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(tokens.muted)
                    .padding(.horizontal, 2)
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .padding(.vertical, -8)

                if showingDetail {
                    ScrollView([.horizontal, .vertical]) {
                        Text(verbatim: more)
                            .font(.code)
                            .foregroundStyle(tokens.text)
                            .fixedSize(horizontal: true, vertical: true)
                            .textSelection(.enabled)
                            .padding(12)
                    }
                    // As tall as the detail, up to 220 pt; longer details scroll.
                    .frame(maxHeight: 220)
                    .fixedSize(horizontal: false, vertical: true)
                    .background(tokens.background, in: .squircle(12))
                }
            }

            HStack(spacing: 10) {
                ActionButton(title: "Deny", busyTitle: "Denying", doneTitle: "Denied", isPrimary: false, phase: phase(of: false)) { decide(false) }
                    .opacity(approval.answer == true ? 0.35 : 1)
                ActionButton(title: "Approve", busyTitle: "Approving", doneTitle: "Approved", phase: phase(of: true)) { decide(true) }
                    .opacity(approval.answer == false ? 0.35 : 1)
            }
            .animation(.easeOut(duration: 0.2), value: approval.answer)
            // both at once: a late second answer must not go out
            .disabled(approval.answer != nil)
        }
        .padding(14)
        .background(tokens.surface, in: .squircle(22))
    }

    private var note: String {
        let wait = approval.expiresAt == nil ? "Waits until you answer, here or at the computer" : "No answer in time counts as no"
        return session.map { "In \($0). \(wait)" } ?? wait
    }

    private func phase(of allow: Bool) -> ActionPhase {
        guard approval.answer == allow else { return .ready }
        return done ? .done : .busy
    }
}
