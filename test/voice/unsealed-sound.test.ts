import { expect, test } from "bun:test";
import { UnsealedSound, type Counted } from "../../src/voice/unsealed-sound";

const TENTH = 4_800;

/**
 * A track, a tenth of a second at a time. `waits`: how long what is played in each had waited, in seconds, or null for
 * a gap. Gives which of them were heard.
 */
async function heard(waits: (number | null)[], change: (c: Counted, i: number) => Counted | null = (c) => c): Promise<number[]> {
  const out: number[] = [];
  const sound = new UnsealedSound((f) => out.push(f[0]!));
  const c: Counted = { given: 7_000, played: 100, waited: 3, packets: 0 };
  await sound.look(async () => ({ ...c }));
  for (const [i, wait] of waits.entries()) {
    sound.add(Int16Array.of(i));
    c.given += TENTH;
    if (wait !== null) {
      c.played += TENTH;
      c.waited += wait * TENTH;
    }
    await sound.look(async () => change({ ...c }, i));
  }
  return out;
}
const from = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);

test("the phone's sound is heard, half a second after its decryption is there", async () => {
  // in the first tenth nothing can be told yet from a wait of 0.03
  expect(await heard(Array(20).fill(0.03))).toEqual(from(5, 20));
  // the numbers of a real phone, seen on this computer
  expect(await heard([0.01, 0.01, 0.022, 0.038, 0.045, 0.047, 0.045, 0.032, 0.03, 0.03])).toEqual(from(4, 10));
  // on a poor line, a little later
  expect(await heard(Array(30).fill(0.41))).toEqual(from(20, 30));
  // when it is muted nothing comes out of the buffer
  expect(await heard([...Array(10).fill(0.03), null, null, null, ...Array(5).fill(0.03)])).toEqual(from(5, 18));
});

test("what came before the decryption is not heard, however much there is", async () => {
  const early = (n: number) => from(0, n).map((i) => (i + 1) / 10);
  expect(await heard(early(300))).toEqual([]);
  // the last of it is heard on after it has left the buffer
  expect(await heard([...early(3), null, null, null, null, null])).toEqual([7]);
  // then the phone itself goes on: the relay sends its sound too
  expect(await heard([...early(20), ...Array(10).fill(0.03)])).toEqual(from(24, 30));
  // sound that was put into the buffer for later, in the middle of the phone's own
  const later = Array(60).fill(0.03);
  later[40] = 4.1;
  expect(await heard(later)).toEqual([...from(5, 40), ...from(45, 60)]);
  // and half of a tenth
  later[40] = 2.1;
  expect(await heard(later)).toEqual([...from(5, 40), ...from(45, 60)]);
});

test("without an answer nothing is heard, and it begins anew", async () => {
  const fine = Array(20).fill(0.03);
  expect(await heard(fine, () => null)).toEqual([]);
  expect(await heard(fine, (c, i) => (i === 10 ? null : c))).toEqual([...from(5, 10), ...from(17, 20)]);
  expect(await heard(fine, () => { throw new Error("no"); })).toEqual([]);
  // a buffer that began anew: another track, or another version of the library
  expect(await heard(fine, (c, i) => (i >= 10 ? { given: c.given - 40_000, played: c.played - 40_000, waited: 0, packets: 0 } : c))).toEqual([...from(5, 10), ...from(15, 20)]);
  expect(await heard(fine, (c) => ({ ...c, waited: NaN }))).toEqual([]);
});

test("sound that comes while the question is under way waits for the next one", async () => {
  const out: number[] = [];
  const sound = new UnsealedSound((f) => out.push(f[0]!));
  let given = 0;
  const look = (during = () => {}) => sound.look(async () => {
    during();
    given += TENTH;
    return { given, played: given, waited: given * 0.03, packets: 0 };
  });
  for (let i = 0; i < 10; i++) await look();
  sound.add(Int16Array.of(1));
  await look(() => sound.add(Int16Array.of(2)));
  expect(out).toEqual([1]);
  await look();
  expect(out).toEqual([1, 2]);
});
