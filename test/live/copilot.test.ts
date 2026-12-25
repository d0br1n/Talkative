// What the check against the real Copilot (test/harness/copilot.ts) does not reach: rare moments, with a Copilot that does what a test says.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import talkative, { type Copilot, type CopilotEvent } from "../../plugins/talkative/copilot/session";
import { NOTE } from "../../src/t3/style";
import { agentSide, cleanUp, cleanups, scratch, until } from "./helpers";

afterEach(cleanUp);

const PLUGIN = join(import.meta.dir, "..", "..", "plugins", "talkative");
const ID = "live-copilot-7";

interface Setup { canvases?: boolean; clientName?: string; alreadyInUse?: boolean; name?: string; refuses?: string; counts?: boolean }

async function fakeCopilot(o: Setup = {}) {
  let on: (e: CopilotEvent) => void = () => {};
  const sent: { prompt: string; clientTurnId: string }[] = [];
  const answers: any[] = [];
  const withdrawn: string[] = [];
  let aborts = 0;
  const copilot: Copilot = {
    sessionId: "7", capabilities: { ui: { canvases: o.canvases ?? true } },
    on: (handler) => (on = handler),
    send: async (m) => {
      if (o.refuses) throw new Error(o.refuses);
      sent.push(m);
      return `m-${m.clientTurnId}`;
    },
    abort: async () => void aborts++,
    rpc: {
      metadata: { snapshot: async () => ({ clientName: o.clientName ?? "github/cli", alreadyInUse: o.alreadyInUse ?? false, workingDirectory: "/nowhere/shop", selectedModel: "scripted", workspace: { name: o.name } }) },
      permissions: {
        getMode: async () => ({ mode: "manual" }),
        handlePendingPermissionRequest: async (a) => (answers.push(a), { success: o.counts ?? true }),
      },
      ui: { handlePendingElicitation: async (a) => (answers.push(a), { success: o.counts ?? true }) },
      queue: { withdrawMessage: async (m) => withdrawn.push(m.messageId) },
      tasks: { list: async () => ({ tasks: [] }) },
    },
  };
  const leave = await talkative(async () => copilot);
  // or it would find the next test's agent side
  cleanups.push(() => void leave(true));
  const emit = (type: string, data: object = {}, agentId?: string) => on({ type, data, agentId });
  return {
    emit, sent, answers, withdrawn, leave, aborts: () => aborts,
    begins: (clientTurnId: string) => emit("user.message", { clientTurnId }),
    replies: (content: string) => emit("assistant.message", { messageId: content, content }),
    asks: (data: object) => emit("permission.requested", { requestId: "p-1", permissionRequest: { kind: "shell", fullCommandText: "make", intention: "Build" }, ...data }),
  };
}

async function linked(o?: Setup) {
  const a = agentSide(scratch());
  const copilot = await fakeCopilot(o);
  await a.focused(ID);
  const say = async (id: string, text: string) => {
    a.c.turn(id, text, "normal", ID);
    await until(() => copilot.sent.some((s) => s.prompt.startsWith(text)));
    return copilot.sent.find((s) => s.prompt.startsWith(text))!.clientTurnId;
  };
  return { a, copilot, say };
}

test("only a session somebody sits at is linked", async () => {
  const a = agentSide(scratch());
  for (const o of [{ canvases: false }, { clientName: "github/acp" }]) await fakeCopilot(o);
  process.env.TALKATIVE_LIVE = "off";
  await fakeCopilot();
  delete process.env.TALKATIVE_LIVE;
  await Bun.sleep(60);
  expect(a.last("sessions")?.sessions ?? []).toEqual([]);
});

test("a session that another terminal has open is that one's until something happens here", async () => {
  const { a, copilot: first } = await linked();
  const second = await fakeCopilot({ alreadyInUse: true });
  first.emit("user.message", {});
  first.replies("Here.");
  first.emit("assistant.idle");
  await until(() => a.all("turnEnd").length === 1);
  second.emit("user.message", {});
  second.replies("There.");
  second.emit("assistant.idle");
  await until(() => a.all("turnEnd").length === 2);
  expect(a.text(a.last("turnEnd").turnId)).toBe("There.");
  a.c.turn("o-1", "hello", "normal", ID);
  await until(() => second.sent.length === 1);
  expect(first.sent).toEqual([]);
});

test("Copilot finds the extension, and its Node can load it: types dropped, no build", () => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, ".github/plugin/plugin.json"), "utf8"));
  // the folder's name is what the owner is asked about: `plugin:talkative:talkative`
  expect(existsSync(join(PLUGIN, manifest.extensions, "talkative", "extension.mjs"))).toBe(true);
  const files = ["bridge/core.ts", "bridge/node.ts", "copilot/session.ts"].map((f) => join(PLUGIN, f));
  for (const f of files) for (const [, path] of readFileSync(f, "utf8").matchAll(/ from "(\.[^"]+)"/g)) expect(path).toEndWith(".ts");
  const tsc = Bun.spawnSync([process.execPath, "x", "tsc", "--noEmit", "--ignoreConfig", "--erasableSyntaxOnly", "--verbatimModuleSyntax", "--allowImportingTsExtensions", "--strict",
    "--skipLibCheck", "--target", "esnext", "--module", "esnext", "--moduleResolution", "bundler", "--types", "bun", ...files], { cwd: join(PLUGIN, "..", "..") });
  expect([`${tsc.stdout}${tsc.stderr}`, tsc.exitCode]).toEqual(["", 0]);
}, 20_000);

test("a session is named by what the owner said, without the note that comes with it", async () => {
  const { a, copilot } = await linked({ name: `fix the login ${NOTE} and your reply is read aloud.]` });
  expect(a.last("sessions").sessions[0]!.title).toBe("fix the login");
  copilot.emit("session.title_changed", { title: `now the logout ${NOTE} and` });
  await until(() => a.last("sessions").sessions[0]!.title === "now the logout");
});

test("words that are taken back while Copilot takes them are not acted on", async () => {
  const { a, copilot, say } = await linked();
  const id = await say("o-1", "delete it all");
  a.c.interrupt();
  await until(() => copilot.withdrawn.length === 1);
  await until(() => !!a.ended("o-1"));
  // too late
  copilot.begins(id);
  copilot.emit("assistant.turn_start");
  copilot.replies("Deleting.");
  expect(copilot.aborts()).toBe(1);
  copilot.emit("assistant.idle", { aborted: true });
  const next = await say("o-2", "hello");
  copilot.begins(next);
  copilot.replies("Hello.");
  copilot.emit("assistant.idle");
  await until(() => !!a.ended("o-2"));
  expect(a.text("o-2")).toBe("Hello.");
  expect(a.out.some((m) => m.t === "delta" && m.text.includes("Deleting"))).toBe(false);
});

test("words wait for the last of several tools", async () => {
  const { a, copilot, say } = await linked();
  copilot.begins(await say("o-1", "check it"));
  for (const toolCallId of ["t-1", "t-2"]) copilot.emit("tool.execution_start", { toolCallId, toolName: "bash", arguments: { command: "make" } });
  await until(() => a.all("tool").length > 0);
  a.c.turn("o-2", "and the docs", "normal", ID);
  await Bun.sleep(40);
  copilot.emit("tool.execution_complete", { toolCallId: "t-1" });
  await Bun.sleep(20);
  expect(copilot.sent.length).toBe(1);
  copilot.emit("tool.execution_complete", { toolCallId: "t-2" });
  await until(() => copilot.sent.length === 2);
});

test("the owner hears why words were refused", async () => {
  const { a } = await linked({ refuses: "the session is closed" });
  a.c.turn("o-1", "hello", "normal", ID);
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")!.error).toContain("the session is closed");
});

test("words a hook refuses get no turn, and the owner hears why", async () => {
  const { a, copilot, say } = await linked();
  const id = await say("o-1", "hello");
  copilot.emit("session.warning", { warningType: "policy_blocked", message: "not on a Friday", originatingMessageId: `m-${id}` });
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")!.error).toContain("not on a Friday");
});

test("a request that failed for good is told, one that was sent again is not", async () => {
  const { a, copilot, say } = await linked();
  copilot.begins(await say("o-1", "first"));
  copilot.emit("session.error", { message: "the key is not valid" });
  copilot.emit("assistant.idle");
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")!).toMatchObject({ ok: false, error: expect.stringContaining("the key is not valid") });
  copilot.begins(await say("o-2", "second"));
  copilot.emit("session.error", { message: "a hiccup" });
  copilot.replies("Done.");
  copilot.emit("assistant.idle");
  await until(() => !!a.ended("o-2"));
  expect(a.ended("o-2")!.ok).toBe(true);
});

test("what Copilot's own judge approves is not asked on the phone", async () => {
  const { a, copilot } = await linked();
  copilot.asks({ approvalPolicy: { canAcceptAssistedApproval: true } });
  await Bun.sleep(50);
  copilot.emit("permission.completed", { requestId: "p-1", result: { kind: "approved" } });
  await Bun.sleep(1_050);
  expect(a.all("approval")).toEqual([]);
});

test("when the phone's answer does not count, the owner is sent to the desk", async () => {
  const { a, copilot } = await linked({ counts: false });
  copilot.asks({});
  await until(() => a.all("approval").length === 1);
  expect(a.last("approval").summary).toContain("make");
  a.c.decide(a.last("approval").id, true);
  await until(() => a.all("notice").some((n) => n.text.endsWith("needs something you can only give in its terminal.")));
  expect(copilot.answers).toEqual([{ requestId: "p-1", result: { kind: "approve-once" } }]);
  copilot.emit("permission.completed", { requestId: "p-1", result: { kind: "approved" } });
  await until(() => a.last("sessions").sessions[0]!.state === "idle");
});

test("only the desk answers for an extension, a plan, and another program's form", async () => {
  const { a, copilot } = await linked();
  const waits = () => a.last("sessions").sessions[0]!.state === "needsApproval";
  for (const [type, data] of [
    ["permission", { permissionRequest: { kind: "extension-launch", extensionName: "x" } }],
    ["exit_plan_mode", {}],
    ["elicitation", { elicitationSource: "bank", message: "Your PIN?", requestedSchema: { properties: { pin: { type: "string" } } } }],
  ] as const) {
    copilot.emit(`${type}.requested`, { requestId: type, ...data });
    await until(waits);
    copilot.emit(`${type}.completed`, { requestId: type, result: { kind: "cancelled" } });
    await until(() => !waits());
  }
  expect([...a.all("approval"), ...a.all("question")]).toEqual([]);
});

test("a form is filled in as Copilot wants it", async () => {
  const { a, copilot } = await linked();
  const properties = {
    size: { type: "string", title: "Size", oneOf: [{ const: "s", title: "Small" }, { const: "l", title: "Large" }] },
    push: { type: "boolean", title: "Push it?" },
    count: { type: "integer", title: "How many?" },
    parts: { type: "array", title: "Which parts?", items: { enum: ["app", "docs", "tests"] } },
    name: { type: "string", title: "Its name", enum: ["main"] },
  };
  copilot.emit("elicitation.requested", { requestId: "f-1", message: "A few things", requestedSchema: { properties } });
  await until(() => a.all("question").length === 1);
  await a.live().command({ type: "runtime-request.respond", threadId: ID, requestId: "f-1", answers: { size: "large", push: "Yes", count: "3", parts: "app and docs", name: "trunk" } });
  await until(() => copilot.answers.length === 1);
  expect(copilot.answers[0].result.content).toEqual({ size: "l", push: true, count: 3, parts: ["app", "docs"], name: "trunk" });
});

test("a subagent's words are not read out, but what it asks is asked", async () => {
  const { a, copilot, say } = await linked();
  copilot.begins(await say("o-1", "look into it"));
  copilot.emit("assistant.message", { messageId: "s", content: "Thinking aloud." }, "agent-1");
  copilot.emit("permission.requested", { requestId: "p-2", permissionRequest: { kind: "write", fileName: "a.txt", diff: "+ x" } }, "agent-1");
  await until(() => a.all("approval").length === 1);
  copilot.emit("assistant.idle", {}, "agent-1");
  copilot.replies("Found it.");
  copilot.emit("assistant.idle");
  await until(() => !!a.ended("o-1"));
  expect(a.text("o-1")).toBe("Found it.");
});

test("words typed while something unwanted is being stopped are heard", async () => {
  const { a, copilot, say } = await linked();
  const id = await say("o-1", "delete it all");
  a.c.interrupt();
  await until(() => copilot.withdrawn.length === 1);
  copilot.begins(id);
  copilot.emit("user.message", { clientTurnId: "typed" });
  copilot.replies("Hello.");
  copilot.emit("assistant.idle");
  await until(() => a.all("turnStart").some((t) => t.origin === "agent" && a.text(t.turnId) === "Hello." && !!a.ended(t.turnId)));
});

test("an autopilot that rests while something runs in the background has ended its turn", async () => {
  const { a, copilot, say } = await linked();
  copilot.begins(await say("o-1", "build it"));
  copilot.emit("assistant.turn_start", { agentMode: "autopilot" });
  copilot.replies("Building.");
  copilot.emit("assistant.idle");
  await Bun.sleep(50);
  expect(a.ended("o-1")).toBeUndefined();
  await until(() => !!a.ended("o-1"));
  expect(a.ended("o-1")!.ok).toBe(true);
});

test("the session leaves the list when it ends, and stays when only the extension is loaded anew", async () => {
  const { a, copilot } = await linked();
  await copilot.leave();
  await Bun.sleep(50);
  expect(a.last("sessions").sessions.map((s) => s.id)).toEqual([ID]);
  const again = await fakeCopilot();
  await Bun.sleep(100);
  again.emit("session.shutdown");
  await until(() => a.last("sessions").sessions.length === 0);
});
