import type { Counted } from "./unsealed-sound";

const RATE = 48_000;
/** A microphone that hears nothing sends two packets every 0.4 s, measured with LiveKit's library. */
const GAP_S = 0.6;

/**
 * Whether sound still comes from the phone. When it does not, the library makes some up: a little of the last sound,
 * and then silence. That silence is no pause of the owner's, but it would end their sentence, and the agent would act
 * on the half of it. It takes LiveKit many seconds to notice that a phone is gone.
 */
export class Line {
  private last: Counted | null = null;
  /** the clock when the last packet had come */
  private at = 0;
  /** What is heard now is made up. */
  dead = false;

  /** What the buffer of the track has counted, every tenth of a second or so. Null when that is not known: then nothing is held against it. */
  tell(now: Counted | null): void {
    const { last } = this;
    this.last = now;
    if (!now || !last || now.packets !== last.packets || now.given < last.given) this.at = now?.given ?? 0;
    this.dead = !!now && now.given - this.at > GAP_S * RATE;
  }
}
