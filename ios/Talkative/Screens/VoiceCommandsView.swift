import SwiftUI
import TalkativeCore

/// The row that opens the voice commands.
struct VoiceCommandsRow: View {
    @EnvironmentObject private var model: AppModel
    @State private var open = Demo.opensCommands

    var body: some View {
        Button { open = true } label: { RowLabel(title: "Voice commands", opens: true) }
            .buttonStyle(RowStyle())
            .sheet(isPresented: $open) {
                VoiceCommandsView().environmentObject(model)
            }
    }
}

/// What can be said: the owner's own commands, to change and to add to, and what is built in. Without a connection they
/// can still be read.
struct VoiceCommandsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.dismiss) private var dismiss
    /// The command being written.
    @State private var draft: CommandDraft?

    private var connected: Bool { model.state.connection == .connected }

    var body: some View {
        let commands = model.state.commands ?? VoiceCommands()
        VStack(spacing: 0) {
            SheetHeader(title: "Voice commands") { dismiss() }
            ScrollView {
                VStack(spacing: 26) {
                    VStack(alignment: .leading, spacing: 14) {
                        yours(commands.own)
                        ActionButton(title: "Add a command", isPrimary: false, systemImage: "plus", phase: connected ? .ready : .inactive) {
                            draft = CommandDraft()
                        }
                        if !connected { CardNote("Not connected, so you can only read them now.") }
                    }
                    if !commands.builtIn.isEmpty { builtIn(commands.builtIn) }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 40)
            }
            .scrollIndicators(.hidden)
        }
        .foregroundStyle(tokens.text)
        .presentationBackground(tokens.background)
        .presentationCornerRadius(30)
        .sheet(item: $draft) { CommandEditor($0).environmentObject(model) }
        .task {
            guard let demo = Demo.draft else { return }
            // once this sheet has come up
            try? await Task.sleep(for: .seconds(1))
            draft = demo
        }
    }

    private func yours(_ all: [Phrase]) -> some View {
        SettingsSection("Yours", help: all.isEmpty ? nil : "A command works when you say it on its own.") {
            if all.isEmpty {
                CardNote("Your own words for something longer. Say “ship it”, and the agent gets “Run the tests, then commit and push.”")
                    .padding(.vertical, 14)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            ForEach(all) { p in
                if p.id != all.first?.id { RowLine() }
                Button { draft = CommandDraft(p) } label: {
                    PhraseRow(phrase: p.phrase, does: p.summary(model.state.sessions), lines: 2, opens: connected)
                }
                .buttonStyle(RowStyle())
                .disabled(!connected)
                .accessibilityHint("Opens it to change or delete it")
            }
        }
    }

    private func builtIn(_ all: [BuiltInPhrase]) -> some View {
        SettingsSection("Built in") {
            ForEach(all.indices, id: \.self) { i in
                if i > 0 { RowLine() }
                PhraseRow(phrase: all[i].phrase, does: all[i].does)
            }
        }
    }
}
