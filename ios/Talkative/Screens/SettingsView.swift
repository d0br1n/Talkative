import SwiftUI
import TalkativeCore

/// The settings: what the agent may do, its model and effort, the voice, and the connection. What the
/// owner chooses shows at once, and says when it is saved.
struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.dismiss) private var dismiss
    @State private var confirmingUnpair = false
    /// The owner is choosing where a new session starts.
    @State private var choosing = false

    var body: some View {
        let s = model.state
        VStack(spacing: 0) {
            SheetHeader(title: "Settings") { dismiss() }
            ScrollView {
                VStack(spacing: 26) {
                    if let settings = s.settings {
                        Group {
                            if let note = settings.modeNote { approvals(note: note) }
                            agent(settings).disabled(s.modelNote != nil)
                        }
                        .disabled(s.connection != .connected)
                    }
                    voice(s.settings)
                    if s.sessions.isEmpty { conversation }
                    computer
                    connection
                    SettingsSection("About") { LicencesRow() }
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
        .sheet(isPresented: $choosing) {
            NewSessionView { dismiss() }
                .environmentObject(model)
        }
        .confirmationDialog(
            "Unpair this iPhone? You'll need a new code from your computer.",
            isPresented: $confirmingUnpair,
            titleVisibility: .visible
        ) {
            Button("Unpair this iPhone", role: .destructive) { model.unpair() }
            Button("Cancel", role: .cancel) {}
        }
    }

    // MARK: - Sections

    private func approvals(note: String) -> some View {
        SettingsSection("Before it runs a command", help: note) {
            ForEach(ModeChoice.allCases, id: \.self) { choice in
                if choice != ModeChoice.allCases.first { RowLine() }
                ModeRow(choice: choice, mark: model.state.mark(of: choice)) {
                    model.send(.settings(verbosity: nil, model: nil, effort: nil, mode: choice))
                }
            }
        }
        .sensoryFeedback(.success, trigger: model.state.settings?.mode?.rawValue)
    }

    private func agent(_ settings: ServerSettings) -> some View {
        let wish = model.state.wish
        let help = model.state.sessions.isEmpty ? "Changing these restarts the agent." : model.state.modelNote
        return SettingsSection("Agent", help: help) {
            Segments(title: "Model", selection: wish.model ?? PhoneModel(rawValue: settings.model), other: settings.model,
                     saving: wish.model != nil) {
                model.send(.settings(verbosity: nil, model: $0, effort: nil))
            }
            Segments(title: "Effort", selection: wish.effort ?? settings.effort, saving: wish.effort != nil) {
                model.send(.settings(verbosity: nil, model: nil, effort: $0))
            }
        }
    }

    private func voice(_ settings: ServerSettings?) -> some View {
        SettingsSection("Voice") {
            if let settings {
                Segments(title: "Reply length", selection: model.state.wish.verbosity ?? settings.verbosity,
                         saving: model.state.wish.verbosity != nil) {
                    model.send(.settings(verbosity: $0, model: nil, effort: nil))
                }
                .disabled(model.state.connection != .connected)
                RowLine()
            }
            SwitchRow(title: "Read replies aloud", on: model.state.audio) { model.send(.audio(on: $0)) }
            RowLine()
            SwitchRow(title: "Microphone", on: model.state.mic) { model.send(.mic(on: $0)) }
            if model.state.commands != nil {
                RowLine()
                VoiceCommandsRow()
            }
        }
    }

    /// With sessions to choose from, a new one is started from their list.
    private var conversation: some View {
        let canChoose = NewSession(model.state) != nil
        return SettingsSection(canChoose ? "Sessions" : "Conversation") {
            Button {
                if canChoose { return choosing = true }
                model.send(.command(.newConversation))
                dismiss()
            } label: {
                RowLabel(title: canChoose ? "New session" : "New conversation", opens: canChoose)
            }
            .buttonStyle(RowStyle())
        }
    }

    private var computer: some View {
        SettingsSection("Computer", help: "Its voice, speech recognition, sessions and connection.") {
            ThisComputerRow()
        }
    }

    private var connection: some View {
        let link = model.state.connection
        // in the room, but the voice has said nothing yet
        let alone = link == .connected && model.state.settings == nil
        let joining = link == .connecting || link == .reconnecting
        let unpairing = model.state.computer.isSaving(.unpair)
        return SettingsSection("Connection", help: footer) {
            HStack {
                Text(verbatim: "Voice server")
                Spacer()
                Text(verbatim: joining || alone ? "Connecting" : link == .connected ? "Connected" : "Not connected")
                    .font(.subheadline)
                    .foregroundStyle(link == .connected && !alone ? tokens.good : tokens.muted)
                    .contentTransition(.opacity)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
            .animation(.easeOut(duration: 0.2), value: link)
            .accessibilityElement(children: .combine)
            RowLine()
            Button {
                if link == .left || link == .idle { model.join() } else { model.leave() }
            } label: {
                RowLabel(title: link == .left || link == .idle ? "Connect" : "Disconnect", busy: joining)
            }
            .buttonStyle(RowStyle())
            RowLine()
            Button { confirmingUnpair = true } label: {
                RowLabel(title: "Unpair this iPhone", ink: tokens.danger, busy: unpairing)
            }
            .buttonStyle(RowStyle())
            .disabled(unpairing)
        }
    }

    private var footer: String {
        let host = model.credentials?.pairURL.host ?? "-"
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        return "\(model.credentials?.isRelay == true ? "By the relay " : "")\(host)\nTalkative \(version), protocol \(phoneProtocolVersion)"
    }
}

/// One of the two ways to handle commands.
private struct ModeRow: View {
    let choice: ModeChoice
    let mark: ModeMark
    let choose: () -> Void
    @Environment(\.tokens) private var tokens
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: choice.title)
                        .foregroundStyle(tokens.text)
                    Text(verbatim: choice.explanation)
                        .font(.footnote)
                        .foregroundStyle(tokens.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                RowMark(kind: mark == .inForce ? .chosen : mark == .coming ? .coming : .none)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(minHeight: 64)
            .opacity(isEnabled ? 1 : 0.5)
        }
        .buttonStyle(RowStyle())
        .accessibilityLabel(Text(verbatim: "\(choice.title). \(choice.explanation)"))
        .accessibilityValue(mark == .coming ? "Starts when the agent finishes" : "")
        .accessibilityAddTraits(mark == .inForce ? [.isSelected] : [])
    }
}
