import CryptoKit
import Foundation

/// The few building blocks the relay's envelope and pairing are made of. `src/shared/crypto.ts` has the same ones.
enum Sealing {
    /// HKDF-SHA256, 32 bytes. What the key is bound to follows its label. Every label starts the same, so that no
    /// key made for one use is ever the key of another.
    static func derive(_ key: Data, _ label: String, salt: Data = Data(), bind: [Data] = []) -> Data {
        let info = bind.reduce(Data("talkative/2 \(label)".utf8), +)
        return HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: key), salt: salt, info: info, outputByteCount: 32)
            .withUnsafeBytes { Data($0) }
    }

    /// HMAC-SHA256, 32 bytes.
    static func mac(_ key: Data, _ body: Data) -> Data {
        Data(HMAC<SHA256>.authenticationCode(for: body, using: SymmetricKey(data: key)))
    }

    /// Compares without telling, by the time it takes, how much was right.
    static func same(_ a: Data, _ b: Data) -> Bool {
        a.count == b.count && zip(a, b).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
    }

    /// AES-256-GCM: the text and then its tag. A key must never see the same counter twice.
    static func lock(_ key: Data, counter: UInt64, aad: Data, _ text: Data) -> Data? {
        guard let nonce = nonce(counter),
              let box = try? AES.GCM.seal(text, using: SymmetricKey(data: key), nonce: nonce, authenticating: aad) else { return nil }
        return box.ciphertext + box.tag
    }

    /// Nil when anything about it is not as it was locked.
    static func unlock(_ key: Data, counter: UInt64, aad: Data, _ box: Data) -> Data? {
        guard box.count >= tagBytes, let nonce = nonce(counter),
              let sealed = try? AES.GCM.SealedBox(nonce: nonce, ciphertext: box.dropLast(tagBytes), tag: box.suffix(tagBytes)) else { return nil }
        return try? AES.GCM.open(sealed, using: SymmetricKey(data: key), authenticating: aad)
    }

    static func random(_ count: Int) -> Data {
        SymmetricKey(size: SymmetricKeySize(bitCount: count * 8)).withUnsafeBytes { Data($0) }
    }

    /// Big-endian, as every number in a packet.
    static func bytes(_ n: UInt64) -> Data {
        withUnsafeBytes(of: n.bigEndian) { Data($0) }
    }

    private static let tagBytes = 16

    private static func nonce(_ counter: UInt64) -> AES.GCM.Nonce? {
        try? AES.GCM.Nonce(data: Data(count: 4) + bytes(counter))
    }
}
