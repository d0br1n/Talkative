import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initConfig, loadConfig, setT3, setTerminals } from "../../src/config";
import { openConnector, readSaved, setupT3 } from "../../src/t3/setup";
import { until } from "../agent/helpers";
import { FakeT3 } from "./fake-t3";

const before = process.env.TALKATIVE_HOME;
let home = "";
let t3: FakeT3;
beforeEach(() => {
  home = process.env.TALKATIVE_HOME = mkdtempSync(join(tmpdir(), "talkative-t3-"));
  t3 = new FakeT3();
  spyOn(console, "log").mockImplementation(() => {});
  initConfig({ bind: "127.0.0.1", project: "/p" });
});
afterEach(() => {
  t3.stop();
  if (before === undefined) delete process.env.TALKATIVE_HOME;
  else process.env.TALKATIVE_HOME = before;
});

test("a token that works is kept for the owner alone, outside the config", async () => {
  expect(await setupT3(["--url", `${t3.url}/`], async () => "good\n")).toBe(0);
  expect(loadConfig().agent.t3).toEqual({ url: t3.url, mode: "auto-accept-edits" });
  expect(readFileSync(join(home, "t3-token"), "utf8")).toBe("good\n");
  expect(statSync(join(home, "t3-token")).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(home, "config.json"), "utf8")).not.toContain("good");
});

test("a token T3 Code refuses, or none, changes nothing", async () => {
  await expect(setupT3(["--url", t3.url], async () => "bad")).rejects.toThrow("refused the token");
  await expect(setupT3(["--url", t3.url], async () => "")).rejects.toThrow("standard input");
  await expect(setupT3(["--url", t3.url, "--mode", "yolo"], async () => "good")).rejects.toThrow("--mode");
  expect(loadConfig().agent.t3).toBeUndefined();
  expect(existsSync(join(home, "t3-token"))).toBe(false);
});

test("--off goes back to the Claude coordinator and forgets the token", async () => {
  await setupT3(["--url", t3.url], async () => "good");
  await setupT3(["--off"]);
  expect(loadConfig().agent.t3).toBeUndefined();
  expect(existsSync(join(home, "t3-token"))).toBe(false);
});

test("--off says what the phone talks to from then on", async () => {
  const said = spyOn(console, "log").mockImplementation(() => {});
  await setupT3(["--off"]);
  expect(said.mock.lastCall![0]).toStartWith("the agent side runs its own Claude again. Restart `agent`.");
  setTerminals(true);
  await setupT3(["--off"]);
  expect(said.mock.lastCall![0]).toStartWith("the phone talks to the sessions in terminals only. Restart `agent`.");
});

test("the connector starts without a usable token and says T3 Code refuses it, but never for another network", async () => {
  const out: any[] = [];
  const o = { tokenPath: join(home, "tok"), statePath: join(home, "state"), livePath: join(home, "live.json"), emit: (m: any) => out.push(m) };
  spyOn(console, "error").mockImplementation(() => {});
  const s = { url: t3.url, mode: "auto" as const };
  const c = openConnector({ t3: s }, o);
  c.start();
  await until(() => out.some((m) => m.state === "refused" && m.detail.includes("no T3 Code token")));
  // one given later is picked up without a restart, unless others can read it
  writeFileSync(o.tokenPath, "good", { mode: 0o644 });
  await Bun.sleep(600);
  expect(out.at(-1).state).toBe("refused");
  chmodSync(o.tokenPath, 0o600);
  await until(() => out.some((m) => m.state === "ready"));
  c.stop();
  expect(() => openConnector({ t3: { ...s, url: "http://10.0.0.1" } }, o)).toThrow("plain http");
});

test("with a full disk the saved focus still counts, and sessions can be switched", async () => {
  const thread = (id: string) => ({ id, projectId: "p", title: id, modelSelection: { instanceId: "claudeAgent", model: "m" }, status: "completed", activityRunStatus: null, updatedAt: new Date().toISOString() });
  t3.first["orchestration.subscribeShell"] = () => ({ kind: "snapshot", snapshot: { projects: [{ id: "p", title: "shop" }], threads: [thread("billing"), thread("search")] } });
  writeFileSync(join(home, "tok"), "good", { mode: 0o600 });
  // a folder that takes no file stands in for the disk
  const full = join(home, "full");
  mkdirSync(full);
  writeFileSync(join(full, "state"), '{"focus":"billing","followed":["billing"]}');
  chmodSync(full, 0o500);
  const errors = spyOn(console, "error").mockImplementation(() => {});
  errors.mockClear();
  const out: any[] = [];
  const focus = () => out.findLast((m) => m.t === "sessions")?.focus;
  const c = openConnector({ t3: { url: t3.url, mode: "auto" } }, { tokenPath: join(home, "tok"), statePath: join(full, "state"), livePath: join(home, "live.json"), emit: (m) => out.push(m) });
  try {
    c.start();
    c.resend(); // a voice is there
    await until(() => focus() === "billing", 1000);
    expect(out.findLast((m) => m.t === "agent").state).toBe("ready");
    await until(() => t3.sent("orchestration.subscribeThread").length === 1, 1000);
    c.focus("search");
    expect(focus()).toBe("search");
    await until(() => t3.sent("orchestration.subscribeThread").length === 2, 1000);
    expect(errors.mock.calls.flat().join("\n")).toContain("agent: could not save which session has the focus: ");
  } finally {
    c.stop();
    chmodSync(full, 0o700);
  }
});

test("after a restart the agent's turns have ids of their own: the phone writes into the reply it knows by that id", async () => {
  const thread = { id: "billing", projectId: "p", title: "Billing", modelSelection: { instanceId: "claudeAgent", model: "m" }, status: "running", activityRunStatus: "running", updatedAt: new Date().toISOString() };
  t3.first["orchestration.subscribeShell"] = () => ({ kind: "snapshot", snapshot: { projects: [{ id: "p", title: "shop" }], threads: [thread] } });
  writeFileSync(join(home, "tok"), "good", { mode: 0o600 });
  writeFileSync(join(home, "state"), '{"focus":"billing","followed":["billing"]}');
  const ids: string[] = [];
  for (const n of [1, 2]) {
    const c = openConnector({ t3: { url: t3.url, mode: "auto" } }, {
      tokenPath: join(home, "tok"), statePath: join(home, "state"), livePath: join(home, "live.json"),
      emit: (m) => { if (m.t === "delta") ids.push(m.turnId); },
    });
    c.start();
    c.resend(); // a voice is there
    await until(() => t3.sent("orchestration.subscribeThread").length === n);
    t3.push("orchestration.subscribeThread", { kind: "event", event: { type: "message.updated", payload: { id: `m${n}`, role: "assistant", runId: "r", text: "Done.", streaming: false } } });
    await until(() => ids.length === n);
    c.stop();
  }
  expect(ids[0]).toMatch(/^agent-.+-1$/);
  expect(ids[1]).toMatch(/^agent-.+-1$/);
  expect(ids[1]).not.toBe(ids[0]);
});

test("a broken state file is a fresh start, and a bad config is refused", () => {
  writeFileSync(join(home, "state"), "{oops");
  expect(readSaved(join(home, "state"))).toEqual({ focus: null, followed: [] });
  writeFileSync(join(home, "state"), '{"focus":5,"followed":["a",3]}');
  expect(readSaved(join(home, "state"))).toEqual({ focus: null, followed: ["a"] });
  // nothing on disk lets an agent act unasked
  writeFileSync(join(home, "state"), '{"focus":"a","followed":[],"asks":{"a":"approval-required","b":"auto","c":"full-access","d":5}}');
  expect(readSaved(join(home, "state"))).toEqual({ focus: "a", followed: [], asks: { a: "approval-required" } });
  setT3({ url: "http://localhost:1", mode: "yolo" as any });
  expect(() => loadConfig()).toThrow("agent.t3.mode");
});
