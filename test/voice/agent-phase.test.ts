import { describe, expect, test } from "bun:test";
import { AgentPhase } from "../../src/voice/agent-phase.js";
import { LINES } from "../../src/voice/lines.js";

test("two asked restarts in one window do not silence a later crash restart", () => {
  const p = new AgentPhase();
  p.linkUp("first");
  p.update("ready");
  p.askedRestart();
  expect(p.update("restarting").line).toBeNull();
  p.askedRestart();
  expect(p.update("restarting").line).toBeNull();
  p.update("ready");
  expect(p.update("restarting").line).toBe(LINES.restarting);
});

describe("T3 Code out of reach", () => {
  const up = () => {
    const p = new AgentPhase();
    p.linkUp("first");
    return p;
  };

  test("each state has its line, said once per change, and T3 Code is back once", () => {
    const p = up();
    expect(p.update("ready").line).toBeNull();
    expect(p.update("unreachable", "connection refused")).toEqual({ line: LINES.t3Unreachable, report: "connection refused" });
    expect(p.update("unreachable", "connection refused")).toEqual({ line: null, report: null });
    expect(p.update("refused").line).toBe(LINES.t3Refused);
    expect(p.update("unsupported").line).toBe(LINES.t3Unsupported);
    expect(p.update("ready").line).toBe(LINES.t3Back);
    expect(p.update("ready").line).toBeNull();
  });
  test("a starting in between does not hide the recovery", () => {
    const p = up();
    p.update("unreachable");
    p.update("starting");
    expect(p.update("ready").line).toBe(LINES.t3Back);
  });
  test("after a link drop, T3 Code out of reach is said again, and its return is T3 Code's", () => {
    const p = up();
    p.update("ready");
    p.linkDown();
    p.linkUp("drop");
    expect(p.update("unreachable").line).toBe(LINES.t3Unreachable);
    expect(p.update("ready").line).toBe(LINES.t3Back);
  });
  test("why the agent cannot take words", () => {
    const p = up();
    p.update("ready");
    expect(p.down).toBeNull();
    p.update("crashed");
    expect(p.down).toBe(LINES.notConnected);
    p.update("refused");
    expect(p.down).toBe(LINES.t3Refused);
  });
});
