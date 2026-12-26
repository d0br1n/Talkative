import SwiftUI
import TalkativeCore

/// One of the owner's own voice commands: the words, and what they stand for. It closes once the computer has it, and
/// stays with the reason when the computer says no.
struct CommandEditor: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.tokens) private var tokens
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var draft: CommandDraft
    /// The last request to save or delete it.
    @State private var request: String?
    @State private var deleting = false
    /// The keyboard is closing, before the request goes out.
    @State private var closing = false
    /// The number of its last try-out: another's is none of its business.
    @State private var number: Int?
    @State private var confirmingDelete = false
    @State private var confirmingDiscard = false
    @FocusState private var field: Field?

    private enum Field { case phrase, text }

    init(_ draft: CommandDraft) {
        _draft = State(initialValue: draft)
    }

    private var connected: Bool { model.state.connection == .connected }
    private var outcome: VoiceCommands.Outcome? { request.flatMap { model.state.commands?.outcome(of: $0) } }
    private var isBusy: Bool { outcome == .waiting || outcome == .done }
    /// Why it was not saved or deleted.
    private var refusal: String? {
        if case .failed(let why)? = outcome { return why }
        return nil
    }
    private var tryOut: TryOut? { model.state.tryOut.flatMap { $0.number == number ? $0 : nil } }
    /// It does something this app does not know: there is nothing to do but delete it.
    private var isUnknown: Bool {
        if case .other? = draft.saved?.does { return true }
        return false
    }

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: draft.saved == nil ? "New command" : "Your command", button: "Cancel", done: cancel)
                .disabled(isBusy)
            form
            footer
        }
        .foregroundStyle(tokens.text)
        .presentationBackground(tokens.background)
        .presentationCornerRadius(30)
        // a swipe does not lose what was typed: Cancel asks
        .interactiveDismissDisabled(isBusy || draft.isChanged)
        .confirmationDialog("Discard your changes?", isPresented: $confirmingDiscard, titleVisibility: .visible) {
            Button("Discard changes", role: .destructive) { dismiss() }
            Button("Keep editing", role: .cancel) {}
        }
        // what is said now would be for the words of before
        .onChange(of: draft.phrase) { _, _ in
            model.endTryOut()
            number = nil
        }
        // the reason was for what it was before
        .onChange(of: draft) { _, _ in if refusal != nil { request = nil } }
        .onChange(of: model.state.tryOut) { _, now in follow(now) }
        .onChange(of: outcome) { _, now in settle(now) }
        .onDisappear { model.endTryOut() }
        .sensoryFeedback(.error, trigger: refusal) { _, now in now != nil }
    }

    private var form: some View {
        ScrollView {
            VStack(spacing: 26) {
                if isUnknown {
                    unknown
                } else {
                    words
                    kinds
                    details
                }
                if draft.saved != nil { delete }
            }
            .disabled(isBusy)
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 16)
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
    }

    /// What is in the way of saving, or why it was not done, where it is always in sight.
    private var footer: some View {
        VStack(alignment: .leading, spacing: 10) {
            // the largest text and the keyboard leave no room for it
            if let refusal, field == nil || !textSize.isAccessibilitySize { CardNote(refusal, isProblem: true) }
            if !isUnknown {
                ActionButton(title: draft.missing(model.state) ?? "Save", busyTitle: "Saving", doneTitle: "Saved", phase: phase) {
                    send(deleting: false) { draft.message(model.state, request: $0) }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 16)
    }

    private var phase: ActionPhase {
        if !deleting, outcome == .waiting { return .busy }
        if !deleting, outcome == .done { return .done }
        return isBusy || draft.missing(model.state) != nil ? .inactive : .ready
    }

    // MARK: - What is said

    private var words: some View {
        let note = draft.note(model.state, tryOut)
        return SettingsSection("When you say", problem: note.isProblem ? note.text : nil, help: note.isProblem ? nil : note.text) {
            TextField("", text: $draft.phrase, prompt: hint("For example, ship it"))
                .focused($field, equals: .phrase)
                // it would put other words in place of the owner's
                .autocorrectionDisabled()
                .submitLabel(.done)
                .accessibilityLabel("What you say")
                .padding(.horizontal, 16)
                .frame(minHeight: 54)
                .contentShape(Rectangle())
                .onTapGesture { field = .phrase }
            RowLine()
            SayOnceRow(isListening: tryOut?.isListening == true, isMuted: !model.state.mic, tap: sayOnce)
                .disabled(!draft.hasWords || model.state.cannotTry != nil)
            ForEach(draft.heard, id: \.self) { words in
                RowLine()
                HeardRow(words: words) { draft.forget(words) }
            }
        }
        .animation(.easeOut(duration: 0.2), value: draft.heard)
        .sensoryFeedback(trigger: draft.tried) { _, now in
            switch now {
            case .fits?, .learnt?: return .success
            case .problem?, .nothing?: return .warning
            case nil: return nil
            }
        }
    }

    private func sayOnce() {
        if tryOut?.isListening == true { return model.endTryOut() }
        field = nil
        number = model.tryOut(draft.words, id: draft.saved?.id)
    }

    /// What the computer heard, if it was for this one.
    private func follow(_ now: TryOut?) {
        guard let now, now.number == number, !now.isListening else { return }
        var d = draft
        if case .heard(let what) = now.phase { d.take(what) }
        draft = d
        announce(d.note(model.state, now).text)
    }

    // MARK: - What it does

    private var kinds: some View {
        SettingsSection("Talkative should") {
            let all = draft.kinds(model.state)
            ForEach(all, id: \.self) { kind in
                if kind != all.first { RowLine() }
                ChoiceRow(title: kind.title, chosen: kind == draft.does) { draft.does = kind }
            }
        }
        .sensoryFeedback(.selection, trigger: draft.does)
    }

    @ViewBuilder private var details: some View {
        switch draft.does {
        case .say: text
        case .new: place
        case .switch: sessions
        case .other: EmptyView()
        }
    }

    private var text: some View {
        SettingsSection("Text for the agent", help: draft.lengthNote ?? "The agent you're talking to gets this instead of your words.") {
            TextField("", text: $draft.text, prompt: hint("For example, run the tests, then commit and push."), axis: .vertical)
                // more of it scrolls inside, so that the keyboard of a small phone leaves it in sight
                .lineLimit(textSize.isAccessibilitySize ? 2...3 : 3...7)
                .focused($field, equals: .text)
                .accessibilityLabel("What the agent gets")
                .padding(.horizontal, 16)
                .padding(.vertical, 14)
        }
    }

    private var place: some View {
        SettingsSection("New session", help: "It gets to work when you say what to do.") {
            menu("Project", draft.projects(model.state), draft.project) { draft.choose(project: $0) }
            RowLine()
            menu("Agent", draft.harnesses(model.state), draft.harness) { draft.choose(harness: $0) }
        }
        // one can have been installed meanwhile
        .onChange(of: connected, initial: true) { _, on in if on { model.send(.harnesses) } }
    }

    private func menu(_ title: String, _ options: [Engine], _ chosen: String?, choose: @escaping (String) -> Void) -> some View {
        MenuRow(title: title, options: options.map { (id: $0.id, name: $0.name) }, selection: chosen ?? CommandDraft.same, choose: choose)
    }

    private var sessions: some View {
        let all = draft.sessions(model.state)
        return SettingsSection("Session", help: all.isEmpty ? "There are no sessions now." : nil) {
            ForEach(all) { s in
                if s.id != all.first?.id { RowLine() }
                ChoiceRow(title: s.title, detail: s.detail, chosen: s.id == draft.session && s.canChoose) { draft.choose(session: s) }
                    .disabled(!s.canChoose)
            }
        }
        .sensoryFeedback(.selection, trigger: draft.session)
    }

    private var unknown: some View {
        SettingsSection("When you say", help: "This app is too old to know what it does. Update the app to change it.") {
            Text(verbatim: "“\(draft.phrase)”")
                .padding(.horizontal, 16)
                .padding(.vertical, 14)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var delete: some View {
        Card {
            Button { confirmingDelete = true } label: {
                RowLabel(title: "Delete this command", ink: tokens.danger, busy: deleting && isBusy)
            }
            .buttonStyle(RowStyle())
            .disabled(!connected)
        }
        .confirmationDialog(Text(verbatim: "Delete “\(draft.saved?.phrase ?? "")”?"), isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                send(deleting: true) { .dropPhrase(request: $0, id: draft.id) }
            }
            Button("Cancel", role: .cancel) {}
        }
    }

    // MARK: - Saving and leaving

    private func send(deleting: Bool, _ message: @escaping (String) -> FromPhone?) {
        guard !isBusy, !closing else { return }
        closing = true
        model.endTryOut()
        field = nil
        // the keyboard puts its correction of the last word in as it closes: that belongs to what is saved
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        Task { @MainActor in
            closing = false
            let id = UUID().uuidString
            guard let m = message(id) else { return }
            self.deleting = deleting
            request = id
            model.changeCommand(m, request: id)
        }
    }

    private func settle(_ now: VoiceCommands.Outcome?) {
        switch now {
        case .done?:
            Task {
                // long enough to see that it worked
                try? await Task.sleep(nanoseconds: 420_000_000)
                dismiss()
            }
        case .failed(let why)?: announce(why)
        case .waiting?, nil: break
        }
    }

    private func cancel() {
        if draft.isChanged { confirmingDiscard = true } else { dismiss() }
    }

    /// For who cannot see that it is there now.
    private func announce(_ text: String) {
        UIAccessibility.post(notification: .announcement, argument: text)
    }

    private func hint(_ text: String) -> Text { Text(verbatim: text).foregroundStyle(tokens.muted) }
}

/// Starts to listen for the phrase, and stops it.
private struct SayOnceRow: View {
    let isListening: Bool
    /// The microphone goes on for it, and off again.
    let isMuted: Bool
    let tap: () -> Void
    @Environment(\.tokens) private var tokens
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: tap) {
            HStack(spacing: 12) {
                Text(verbatim: isListening ? "Listening…" : title)
                    .foregroundStyle(tokens.accentText)
                    .contentTransition(.opacity)
                Spacer(minLength: 0)
                if isListening { ProgressView().controlSize(.small).tint(tokens.accentText) }
                Image(systemName: isListening ? "xmark" : "mic.fill")
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(isListening ? tokens.muted : tokens.accentText)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
            .opacity(isEnabled ? 1 : 0.5)
        }
        .buttonStyle(RowStyle())
        .animation(.easeOut(duration: 0.2), value: isListening)
        .accessibilityLabel(Text(verbatim: isListening ? "Listening" : title))
        .accessibilityHint(isListening ? "Stops listening" : "Listens to what you say next")
    }

    private var title: String { isMuted ? "Unmute and say it once" : "Say it once" }
}

/// Other words that count as the phrase, because the computer hears it so.
private struct HeardRow: View {
    let words: String
    let remove: () -> Void
    @Environment(\.tokens) private var tokens

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "“\(words)”")
                Text(verbatim: "Also works")
                    .font(.footnote)
                    .foregroundStyle(tokens.muted)
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            Button(action: remove) {
                Image(systemName: "xmark")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(tokens.muted)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .accessibilityLabel(Text(verbatim: "Remove “\(words)”"))
        }
        .padding(.leading, 16)
        .padding(.trailing, 4)
        .padding(.vertical, 8)
    }
}
