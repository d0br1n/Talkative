import SwiftUI
import TalkativeCore

/// Where a new session works and which agent does it: as in the session the owner was talking to when this opened,
/// until they choose otherwise. `started` closes this and what is under it.
struct NewSessionView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.dismiss) private var dismiss
    @State private var project: String?
    @State private var harness: String?
    let started: () -> Void

    private var connected: Bool { model.state.connection == .connected }

    var body: some View {
        let new = NewSession(model.state, project: project, harness: harness)
        // what is in the way of starting, on the button itself: the rest may be scrolled out of sight
        let missing = !connected ? "Not connected" : new == nil ? "No agent is ready" : new?.missing
        VStack(spacing: 0) {
            SheetHeader(title: "New session", button: "Cancel") { dismiss() }
            ScrollView {
                VStack(spacing: 26) {
                    if let new {
                        Card {
                            MenuRow(title: "Project", options: new.projects.map { (id: $0, name: $0) }, selection: new.project ?? "Choose one") {
                                project = $0
                            }
                        }
                        agents(new)
                    }
                    CardNote("It gets to work when you say what to do.")
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 16)
            }
            .scrollIndicators(.hidden)
            ActionButton(title: missing ?? "Start", phase: missing == nil ? .ready : .inactive) { start(new) }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 16)
        }
        .foregroundStyle(tokens.text)
        .presentationBackground(tokens.background)
        .presentationCornerRadius(30)
        .presentationDetents([.fraction(0.66), .large])
        .onAppear {
            // from here on they stay, wherever the focus goes
            project = new?.project
            harness = new?.harness
        }
        // one can have been installed meanwhile
        .onChange(of: connected, initial: true) { _, on in if on { model.send(.harnesses) } }
        .task {
            guard Demo.current == .started else { return }
            try? await Task.sleep(for: .seconds(1))
            start(new)
        }
    }

    private func agents(_ new: NewSession) -> some View {
        SettingsSection("Agent", help: "Others show up here once they're set up in T3 Code on your computer.") {
            ForEach(new.harnesses, id: \.self) { h in
                if h != new.harnesses.first { RowLine() }
                ChoiceRow(title: h, chosen: h == new.harness) { harness = h }
            }
        }
        .sensoryFeedback(.selection, trigger: harness)
    }

    private func start(_ new: NewSession?) {
        guard let message = new?.message else { return }
        model.send(message)
        started()
    }
}
