import AVFoundation
import SwiftUI
import TalkativeCore
import Vision
import VisionKit

// Pairing by the QR code that `talkative pair` shows on the computer: scanned here, or with the iPhone's own
// camera, which opens the link in it.

extension View {
    /// The scanner, and what a pairing link offers: one scanned here or opened from outside. Once, on the root view:
    /// iOS shows one sheet at a time and drops the next, so all of pairing's are here. `closeSheets` closes the
    /// others that are open there, and says whether there were any.
    func pairsByLink(_ model: AppModel, closeSheets: @escaping () -> Bool) -> some View {
        modifier(PairsByLink(model: model, closeSheets: closeSheets))
    }
}

private struct PairsByLink: ViewModifier {
    @ObservedObject var model: AppModel
    let closeSheets: () -> Bool
    @State private var found: PairingCode?
    @State private var offer: PairingCode? = Demo.scanned
    @State private var unreadable = false

    func body(content: Content) -> some View {
        content
            .onOpenURL { url in
                // SideStore opens the apps it signed with a link of its own
                guard url.scheme?.lowercased() == "talkative" else { return }
                let link = PairingCode(url.absoluteString)
                let others = closeSheets()
                let wait = others || model.scanning || offer != nil || unreadable
                model.scanning = false
                offer = nil
                unreadable = false
                Task {
                    if wait { try? await Task.sleep(for: .milliseconds(700)) }
                    offer = link
                    unreadable = link == nil
                }
            }
            // the offer waits until the scanner is gone
            .sheet(isPresented: $model.scanning, onDismiss: {
                if let found { offer = found }
                found = nil
            }) {
                ScanSheet { link in
                    found = link
                    model.scanning = false
                }
            }
            .sheet(item: $offer) { code in
                switch code {
                case .direct(let link): PairOffer(link, model: model)
                case .relay(let relay): PairOffer(relay, model: model)
                }
            }
            .alert("This link doesn't work", isPresented: $unreadable) {} message: {
                Text(verbatim: "It isn't a pairing code this version of Talkative knows. Show a new one on your computer, or update the app.")
            }
    }
}

private struct ScanSheet: View {
    let found: (PairingCode) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.tokens) private var tokens
    @State private var access = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var other = false

    var body: some View {
        VStack(spacing: 12) {
            SheetHeader(title: "Scan the code", button: "Cancel") { dismiss() }
            Group {
                if !DataScannerViewController.isSupported {
                    ContentUnavailableView("No camera here", systemImage: "camera", description: Text(verbatim: "Type the address and the code instead."))
                } else if access == .authorized {
                    Scanner { text in
                        if let link = PairingCode(text) { found(link) } else { other = true }
                    }
                    .ignoresSafeArea(edges: .bottom)
                    .overlay(alignment: .bottom) { hint }
                } else if access == .notDetermined {
                    ProgressView()
                } else {
                    ContentUnavailableView {
                        Label("The camera is off", systemImage: "camera")
                    } description: {
                        Text(verbatim: "Allow it for Talkative in Settings, or type the address and the code.")
                    } actions: {
                        Button("Open Settings") { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .foregroundStyle(tokens.text)
        .presentationBackground(tokens.background)
        .presentationCornerRadius(30)
        .task {
            guard access == .notDetermined else { return }
            access = await AVCaptureDevice.requestAccess(for: .video) ? .authorized : .denied
        }
    }

    private var hint: some View {
        Text(verbatim: other ? "Talkative can't read that code. Scan the one from talkative pair, or update the app." : "Show it on your computer with talkative pair.")
            .font(.subheadline)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(tokens.surface, in: .squircle(17))
            .padding(.horizontal, 24)
            .padding(.bottom, 32)
    }
}

/// Apple's scanner, for QR codes. It reads each one it sees once.
private struct Scanner: UIViewControllerRepresentable {
    let read: (String) -> Void

    func makeUIViewController(context: Context) -> ScannerController { ScannerController() }

    func updateUIViewController(_ c: ScannerController, context: Context) { c.read = read }
}

/// Starts the scanner once it is on screen, as Apple asks, and stops it when it goes.
private final class ScannerController: UIViewController, DataScannerViewControllerDelegate {
    var read: (String) -> Void = { _ in }
    private let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)

    override func viewDidLoad() {
        super.viewDidLoad()
        scanner.delegate = self
        addChild(scanner)
        scanner.view.frame = view.bounds
        scanner.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(scanner.view)
        scanner.didMove(toParent: self)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        try? scanner.startScanning()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        scanner.stopScanning()
    }

    func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
        for case .barcode(let code) in addedItems {
            if let text = code.payloadStringValue { read(text) }
        }
    }
}
