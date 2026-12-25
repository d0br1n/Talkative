import { createCipheriv, createDecipheriv, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

// The few building blocks the relay's envelope and pairing are made of. The iPhone has the same ones in CryptoKit.

/** Every key's label starts with this, so that no key made for one use is ever the key of another. */
const LABEL = "talkative/2 ";
const TAG = 16;

/** HKDF-SHA256, 32 bytes. What the key is bound to follows its label. */
export function derive(key: Uint8Array, label: string, o: { salt?: Uint8Array; bind?: Uint8Array[] } = {}): Buffer {
  const info = Buffer.concat([Buffer.from(LABEL + label), ...(o.bind ?? [])]);
  return Buffer.from(hkdfSync("sha256", key, o.salt ?? new Uint8Array(0), info, 32));
}

/** HMAC-SHA256, 32 bytes. */
export const mac = (key: Uint8Array, body: Uint8Array): Buffer => createHmac("sha256", key).update(body).digest();

/** Compare without telling, by the time it takes, how much was right. */
export const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b);

const iv = (counter: bigint): Buffer => {
  const b = Buffer.alloc(12);
  b.writeBigUInt64BE(counter, 4);
  return b;
};

/** AES-256-GCM: the text and then its tag. A key must never see the same counter twice. */
export function lock(key: Uint8Array, counter: bigint, aad: Uint8Array, text: Uint8Array): Buffer {
  const c = createCipheriv("aes-256-gcm", key, iv(counter), { authTagLength: TAG }).setAAD(aad);
  return Buffer.concat([c.update(text), c.final(), c.getAuthTag()]);
}

/** Null when anything about it is not as it was locked. */
export function unlock(key: Uint8Array, counter: bigint, aad: Uint8Array, box: Uint8Array): Buffer | null {
  if (box.length < TAG) return null;
  const d = createDecipheriv("aes-256-gcm", key, iv(counter), { authTagLength: TAG }).setAAD(aad);
  d.setAuthTag(box.subarray(box.length - TAG));
  try {
    return Buffer.concat([d.update(box.subarray(0, box.length - TAG)), d.final()]);
  } catch {
    return null;
  }
}
