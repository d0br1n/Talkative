import SwiftUI
import TalkativeCore

/// No pairing: the pair screen. Otherwise the main screen, with settings and the sessions as sheets.
struct RootView: View {
    @StateObject private var model = AppModel()
    @State private var showingSettings = Demo.opensSettings
    @State private var showingSessions = Demo.current == .sessions || Demo.current?.opensNewSession == true
    @Environment(\.tokens) private var tokens
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack {
            tokens.background.ignoresSafeArea()
            if model.credentials == nil {
                PairView()
                    .transition(.opacity)
            } else {
                MainView(openSettings: { showingSettings = true }, openSessions: { showingSessions = true })
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.3), value: model.credentials == nil)
        .environmentObject(model)
        .pairsByLink(model) {
            defer { showingSettings = false; showingSessions = false }
            return showingSettings || showingSessions
        }
        .sheet(isPresented: $showingSettings) {
            SettingsView()
                .environmentObject(model)
        }
        .sheet(isPresented: $showingSessions) {
            SessionsView()
                .environmentObject(model)
        }
        .onChange(of: model.credentials == nil) { _, unpaired in
            if unpaired {
                showingSettings = false
                showingSessions = false
            }
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            model.setActive(phase == .active)
        }
        // Outermost, so the sheets inherit it too: selection, carets and default-tinted
        // controls use amber, never system blue.
        .tint(tokens.accentText)
    }
}
