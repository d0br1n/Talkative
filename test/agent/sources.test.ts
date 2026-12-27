import { expect, spyOn, test } from "bun:test";
import { Sources } from "../../src/agent/sources";
import type { Client, ClientEvents } from "../../src/t3/connector";

test("a token T3 Code refuses is told once, and the log says how to give it a new one", () => {
  let t3!: ClientEvents;
  const notices: string[] = [];
  const log = spyOn(console, "error").mockImplementation(() => {});
  log.mockClear();
  try {
    const none = {} as Client;
    new Sources({ onUp() {}, onDown() {}, onConfig() {}, onShell() {}, onNotice: (text) => notices.push(text) }, { t3: (e) => ((t3 = e), none), live: () => none });
    t3.onDown("unreachable", "T3 Code does not answer");
    t3.onDown("refused", "T3 Code refused the token");
    t3.onDown("refused", "T3 Code refused the token");
    expect(log.mock.calls.flat()).toEqual([
      "agent: T3 Code does not answer",
      "agent: T3 Code refused the token",
      "agent: issue a new token and give it to `bun src/main.ts t3` (deploy/README.md)",
    ]);
    expect(notices).toEqual(["I can't reach T3 Code.", "T3 Code won't let me in."]);
  } finally {
    log.mockRestore();
  }
});
