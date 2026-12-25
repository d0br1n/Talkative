import { describe, expect, test } from "bun:test";
import { PendingApprovals } from "../../src/voice/approvals.js";
import { FakePhone } from "./harness.js";

const DAY = 86_400_000;
const T3 = { t: "approval", id: "a", tool: "Run", summary: "Run: git push", detail: "{}", session: "Fix login", waits: true } as const;
const CARD = { t: "approval", id: "a", tool: "Run", summary: "Run: git push", detail: "{}", session: "Fix login" } as const;

function pending(protocol: number) {
  const phone = new FakePhone();
  const o = { clock: 0, protocol };
  const approvals = new PendingApprovals({ phone, now: () => o.clock, timeoutMs: 1000, protocol: () => o.protocol });
  return { o, phone, approvals };
}

describe("an approval that waits", () => {
  test("has no deadline on a protocol 2 phone, and never times out", () => {
    const { o, phone, approvals } = pending(2);
    approvals.add(T3);
    expect(phone.got).toEqual([CARD]);
    expect("expiresAt" in phone.got[0]!).toBe(false);
    o.clock = 10 * DAY;
    expect(approvals.has("a")).toBe(true);
    expect(phone.of("approvalDone")).toEqual([]);
  });
  test("is 24 hours away on a protocol 1 phone, counted from each time it is shown", () => {
    const { o, phone, approvals } = pending(1);
    approvals.add(T3);
    expect(phone.got).toEqual([{ ...CARD, expiresAt: DAY }]);
    o.clock = 3 * DAY;
    approvals.resend();
    expect(phone.got.at(-1)).toEqual({ ...CARD, expiresAt: 4 * DAY });
    o.protocol = 2;
    approvals.resend();
    expect("expiresAt" in phone.got.at(-1)!).toBe(false);
  });
  test("its end is confirmed aloud only when the owner answered it here", () => {
    const { approvals } = pending(2);
    approvals.add(T3);
    expect(approvals.done("a")).toBe("elsewhere");
    approvals.add(T3);
    approvals.answered("a");
    expect(approvals.done("a")).toBe("here");
    expect(approvals.done("a")).toBeNull();
    // the agent side shows it again: the answer did not arrive
    approvals.add(T3);
    approvals.answered("a");
    approvals.add(T3);
    expect(approvals.done("a")).toBe("elsewhere");
  });
});

test("one with a deadline still ends at it, whatever the protocol", () => {
  const { o, phone, approvals } = pending(2);
  const { session: _, waits: __, ...plain } = T3;
  approvals.add(plain);
  expect(phone.got).toEqual([{ ...plain, expiresAt: 1000 }]);
  o.clock = 1000;
  expect(approvals.size).toBe(0);
  expect(phone.of("approvalDone")).toEqual([{ t: "approvalDone", id: "a", allow: false, by: "timeout" }]);
});
