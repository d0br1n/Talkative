import SwiftUI
import TalkativeCore

/// The row that opens the computer's own settings.
struct ThisComputerRow: View {
    @EnvironmentObject private var model: AppModel
    @State private var open = Demo.current == .computer || Demo.current == .relay

    var body: some View {
        Button { open = true } label: { RowLabel(title: "This computer", opens: true) }
            .buttonStyle(RowStyle())
            .sheet(isPresented: $open) {
                ThisComputerView().environmentObject(model)
            }
    }
}

/// What the computer has in force, and what the owner changes of it. A change shows at once and says that it is being
/// saved, until the computer has answered. If it was refused, the old value is back, with the reason under it.
struct ThisComputerView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.dismiss) private var dismiss
    @State private var confirmingUnpair = false
    @State private var enteringRelay = false

    private var computer: ComputerState { model.state.computer }
    private var connected: Bool { model.state.connection == .connected }

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "This computer") { dismiss() }
            ScrollView {
                VStack(spacing: 26) {
                    if let there = computer.inForce {
                        Group {
                            voice(there)
                            terminals(there)
                            connection(there)
                        }
                        .disabled(!connected)
                        about(there)
                    } else {
                        CardNote(connected ? "The Talkative on this computer is an older version. Update it there to change its settings from here."
                            : "Not connected to the computer.")
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    unpair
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
        // how things are now: a program can have been installed meanwhile
        .onAppear { if connected, computer.inForce != nil { model.set(SetupChange()) } }
        .sheet(isPresented: $enteringRelay) { RelayForm().environmentObject(model) }
        .task {
            guard Demo.current == .relay else { return }
            // once this sheet has come up
            try? await Task.sleep(for: .seconds(1))
            enteringRelay = true
        }
        .confirmationDialog("Unpair this iPhone? You'll need a new code from your computer.", isPresented: $confirmingUnpair, titleVisibility: .visible) {
            Button("Unpair this iPhone", role: .destructive) { model.unpair() }
            Button("Cancel", role: .cancel) {}
        }
    }

    // MARK: - Sections

    /// Below it: why a change was not done and what the computer says about these, or else the usual words.
    private func section<Content: View>(_ title: String, _ there: ComputerSetup, _ parts: [SetupPart], otherwise: String,
                                        @ViewBuilder content: () -> Content) -> some View {
        let refused = parts.lazy.compactMap { computer.refusal($0) }.first
        let notes = parts.compactMap { there.note($0)?.text }
        var help: String? = notes.isEmpty ? nil : notes.joined(separator: "\n")
        if refused == nil, help == nil { help = otherwise }
        return SettingsSection(title, problem: refused, help: help, content: content)
    }

    private func voice(_ there: ComputerSetup) -> some View {
        section("Speech", there, [.voice, .speech],
                otherwise: "What is installed on the computer. A new one is loaded first, which can take a minute. Until then the old one goes on.") {
            engines("Voice", .voice, there.voices, computer.voice ?? there.voice) { SetupChange(voice: $0) }
            RowLine()
            engines("Speech recognition", .speech, there.speeches, computer.speech ?? there.speech) { SetupChange(speech: $0) }
        }
    }

    private func engines(_ title: String, _ part: SetupPart, _ all: [Engine], _ now: String, change: @escaping (String) -> SetupChange) -> some View {
        MenuRow(title: title, options: all.map { (id: $0.id, name: $0.name) }, selection: now, saving: computer.isSaving(part)) {
            model.set(change($0))
        }
        .disabled(computer.inForce?.isLocked(part) == true)
    }

    private func terminals(_ there: ComputerSetup) -> some View {
        let on = computer.terminals
        return section("Sessions", there, [.terminals] + there.harnesses.map { .harness($0.id) },
                       otherwise: on == true ? "Turn one off to leave its sessions out of the list." : "Off: only sessions in T3 Code are listed.") {
            SwitchRow(title: "Sessions in terminals", on: on ?? false, saving: computer.isSaving(.terminals)) {
                model.set(SetupChange(terminals: $0))
            }
            .disabled(on == nil || there.isLocked(.terminals))
            if on == true {
                ForEach(there.harnesses) { h in
                    RowLine()
                    SwitchRow(title: h.name, detail: detail(of: h), needsOwner: h.step != nil, on: computer.isOn(h),
                              saving: computer.isSaving(.harness(h.id))) {
                        model.set(SetupChange(harnesses: [HarnessSwitch(id: h.id, on: $0)]))
                    }
                }
            }
        }
    }

    private func detail(of h: HarnessInfo) -> String? {
        if let step = h.step { return step }
        if h.sessions == 0 { return nil }
        return h.sessions == 1 ? "1 session" : "\(h.sessions) sessions"
    }

    private func connection(_ there: ComputerSetup) -> some View {
        let moving = computer.isSaving(.connection)
        return section("Connection", there, [.connection],
                       otherwise: moving ? "The old connection stays until this phone has come by the new one, for a minute at most."
                           : "A relay is a LiveKit project of your own. It carries your voice and messages encrypted, and needs no Tailscale.") {
            ValueRow(title: "Connected by", value: Way.name(of: there.connection), saving: moving)
            if !there.isLocked(.connection) {
                Group {
                    ForEach(Way.allCases, id: \.self) { way in
                        if let info = there.way(way) { other(way, info) }
                    }
                    if there.connection == Way.relay.rawValue { relayForm("Use another relay") }
                }
                .disabled(moving)
            }
        }
    }

    @ViewBuilder
    private func other(_ way: Way, _ info: WayInfo) -> some View {
        if info.ready {
            RowLine()
            Button { model.set(SetupChange(connection: way)) } label: {
                RowLabel(title: way == .relay ? "Use the relay" : "Use Tailscale")
            }
            .buttonStyle(RowStyle())
        } else {
            if way == .relay { relayForm("Set up a relay") }
            if let text = info.text {
                RowLine()
                CardNote(text)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    @ViewBuilder
    private func relayForm(_ title: String) -> some View {
        RowLine()
        Button { enteringRelay = true } label: { RowLabel(title: title, opens: true) }
            .buttonStyle(RowStyle())
    }

    private func about(_ there: ComputerSetup) -> some View {
        SettingsSection("Talkative there",
                        help: there.newer.map { "Version \($0) is installed there. It runs once Talkative is started again on the computer." }) {
            ValueRow(title: "Version", value: there.version)
        }
    }

    /// Also without a connection: the phone can always forget.
    private var unpair: some View {
        let busy = computer.isSaving(.unpair)
        return VStack(alignment: .leading, spacing: 8) {
            Card {
                Button { confirmingUnpair = true } label: {
                    RowLabel(title: "Unpair this iPhone", ink: tokens.danger, busy: busy)
                }
                .buttonStyle(RowStyle())
                .disabled(busy)
            }
            if let note = computer.inForce?.note(.unpair) { CardNote(note.text) }
        }
    }
}

/// The owner types in their own relay. It goes to the computer, and stays nowhere on this phone.
private struct RelayForm: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var key = ""
    @State private var secret = ""
    @State private var wrong = false

    private var filled: Bool { !address.isEmpty && !key.isEmpty && !secret.isEmpty && model.state.connection == .connected }

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Your relay", button: "Cancel") { dismiss() }
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if model.credentials?.maySendSecrets == true {
                        VStack(alignment: .leading, spacing: 8) {
                            Card {
                                row("Address") {
                                    TextField("", text: $address, prompt: hint("wss://name.livekit.cloud")).keyboardType(.URL)
                                }
                                RowLine()
                                row("API key") { TextField("", text: $key, prompt: hint("Key")) }
                                RowLine()
                                row("API secret") { SecureField("", text: $secret, prompt: hint("Secret")) }
                            }
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            if wrong { CardNote("The address must look like wss://name.livekit.cloud.", isProblem: true) }
                            CardNote("Copy these from your project's settings on LiveKit's site. They go straight to your computer, encrypted, and this phone doesn't keep them.")
                        }
                        ActionButton(title: "Save and connect", phase: filled ? .ready : .inactive, action: save)
                    } else {
                        CardNote("This network isn't encrypted, so your keys can't be sent over it. Run talkative relay on the computer instead.")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 32)
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
        }
        .foregroundStyle(tokens.text)
        .presentationBackground(tokens.background)
        .presentationCornerRadius(30)
        .onDisappear { secret = "" }
    }

    private func hint(_ text: String) -> Text { Text(verbatim: text).foregroundStyle(tokens.muted) }

    private func row<Field: View>(_ label: String, @ViewBuilder field: () -> Field) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: label)
                .frame(minWidth: 84, alignment: .leading)
                .accessibilityHidden(true)
            field()
                .accessibilityLabel(Text(verbatim: label))
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 54)
    }

    private func save() {
        guard let relay = RelayAccess(address: address, key: key, secret: secret) else { return wrong = true }
        model.set(SetupChange(connection: .relay, relay: relay))
        secret = ""
        dismiss()
    }
}
