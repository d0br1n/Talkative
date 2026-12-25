// By a relay: keeps from the ear what reached this computer before its decryption was in place.
//
// The library attaches the decryption to a track a moment after the track has come. What arrives before that goes into
// the library's buffer as it is, and is played from there later, by which time everything looks encrypted. A relay that
// sends a few seconds of plain speech in that moment would be heard, and the agent does what it hears. So it is not
// enough to look at the track, nor to wait a little: the buffer can be full, or hold sound for much later.
//
// But the buffer counts how long what it plays has waited in it. Whatever came before the decryption has waited for as
// long as that has been there, and the phone's own sound for some hundredths of a second.

/** What the library's buffer has counted for one track since it began, all by the same clock: the sound it has given out. */
export interface Counted {
  /** samples given out, those made up for a gap too. This is the clock. */
  given: number;
  /** samples that came out of the buffer */
  played: number;
  /** how long each of those had waited in it, in seconds, added up */
  waited: number;
  /** packets that have come */
  packets: number;
}

const RATE = 48_000;
/** Longer than this no sound waits on a line that one can talk over. */
const LONGEST_S = 1;
/** Of the time the decryption has been there. Some of what is played may be the phone's own, which has not waited. */
const SHARE = 0.25;
/** The last sound is heard for a while after it has left the buffer: one packet can be 120 ms long, and gaps are filled with it. */
const AFTER_S = 0.5;
/** As much sound as the library gives in some seconds. More than that waits only when it no longer answers. */
const MOST = 500;

export class UnsealedSound {
  private first: Counted | null = null;
  private last: Counted | null = null;
  /** the clock when something was last played that may be from before */
  private badAt = 0;
  private kept: Int16Array[] = [];

  /** `pass` gets the sound that is the phone's own, a little later than it came. */
  constructor(private readonly pass: (frame: Int16Array) => void) {}

  add(frame: Int16Array): void {
    this.kept.push(frame);
    if (this.kept.length > MOST) this.kept.shift();
  }

  /**
   * To be called every tenth of a second or so. `count` gives what the buffer has counted by now, or null when the
   * track is not being decrypted. Then nothing passes, and it begins anew, as when `count` fails.
   */
  async look(count: () => Promise<Counted | null>): Promise<boolean> {
    // only what has come before the question is in the answer
    const frames = this.kept;
    this.kept = [];
    const now = await count().catch(() => null);
    const before = this.last;
    this.last = now;
    if (!now || !before || !this.first || now.given < before.given || now.played < before.played) {
      this.first = now;
      this.badAt = now?.given ?? 0;
      return !!now;
    }
    const played = now.played - before.played;
    const waited = played ? (now.waited - before.waited) / played : 0;
    const there = (now.given - this.first.given) / RATE;
    // not `waited > ...`: what is not a number is not fine
    const fine = waited <= Math.min(LONGEST_S, there * SHARE);
    if (!fine) this.badAt = now.given;
    if (now.given - this.badAt >= AFTER_S * RATE) for (const f of frames) this.pass(f);
    return true;
  }
}
