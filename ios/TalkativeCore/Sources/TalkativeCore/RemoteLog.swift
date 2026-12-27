import Foundation

/// A bounded buffer of log lines the phone sends to the voice side.
public final class RemoteLog {
    private let capacity: Int
    private let maxLineBytes: Int
    private let lock = NSLock()
    private var lines: [(level: LogLevel, text: String, at: Date)] = []
    private var dropped = 0
    private let now: () -> Date

    public init(capacity: Int = 200, maxLineBytes: Int = 2048, now: @escaping () -> Date = Date.init) {
        self.capacity = max(1, capacity)
        self.maxLineBytes = maxLineBytes
        self.now = now
    }

    public func add(_ level: LogLevel, _ text: String) {
        let line = RemoteLog.cut(text, toBytes: maxLineBytes)
        lock.lock(); defer { lock.unlock() }
        if lines.count >= capacity {
            lines.removeFirst()
            dropped += 1
        }
        lines.append((level, line, now()))
    }

    /// The oldest lines, and no more than `n`: the rest stays for the next time.
    public func drain(atMost n: Int = .max) -> [FromPhone] {
        lock.lock(); defer { lock.unlock() }
        var out: [FromPhone] = []
        if dropped > 0 { out.append(.log(level: .info, text: "… \(dropped) earlier lines dropped")) }
        let next = lines.prefix(n - out.count)
        // the computer writes down when a line arrives, which is long after it was written when there was no connection
        let now = now()
        out += next.map { line in
            let age = Int(now.timeIntervalSince(line.at))
            return .log(level: line.level, text: age < 5 ? line.text : "\(age) s ago: \(line.text)")
        }
        lines.removeFirst(next.count)
        dropped = 0
        return out
    }

    private static func cut(_ s: String, toBytes max: Int) -> String {
        if s.utf8.count <= max { return s }
        var out = ""
        var used = 0
        for ch in s {
            let n = String(ch).utf8.count
            if used + n > max { break }
            out.append(ch)
            used += n
        }
        return out
    }
}
