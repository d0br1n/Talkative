/** The version of the link. The app refuses one it does not know. */
export const PAIR_LINK_VERSION = 1;
export const DEFAULT_PAIR_PORT = 7890;

/**
 * What the QR code holds: where the voice side is, and its one-time code. Never the room token or the link
 * secret. `ios/TalkativeCore/Sources/TalkativeCore/PairLink.swift` reads it; both are tested on the same samples.
 */
export function pairLink(o: { host: string; port: number; code: string }): string {
  const address = o.port === DEFAULT_PAIR_PORT ? o.host : `${o.host}:${o.port}`;
  return `talkative://pair?v=${PAIR_LINK_VERSION}&a=${encodeURIComponent(address).replace("%3A", ":")}&c=${o.code.trim().split(/\s+/).join("-")}`;
}
