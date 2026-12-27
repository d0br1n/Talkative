import Foundation
public typealias AVAudioFrameCount = UInt32
public typealias AVAudioChannelCount = UInt32
public class AVAudioFormat: NSObject, @unchecked Sendable { override init() {}; public var sampleRate: Double { 0 }; public var channelCount: AVAudioChannelCount { 0 } }
public class AVAudioPCMBuffer: NSObject, @unchecked Sendable {
    public var format: AVAudioFormat { AVAudioFormat() }
    public var frameLength: AVAudioFrameCount { get { 0 } set {} }
    public var stride: Int { 1 }
    public var floatChannelData: UnsafePointer<UnsafeMutablePointer<Float>>? { nil }
    public var int16ChannelData: UnsafePointer<UnsafeMutablePointer<Int16>>? { nil }
    public var int32ChannelData: UnsafePointer<UnsafeMutablePointer<Int32>>? { nil }
}
public class AVAudioSessionPortDescription: NSObject { public var portName: String { "Speaker" } }
public class AVAudioSessionRouteDescription: NSObject { public var outputs: [AVAudioSessionPortDescription] { [] } }
public let AVAudioSessionInterruptionTypeKey = "AVAudioSessionInterruptionTypeKey"
public let AVAudioSessionInterruptionOptionKey = "AVAudioSessionInterruptionOptionKey"
public let AVAudioSessionRouteChangePreviousRouteKey = "AVAudioSessionRouteChangePreviousRouteKey"
public class AVAudioSession: NSObject, @unchecked Sendable {
    public enum Category { case playAndRecord }
    public enum Mode { case voiceChat }
    public struct CategoryOptions: OptionSet, Sendable { public let rawValue: UInt; public init(rawValue: UInt) { self.rawValue = rawValue }
        public static let defaultToSpeaker = CategoryOptions(rawValue: 8), allowBluetoothHFP = CategoryOptions(rawValue: 4), allowBluetoothA2DP = CategoryOptions(rawValue: 32) }
    public struct SetActiveOptions: OptionSet, Sendable { public let rawValue: UInt; public init(rawValue: UInt) { self.rawValue = rawValue }
        public static let notifyOthersOnDeactivation = SetActiveOptions(rawValue: 1) }
    public enum InterruptionType: UInt { case began = 1, ended = 0 }
    public struct InterruptionOptions: OptionSet, Sendable { public let rawValue: UInt; public init(rawValue: UInt) { self.rawValue = rawValue }
        public static let shouldResume = InterruptionOptions(rawValue: 1) }
    public static let interruptionNotification = Notification.Name("AVAudioSessionInterruptionNotification")
    public static let routeChangeNotification = Notification.Name("AVAudioSessionRouteChangeNotification")
    nonisolated(unsafe) static let shared = AVAudioSession()
    public class func sharedInstance() -> AVAudioSession { shared }
    public var labOptions: CategoryOptions = []
    public func setCategory(_ c: Category, mode: Mode, options: CategoryOptions) throws { labOptions = options }
    public func setAllowHapticsAndSystemSoundsDuringRecording(_ on: Bool) throws {}
    public var currentRoute: AVAudioSessionRouteDescription { AVAudioSessionRouteDescription() }
    public func setActive(_ on: Bool, options: SetActiveOptions = []) throws {
        if on { labTries += 1 }
        if on, labRefusals > 0 { labRefusals -= 1; throw NSError(domain: "NSOSStatusErrorDomain", code: 560557684) }
        labIsActive = on
    }
    // the test's side
    public var labRefusals = 0
    public var labTries = 0
    public var labIsActive = false
    public func labInterruption(_ t: InterruptionType) {
        if t == .began { labIsActive = false }
        NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: self, userInfo: [AVAudioSessionInterruptionTypeKey: t.rawValue])
    }
}
public class AVAudioApplication: NSObject {
    public static let inputMuteStateChangeNotification = Notification.Name("AVAudioApplicationInputMuteStateChangeNotification")
    nonisolated(unsafe) public static let shared = AVAudioApplication()
    public private(set) var isInputMuted = false
    public func setInputMuted(_ on: Bool) throws { isInputMuted = on }
}
