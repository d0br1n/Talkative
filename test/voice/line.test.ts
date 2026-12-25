import { expect, test } from "bun:test";
import { Line } from "../../src/voice/line";

/** How many packets come in each tenth of a second. Gives those in which the line was dead at the end. */
function dead(packets: number[], line = new Line()): number[] {
  const c = { given: 9_000, played: 0, waited: 0, packets: 40 };
  line.tell({ ...c });
  return packets.flatMap((n, i) => {
    c.given += 4_800;
    c.packets += n;
    line.tell({ ...c });
    return line.dead ? [i] : [];
  });
}

test("a phone that is gone is noticed long before a pause would end the sentence, and one that is silent is not taken for it", () => {
  // as measured: somebody speaks, is silent, and the phone is killed
  const [speech, silence] = [[5, 5, 6, 5], [0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 1, 1, 0, 0, 0, 2]];
  expect(dead([...speech, ...silence])).toEqual([]);
  expect(dead([...speech, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toEqual([10, 11, 12]);
  // one lost on the way
  expect(dead([5, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 2])).toEqual([7]);
});

test("what is not known is not held against it", () => {
  const line = new Line();
  line.tell(null);
  expect(line.dead).toBe(false);
  dead([0, 0, 0, 0, 0, 0, 0, 0], line);
  expect(line.dead).toBe(true);
  line.tell(null);
  expect(line.dead).toBe(false);
});
