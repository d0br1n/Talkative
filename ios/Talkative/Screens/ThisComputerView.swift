import SwiftUI
import TalkativeCore

// The computer's own settings on the phone, on a screen of its own. It uses the system's controls and only colours
// that every look of the app has, so it does not depend on the screens around it.

/// The line that opens the screen. Its font is the one around it.
struct ThisComputerRow: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.colorScheme) private var scheme
    @State private var open = false

    var body: some View {
        let ink = Ink(scheme)
        Button { open = true } label: {
            HStack {
                Text(verbatim: "This computer").foregroundStyle(ink.text)
                Spacer()
                Image(systemName: "chevron.right").foregroundStyle(ink.muted).accessibilityHidden(true)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Its voice, sessions and connection")
        .sheet(isPresented: $open) {
            ThisComputerView().environmentObject(model)
        }
    }
}

private struct Ink {
    let text, muted, accent, danger: Color

    init(_ scheme: ColorScheme) {
        let p = scheme == .dark ? Palette.dark : Palette.light
        text = Color(p.text); muted = Color(p.muted); accent = Color(p.accent); danger = Color(p.danger)
    }
}

/// What the computer has in force, and what the owner changes of it. A change shows at once and says that it is being
/// saved, until the computer has answered. If it was refused, the old value is back, with the reason under it.
struct ThisComputerView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dismiss) private var dismiss
    @State private var confirmingUnpair = false

    private var computer: ComputerState { model.state.computer }
    private var connected: Bool { model.state.connection == .connected }

    var body: some View {
        let ink = Ink(scheme)
        NavigationStack {
            Form {
                if let there = computer.inForce {
                    Group {
                        voice(there)
                        terminals(there)
                        connection(there)
                    }
                    .disabled(!connected)
                    about(there)
                } else {
                    Section {
                        Text(verbatim: connected ? "The Talkative on this computer is an older version. Update it there to change its settings from here."
                            : "Not connected to the computer.")
                    }
                }
                unpair
            }
            .navigationTitle("This computer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .tint(ink.accent)
        // how things are now: a program can have been installed meanwhile
        .onAppear { if connected, computer.inForce != nil { model.set(SetupChange()) } }
        .confirmationDialog("Unpair this iPhone? You'll need a new code from your computer.", isPresented: $confirmingUnpair, titleVisibility: .visible) {
            Button("Unpair this iPhone", role: .destructive) { model.unpair() }
            Button("Cancel", role: .cancel) {}
        }
    }

    // MARK: - Sections

    private func voice(_ there: ComputerSetup) -> some View {
        Section {
            engines("Voice", .voice, there.voices, computer.voice ?? there.voice) { SetupChange(voice: $0) }
            engines("Speech recognition", .speech, there.speeches, computer.speech ?? there.speech) { SetupChange(speech: $0) }
        } header: {
            Text(verbatim: "Voice")
        } footer: {
            Under(there: there, computer: computer, parts: [.voice, .speech],
                  otherwise: "What is installed on the computer. A new one is loaded first, which can take a minute. Until then the old one goes on.")
        }
    }

    private func engines(_ title: String, _ part: SetupPart, _ all: [Engine], _ now: String, change: @escaping (String) -> SetupChange) -> some View {
        HStack {
            Picker(title, selection: Binding(get: { now }, set: { if $0 != now { model.set(change($0)) } })) {
                ForEach(all) { Text(verbatim: $0.name).tag($0.id) }
            }
            Saving(computer.isSaving(part))
        }
        .disabled(all.count < 2 || computer.inForce?.isLocked(part) == true)
    }

    private func terminals(_ there: ComputerSetup) -> some View {
        let on = computer.terminals
        return Section {
            HStack {
                Toggle("Sessions in terminals", isOn: Binding(get: { on ?? false }, set: { model.set(SetupChange(terminals: $0)) }))
                Saving(computer.isSaving(.terminals))
            }
            .disabled(on == nil || there.isLocked(.terminals))
            if on == true { ForEach(there.harnesses) { harness($0) } }
        } header: {
            Text(verbatim: "Sessions")
        } footer: {
            Under(there: there, computer: computer, parts: [.terminals] + there.harnesses.map { .harness($0.id) },
                  otherwise: "Off: the sessions of that program are not listed here.")
        }
    }

    private func harness(_ h: HarnessInfo) -> some View {
        HStack {
            Toggle(isOn: Binding(get: { computer.isOn(h) }, set: { model.set(SetupChange(harnesses: [HarnessSwitch(id: h.id, on: $0)])) })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: h.name)
                    if let step = h.step {
                        Text(verbatim: step).font(.footnote).foregroundStyle(Ink(scheme).danger)
                    } else if h.sessions > 0 {
                        Text(verbatim: h.sessions == 1 ? "1 session" : "\(h.sessions) sessions").font(.footnote).foregroundStyle(Ink(scheme).muted)
                    }
                }
            }
            Saving(computer.isSaving(.harness(h.id)))
        }
    }

    private func connection(_ there: ComputerSetup) -> some View {
        let moving = computer.isSaving(.connection), locked = there.isLocked(.connection)
        return Section {
            HStack {
                Text(verbatim: "Connected by")
                Spacer()
                Text(verbatim: Way.name(of: there.connection)).foregroundStyle(Ink(scheme).muted)
                Saving(moving)
            }
            if !locked {
                Group {
                    ForEach(Way.allCases.filter { there.way($0) != nil }, id: \.self) { way in
                        if let info = there.way(way) { other(way, info) }
                    }
                    if there.connection == Way.relay.rawValue { NavigationLink("Use another relay") { RelayForm() } }
                }
                .disabled(moving)
            }
        } header: {
            Text(verbatim: "Connection")
        } footer: {
            Under(there: there, computer: computer, parts: [.connection],
                  otherwise: moving ? "The old connection stays until this phone has come by the new one, for a minute at most."
                      : "A relay is a LiveKit project of your own. It carries your voice and messages encrypted, and needs no Tailscale.")
        }
    }

    @ViewBuilder
    private func other(_ way: Way, _ info: WayInfo) -> some View {
        if info.ready {
            Button(way == .relay ? "Use the relay" : "Use Tailscale") { model.set(SetupChange(connection: way)) }
        } else if way == .relay {
            NavigationLink("Set up a relay") { RelayForm() }
        }
        if !info.ready, let text = info.text {
            Text(verbatim: text).font(.footnote).foregroundStyle(Ink(scheme).muted)
        }
    }

    private func about(_ there: ComputerSetup) -> some View {
        Section {
            LabeledContent("Version") { Text(verbatim: there.version) }
        } header: {
            Text(verbatim: "Talkative there")
        } footer: {
            if let newer = there.newer {
                Text(verbatim: "Version \(newer) is installed there. It runs once Talkative is started again on the computer.")
            }
        }
    }

    /// Also without a connection: the phone can always forget.
    private var unpair: some View {
        Section {
            HStack {
                Button("Unpair this iPhone", role: .destructive) { confirmingUnpair = true }
                Spacer()
                Saving(computer.isSaving(.unpair))
            }
            .disabled(computer.isSaving(.unpair))
        } footer: {
            if let there = computer.inForce, let note = there.note(.unpair) { Text(verbatim: note.text) }
        }
    }
}

/// Beside a value that the computer has not confirmed yet.
private struct Saving: View {
    let on: Bool
    init(_ on: Bool) { self.on = on }

    var body: some View {
        if on { ProgressView().accessibilityLabel("Saving") }
    }
}

/// Under a section: why a change was not done, what the computer says about these, or else the usual words.
private struct Under: View {
    let there: ComputerSetup
    let computer: ComputerState
    let parts: [SetupPart]
    let otherwise: String
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let refused = parts.lazy.compactMap { computer.refusal($0) }.first
        let notes = parts.compactMap { there.note($0)?.text }
        VStack(alignment: .leading, spacing: 6) {
            if let refused { Text(verbatim: refused).foregroundStyle(Ink(scheme).danger) }
            ForEach(notes, id: \.self) { Text(verbatim: $0) }
            if refused == nil, notes.isEmpty { Text(verbatim: otherwise) }
        }
    }
}

/// The owner types in their own relay. It goes to the computer, and stays nowhere on this phone.
private struct RelayForm: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var key = ""
    @State private var secret = ""
    @State private var wrong = false

    var body: some View {
        Form {
            if model.credentials?.maySendSecrets == true {
                Section {
                    TextField("wss://name.livekit.cloud", text: $address).keyboardType(.URL)
                    TextField("API key", text: $key)
                    SecureField("API secret", text: $secret)
                } footer: {
                    Text(verbatim: "Copy these from your project's settings on LiveKit's site. They go straight to your computer, encrypted, and this phone doesn't keep them.")
                }
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                Section {
                    Button("Save on the computer and connect") { save() }
                        .disabled(address.isEmpty || key.isEmpty || secret.isEmpty || model.state.connection != .connected)
                } footer: {
                    if wrong { Text(verbatim: "The address must look like wss://name.livekit.cloud.").foregroundStyle(Ink(scheme).danger) }
                }
            } else {
                Text(verbatim: "This network isn't encrypted, so your keys can't be sent over it. Run talkative relay on the computer instead.")
            }
        }
        .navigationTitle("Your relay")
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear { secret = "" }
    }

    private func save() {
        guard let relay = RelayAccess(address: address, key: key, secret: secret) else { return wrong = true }
        model.set(SetupChange(connection: .relay, relay: relay))
        secret = ""
        dismiss()
    }
}
