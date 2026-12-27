import Foundation

/// A heading or a paragraph of the licences.
public struct LicencePiece: Equatable, Identifiable, Sendable {
    public let id: Int
    public let text: String
    /// 1 for the title; nil for a paragraph.
    public let heading: Int?
}

/// The project's licence and the notices, in pieces a screen can draw one at a time.
public enum LicenceText {
    /// The two files as they lie in the app; nil if one is missing.
    public static func read(in folder: URL) -> [LicencePiece]? {
        guard let licence = try? String(contentsOf: folder.appendingPathComponent("LICENSE"), encoding: .utf8),
              let notices = try? String(contentsOf: folder.appendingPathComponent("THIRD_PARTY_NOTICES.md"), encoding: .utf8)
        else { return nil }
        return pieces(licence: licence, notices: notices)
    }

    /// `licence` is plain text, `notices` Markdown with the licence texts between fences.
    static func pieces(licence: String, notices: String) -> [LicencePiece] {
        (split(licence, isMarkdown: false) + split(notices, isMarkdown: true)).enumerated().map {
            LicencePiece(id: $0.offset, text: $0.element.text, heading: $0.element.heading)
        }
    }

    private static func split(_ text: String, isMarkdown: Bool) -> [(text: String, heading: Int?)] {
        let lines = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map { raw -> String in
            let line = raw.trimmingCharacters(in: .whitespaces)
            // a box drawn with stars
            return line.hasPrefix("*") && line.hasSuffix("*") ? line.trimmingCharacters(in: CharacterSet(charactersIn: "* ")) : line
        }
        var out: [(text: String, heading: Int?)] = []
        var block: [String] = []
        var inFence = false
        func flush() {
            if !block.isEmpty { out.append((flowing(block), nil)) }
            block = []
        }
        for (i, line) in lines.enumerated() {
            if isMarkdown, line.hasPrefix("```") {
                flush()
                inFence.toggle()
            } else if !line.contains(where: { $0.isLetter || $0.isNumber }) {
                flush()
            } else if !isMarkdown || inFence {
                block.append(line)
            } else if line.hasPrefix("#") {
                flush()
                out.append((words(line.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces)), line.prefix { $0 == "#" }.count))
            } else if line.hasPrefix("|") {
                flush()
                // the row above the line of dashes only names the columns
                if i + 1 < lines.count, lines[i + 1].hasPrefix("|--") { continue }
                out.append((words(line.split(separator: "|").map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: "\n")), nil))
            } else {
                if line.hasPrefix("- ") { flush() }
                block.append(words(line))
            }
        }
        flush()
        return out
    }

    private static let link = try! NSRegularExpression(pattern: #"\[([^\]]+)\]\(([^)]+)\)"#)

    /// Markdown's own signs would be read out.
    private static func words(_ line: String) -> String {
        link.stringByReplacingMatches(in: line, range: NSRange(line.startIndex..., in: line), withTemplate: "$1 ($2)")
            .replacingOccurrences(of: "`", with: "")
    }

    private static let item = try! NSRegularExpression(pattern: #"^([-*•]|\(?(\d{1,2}(\.\d{1,2})*|[a-z])[.)])\s"#)

    /// A paragraph without the line breaks that were made for a wide page: after a long line, or where the next word
    /// did not fit.
    private static func flowing(_ lines: [String]) -> String {
        let width = max(lines.map(\.count).max() ?? 0, 50)
        var out = lines[0]
        for (last, line) in zip(lines, lines.dropFirst()) {
            let isWrapped = last.count > 55 || last.count + 1 + line.prefix { $0 != " " }.count > width
            let isNew = ["Copyright (", "Copyright ©", "Copyright 1", "Copyright 2", "http"].contains(where: line.hasPrefix)
                || item.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil
            out += (isWrapped && !isNew ? " " : "\n") + line
        }
        return out
    }
}
