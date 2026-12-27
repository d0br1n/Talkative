import SwiftUI
import TalkativeCore

/// The row that opens the licences.
struct LicencesRow: View {
    @State private var open = false

    var body: some View {
        Button { open = true } label: { RowLabel(title: "Licences", opens: true) }
            .buttonStyle(RowStyle())
            .sheet(isPresented: $open) { LicencesView() }
    }
}

/// The licence of the app and of everything in it, as the two files in the app say them.
struct LicencesView: View {
    @Environment(\.tokens) private var tokens
    @Environment(\.dismiss) private var dismiss
    /// Nil until the files are read; empty if they are not in the app.
    @State private var pieces: [LicencePiece]?
    private let source = "https://github.com/d0br1n/Talkative"

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Licences") { dismiss() }
            ScrollView {
                // lazy: the texts are long, and only what is in sight is drawn
                LazyVStack(alignment: .leading, spacing: 12) {
                    about
                    if let pieces {
                        if pieces.isEmpty { note("The licences are missing in this copy of the app. You find them at the address above.") }
                        ForEach(pieces) { piece($0) }
                    } else {
                        ProgressView().tint(tokens.muted).frame(maxWidth: .infinity).padding(.top, 24)
                    }
                }
                .textSelection(.enabled)
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 40)
            }
        }
        .foregroundStyle(tokens.text)
        .presentationBackground(tokens.background)
        .presentationCornerRadius(30)
        .task {
            let folder = Bundle.main.bundleURL
            pieces = await Task.detached { LicenceText.read(in: folder) ?? [] }.value
        }
    }

    private var about: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: "Talkative")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            note("Copyright (C) 2026 Talkative contributors")
            if let url = URL(string: source) {
                Link(destination: url) {
                    Text(verbatim: source)
                        .font(.footnote)
                        .foregroundStyle(tokens.accentText)
                        .multilineTextAlignment(.leading)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.footnote)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private func piece(_ p: LicencePiece) -> some View {
        if let level = p.heading {
            Text(verbatim: p.text)
                .font(level == 1 ? .title3.bold() : level == 2 ? .headline : .subheadline.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, level == 1 ? 28 : 16)
                .accessibilityAddTraits(.isHeader)
        } else {
            note(p.text)
        }
    }
}
