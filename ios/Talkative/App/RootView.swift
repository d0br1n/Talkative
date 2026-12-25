import SwiftUI
import TalkativeCore

/// No pairing: the pair screen. Otherwise the main screen, with options and the sessions as sheets.
struct RootView: View {
    @StateObject private var model = AppModel()
    @State private var showingOptions = false
    @State private var showingSessions = false
    @Environment(\.tokens) private var tokens
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack {
            Color(tokens.palette.background).ignoresSafeArea()
            if model.credentials == nil {
                PairView()
            } else {
                MainView(openOptions: { showingOptions = true }, openSessions: { showingSessions = true })
            }
            CRTOverlay()
        }
        .environmentObject(model)
        .pairsByLink(model) {
            defer { showingOptions = false; showingSessions = false }
            return showingOptions || showingSessions
        }
        .sheet(isPresented: $showingOptions) {
            OptionsView()
                .environmentObject(model)
        }
        .sheet(isPresented: $showingSessions) {
            SessionsView()
                .environmentObject(model)
        }
        .onChange(of: model.credentials == nil) { _, unpaired in
            if unpaired {
                showingOptions = false
                showingSessions = false
            }
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            model.setActive(phase == .active)
        }
        // Outermost, so the sheets inherit it too: selection, carets and default-tinted
        // controls use the accent, never system blue.
        .tint(Color(tokens.palette.accent))
    }
}
