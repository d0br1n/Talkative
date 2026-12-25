import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initConfig, loadConfig, setT3 } from "../../src/config";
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
