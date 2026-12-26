import SwiftUI
import TalkativeCore

/// Which agent a new session is with, and in which project: as in the session the owner is talking to, until they
/// choose otherwise. It covers the sessions, and `started` closes both.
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
        VStack(spacing: 0) {
            SheetHeader(title: "New session", button: "Cancel") { dismiss() }
            ScrollView {
                VStack(spacing: 26) {
                    if let new {
                        agents(new)
                        Card {
                            MenuRow(title: "Project", options: new.projects.map { (id: $0, name: $0) }, selection: new.project ?? "Choose one") {
                                project = $0
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 16)
            }
            .scrollIndicators(.hidden)
            VStack(spacing: 10) {
                ActionButton(title: "Start", phase: connected && new?.message != nil ? .ready : .inactive) { start(new) }
                CardNote("It gets to work when you say what to do.")
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 16)
        }
        .foregroundStyle(tokens.text)
        .presentationBackground(tokens.background)
        .presentationCornerRadius(30)
        .presentationDetents([.fraction(0.66), .large])
        // one can have been installed meanwhile
        .onAppear { if connected { model.send(.harnesses) } }
        .onChange(of: new == nil) { _, nothing in if nothing { dismiss() } }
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
        .sensoryFeedback(.selection, trigger: new.harness)
    }

    private func start(_ new: NewSession?) {
        guard let message = new?.message else { return }
        model.send(message)
        started()
    }
}
