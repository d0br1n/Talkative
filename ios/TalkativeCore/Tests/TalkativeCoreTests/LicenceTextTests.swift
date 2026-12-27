import XCTest
@testable import TalkativeCore

final class LicenceTextTests: XCTestCase {
    private func texts(_ notices: String) -> [String] { LicenceText.pieces(licence: "", notices: notices).map(\.text) }

    func testAPlainLicenceIsCutAtItsEmptyLines() {
        let p = LicenceText.pieces(licence: "   A LICENCE\n   Version 3\n\n# is no heading here\n\n- nor is | this | a table\n", notices: "")
        XCTAssertEqual(p.map(\.text), ["A LICENCE\nVersion 3", "# is no heading here", "- nor is | this | a table"])
        XCTAssertEqual(p.map(\.heading), [nil, nil, nil])
    }

    func testTheNoticesFollowTheLicenceAndEveryPieceHasItsOwnId() {
        let p = LicenceText.pieces(licence: "One\n\nTwo", notices: "# Notices\n\nThree")
        XCTAssertEqual(p.map(\.text), ["One", "Two", "Notices", "Three"])
        XCTAssertEqual(p.map(\.id), [0, 1, 2, 3])
    }

    func testHeadingsByLevel() {
        let p = LicenceText.pieces(licence: "", notices: "# Notices\n## WebRTC (BSD)\ntext\n### MIT")
        XCTAssertEqual(p.map(\.text), ["Notices", "WebRTC (BSD)", "text", "MIT"])
        XCTAssertEqual(p.map(\.heading), [1, 2, nil, 3])
    }

    func testAFencedTextLosesItsFencesAndKeepsItsOwnSigns() {
        let p = LicenceText.pieces(licence: "", notices: "Its text:\n```text\n## 1. Terms\n\n`a` [b](c)\n```\n## Next")
        XCTAssertEqual(p.map(\.text), ["Its text:", "## 1. Terms", "`a` [b](c)", "Next"])
        XCTAssertEqual(p.map(\.heading), [nil, nil, nil, 2])
    }

    func testATableIsReadRowByRow() {
        XCTAssertEqual(texts("Parts:\n| What | Licence |\n|---|---|\n| WebRTC | BSD |\n| Opus | BSD |"), ["Parts:", "WebRTC\nBSD", "Opus\nBSD"])
    }

    func testListItemsStandAlone() {
        XCTAssertEqual(texts("Parts:\n- one\n- two"), ["Parts:", "- one", "- two"])
    }

    func testLinksAndCodeAreReadAsWords() {
        XCTAssertEqual(texts("From [a/b](https://x.y/a) in `c.ts`."), ["From a/b (https://x.y/a) in c.ts."])
    }

    func testLinesOfSignsAreLeftOut() {
        XCTAssertEqual(texts("```text\nTitle\n=====\nText\n\n----------\n```"), ["Title", "Text"])
        XCTAssertEqual(texts("```text\n********\n*      *\n*  No  *\n*  warranty.  *\n********\n```"), ["No\nwarranty."])
    }

    func testAWrappedParagraphFlowsAgain() {
        XCTAssertEqual(texts("""
            Permission is hereby granted, free of charge, to any person obtaining a copy
            of this software and associated documentation files (the "Software"), to deal
            in the Software.
            """), ["Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the \"Software\"), to deal in the Software."])
        XCTAssertEqual(texts("""
            The Corresponding Source need not include anything that users
            can regenerate automatically from other parts of the Corresponding Source.
            """), ["The Corresponding Source need not include anything that users can regenerate automatically from other parts of the Corresponding Source."])
    }

    func testShortLinesItemsAndCopyrightLinesStay() {
        let t = """
            Copyright 2019-2021, One LLC (Original Author)
            Copyright 2019-2025, Two Inc.

            are met:
            1. Redistributions of source code must retain the above copyright
               notice.
            (b) this copyright notice appears in associated documentation of it
            * Neither the name

            You may obtain a copy of the License at the address that follows here
            http://www.apache.org/licenses/
            """
        XCTAssertEqual(texts(t), [
            "Copyright 2019-2021, One LLC (Original Author)\nCopyright 2019-2025, Two Inc.",
            "are met:\n1. Redistributions of source code must retain the above copyright notice.\n(b) this copyright notice appears in associated documentation of it\n* Neither the name",
            "You may obtain a copy of the License at the address that follows here\nhttp://www.apache.org/licenses/",
        ])
    }

    func testLinesFromWindows() {
        XCTAssertEqual(texts("One\r\n\r\nTwo"), ["One", "Two"])
    }

    func testReadsBothFilesOrNothing() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        try "The licence".write(to: dir.appendingPathComponent("LICENSE"), atomically: true, encoding: .utf8)
        XCTAssertNil(LicenceText.read(in: dir))
        try "# Notices".write(to: dir.appendingPathComponent("THIRD_PARTY_NOTICES.md"), atomically: true, encoding: .utf8)
        XCTAssertEqual(LicenceText.read(in: dir)?.map(\.text), ["The licence", "Notices"])
    }
}
