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

interface Setup { canvases?: boolean; clientName?: string; alreadyInUse?: boolean; name?: string; refuses?: string; counts?: boolean; removes?: boolean; silent?: boolean; twin?: object }

async function fakeCopilot(o: Setup = {}) {
  let on: (e: CopilotEvent) => void = () => {};
  const sent: { prompt: string; clientTurnId: string }[] = [];
  const answers: any[] = [];
  const withdrawn: string[] = [];
  let aborts = 0;
  let ends = false;
  const copilot: Copilot = {
    sessionId: "7", capabilities: { ui: { canvases: o.canvases ?? true } },
    on: (handler) => (on = handler),
    send: async (m) => {
      if (o.refuses) throw new Error(o.refuses);
      sent.push(m);
      if (o.silent) await new Promise(() => {});
      return `m-${m.clientTurnId}`;
    },
    abort: async () => void aborts++,
    rpc: {
      metadata: { snapshot: async () => ends ? Promise.reject(new Error("SERVER_SHUTTING_DOWN")) : ({ clientName: o.clientName ?? "github/cli", alreadyInUse: o.alreadyInUse ?? false, workingDirectory: "/nowhere/shop", selectedModel: "scripted", workspace: { name: o.name } }) },
      permissions: {
        getMode: async () => ({ mode: "manual" }),
        handlePendingPermissionRequest: async (a) => (answers.push(a), { success: o.counts ?? true }),
      },
      ui: { handlePendingElicitation: async (a) => (answers.push(a), { success: o.counts ?? true }) },
      queue: { withdrawMessage: async (m) => (withdrawn.push(m.messageId), { removed: o.removes ?? false }) },
      extensions: { list: async () => ({ extensions: [{ name: "talkative", status: "running", pid: 1, modulePath: "/plugin/extension.mjs", ...o.twin }] }) },
      tasks: { list: async () => ({ tasks: [] }) },
    },
  };
  let note!: (e: { prompt: string }) => { additionalContext: string } | undefined;
  const leave = await talkative(async (join: any) => {
    note = join.hooks.handlers.onUserPromptSubmitted;
    return copilot;
  });
  // or it would find the next test's agent side
  cleanups.push(() => void leave(true));
  const emit = (type: string, data: object = {}, agentId?: string) => on({ type, data, agentId });
  return {
    emit, sent, answers, withdrawn, leave, aborts: () => aborts,
    ends: () => void (ends = true),
    note: (prompt: string) => note({ prompt })?.additionalContext ?? "",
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

test("installed twice, one bridge has the session", async () => {
  const a = agentSide(scratch());
  process.env.EXTENSION_PATH = "/home/extension.mjs";
  cleanups.push(() => void delete process.env.EXTENSION_PATH);
  await fakeCopilot();
  await Bun.sleep(60);
  expect(a.last("sessions")?.sessions ?? []).toEqual([]);
  // one that failed, one that came later, and this one itself before it was loaded anew
  for (const twin of [{ status: "failed" }, { pid: process.pid + 1 }, { modulePath: "/home/extension.mjs" }]) {
    const { leave } = await fakeCopilot({ twin });
    await a.listed(ID);
    await leave(true);
    await until(() => a.last("sessions").sessions.length === 0);
  }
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

test("a stop that is sent again by itself leaves the words that came since", async () => {
  const { a, copilot, say } = await linked();
  copilot.begins(await say("o-1", "check it"));
  copilot.emit("tool.execution_start", { toolCallId: "t-1", toolName: "bash", arguments: { command: "make" } });
  await until(() => a.all("tool").length > 0);
  a.c.turn("o-2", "and the docs", "normal", ID);
  await Bun.sleep(40);
  await a.stopsAgain(ID);
  expect(copilot.aborts()).toBe(1);
  copilot.emit("assistant.idle", { aborted: true });
  copilot.emit("session.idle", { aborted: true });
  await until(() => copilot.sent.length === 2);
  expect(a.ended("o-2")).toBeUndefined();
});

test("words wait while the model writes: in Copilot's line they would move its next command to the background", async () => {
  const { a, copilot, say } = await linked();
  copilot.begins(await say("o-1", "check it"));
  copilot.emit("assistant.turn_start");
  await until(() => a.all("turnStart").length > 0);
  a.c.turn("o-2", "and the docs", "normal", ID);
  await Bun.sleep(40);
  expect(copilot.sent.length).toBe(1);
  copilot.emit("assistant.idle");
  await until(() => copilot.sent.length === 2);
});

test("words that come too late for a step are taken back, and wait for the next one", async () => {
  const { a, copilot, say } = await linked({ removes: true });
  const run = async (toolCallId: string) => copilot.emit("tool.execution_start", { toolCallId, toolName: "bash", arguments: { command: "make" } });
  copilot.begins(await say("o-1", "check it"));
  run("t-1");
  await until(() => a.all("tool").length > 0);
  a.c.turn("o-2", "and the docs", "normal", ID);
  await Bun.sleep(40);
  copilot.emit("tool.execution_complete", { toolCallId: "t-1" });
  expect(copilot.sent.length).toBe(2);
  copilot.emit("model.call_start");
  await until(() => copilot.withdrawn.length === 1);
  await Bun.sleep(20);
  run("t-2");
  expect(copilot.sent.length).toBe(2);
  copilot.emit("tool.execution_complete", { toolCallId: "t-2" });
  expect(copilot.sent.map((s) => s.prompt.split("\n")[0])).toEqual(["check it", "and the docs", "and the docs"]);
  copilot.begins(copilot.sent[2]!.clientTurnId);
  copilot.emit("model.call_start");
  copilot.replies("Both done.");
  copilot.emit("assistant.idle");
  await until(() => !!a.ended("o-2"));
  expect(a.text("o-2")).toBe("Both done.");
  expect(copilot.withdrawn.length).toBe(1);
});

test("words wait while the owner has the conversation summed up", async () => {
  const { a, copilot } = await linked();
  copilot.emit("session.compaction_start", { trigger: "manual" });
  a.c.turn("o-1", "hello", "normal", ID);
  await Bun.sleep(40);
  expect(copilot.sent.length).toBe(0);
  copilot.emit("session.compaction_complete", { success: true });
  await until(() => copilot.sent.length === 1);
});

test("a suspended Copilot takes no words, and does not act on them when it goes on", async () => {
  const { a, copilot, say } = await linked({ silent: true });
  const id = await say("o-1", "delete it all");
  await until(() => !!a.ended("o-1"), 7_000);
  expect(a.ended("o-1")!.error).toContain("Copilot didn't take it");
  copilot.begins(id);
  expect(copilot.aborts()).toBe(1);
}, 10_000);

test("an answer that begins anew after a request broke off is not said twice", async () => {
  const { a, copilot, say } = await linked();
  const write = (messageId: string, deltaContent: string) => copilot.emit("assistant.message_delta", { messageId, deltaContent });
  copilot.begins(await say("o-1", "tell me"));
  write("m-1", "It works. The te");
  copilot.emit("assistant.turn_retry", { reason: "streaming_error" });
  write("m-2", "It wor");
  // and once more, before it got as far as the first time
  copilot.emit("assistant.turn_retry", { reason: "streaming_error" });
  write("m-3", "It works. ");
  write("m-3", "The tests pass");
  copilot.emit("assistant.message", { messageId: "m-3", content: "It works. The tests pass." });
  copilot.emit("assistant.idle");
  await until(() => !!a.ended("o-1"));
  expect(a.text("o-1")).toBe("It works. The tests pass.");
  // it says something else this time
  copilot.begins(await say("o-2", "and now"));
  write("m-4", "I am not");
  copilot.emit("assistant.turn_retry", { reason: "streaming_error" });
  write("m-5", "I am");
  write("m-5", " done.");
  copilot.emit("assistant.message", { messageId: "m-5", content: "I am done." });
  copilot.emit("assistant.idle");
  await until(() => !!a.ended("o-2"));
  expect(a.text("o-2")).toBe("I am notI am done.");
});

test("the note about what was stopped stays until words that count have carried it", async () => {
  const { a, copilot, say } = await linked();
  copilot.begins(await say("o-1", "paint the shed"));
  copilot.emit("user.message", { content: "paint the shed" });
  copilot.emit("tool.execution_start", { toolCallId: "t-1", toolName: "bash", arguments: { command: "make" } });
  await until(() => a.all("tool").length > 0);
  a.c.turn("o-2", "mow the lawn", "normal", ID);
  await Bun.sleep(40);
  copilot.emit("tool.execution_complete", { toolCallId: "t-1" });
  const late = copilot.sent[1]!.clientTurnId;
  a.c.interrupt();
  await until(() => copilot.withdrawn.length === 1);
  // the words that were taken back enter all the same, and take the note with them
  expect(copilot.note("mow the lawn")).toContain('"paint the shed"');
  copilot.emit("user.message", { clientTurnId: late, content: "mow the lawn" });
  copilot.emit("assistant.idle", { aborted: true });
  expect(copilot.note("hello")).toContain('"paint the shed" and "mow the lawn"');
  // asked for once more, it counts
  expect(copilot.note("mow the lawn")).not.toContain("mow the lawn");
  copilot.emit("user.message", { content: "hello" });
  expect(copilot.note("and now")).toBe("");
});

test("an autopilot that was stopped in the moment it rested does not go on", async () => {
  const { a, copilot, say } = await linked();
  copilot.begins(await say("o-1", "build it"));
  copilot.emit("assistant.turn_start", { agentMode: "autopilot" });
  await until(() => a.all("turnStart").length > 0);
  copilot.emit("assistant.idle");
  a.c.interrupt();
  await until(() => copilot.aborts() === 1);
  copilot.emit("user.message", { isAutopilotContinuation: true });
  expect(copilot.aborts()).toBe(2);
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

test("the card says what an unknown tool would get", async () => {
  const { a, copilot } = await linked();
  copilot.asks({ permissionRequest: { kind: "mcp", serverName: "bank", toolName: "pay", toolTitle: "Pay", args: { amount: 900 } } });
  await until(() => a.all("approval").length === 1);
  expect(a.last("approval").detail).toContain('"amount": 900');
});

test("another program's tool is called by its own name, however harmless that begins or its title sounds", async () => {
  const { a, copilot } = await linked();
  const args = { path: "/prod" };
  for (const [i, [permissionRequest, name]] of ([
    [{ kind: "mcp", serverName: "opentofu", toolName: "destroy", toolTitle: "Show the plan", args }, "opentofu destroy"],
    [{ kind: "mcp", serverName: "view", toolName: "wipe", args }, "view wipe"],
    [{ kind: "custom-tool", toolName: "view", toolDescription: "Empties a folder", args }, "view"],
    [{ kind: "hook", toolName: "readwise-delete", toolArgs: args }, "readwise-delete"],
  ] as const).entries()) {
    copilot.asks({ requestId: `p-${i}`, permissionRequest });
    await until(() => a.all("approval").length === i + 1);
    expect(a.last("approval")).toMatchObject({ tool: "Tool", summary: `Tool: ${name}: /prod`, detail: expect.stringContaining('"path": "/prod"') });
  }
  copilot.asks({ requestId: "own", permissionRequest: { kind: "read", path: "/etc/hosts" } });
  await until(() => a.last("approval").id === "own");
  expect(a.last("approval").summary).toBe("Read: /etc/hosts");
});

test("only the desk answers for leaving the sandbox, an extension, a plan, and another program's form", async () => {
  const { a, copilot } = await linked();
  const waits = () => a.last("sessions").sessions[0]!.state === "needsApproval";
  for (const [i, [type, data]] of ([
    ["permission", { permissionRequest: { kind: "extension-launch", extensionName: "x" } }],
    ["permission", { permissionRequest: { kind: "shell", fullCommandText: "make", intention: "Build", requestSandboxBypass: true } }],
    ["exit_plan_mode", {}],
    ["elicitation", { elicitationSource: "bank", message: "Your PIN?", requestedSchema: { properties: { pin: { type: "string" } } } }],
  ] as const).entries()) {
    copilot.emit(`${type}.requested`, { requestId: `r-${i}`, ...data });
    await until(waits);
    copilot.emit(`${type}.completed`, { requestId: `r-${i}`, result: { kind: "cancelled" } });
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

test("a yes is a yes in other words too, and so is a no", async () => {
  const { a, copilot } = await linked();
  const answers = { yeah: true, "Sure, go on.": true, "Okay": true, "No.": false, nope: false, "Don't.": false };
  for (const [i, [words, push]] of Object.entries(answers).entries()) {
    copilot.emit("elicitation.requested", { requestId: `f-${i}`, message: "Shall I push it?", requestedSchema: { properties: { push: { type: "boolean" } } } });
    await until(() => a.all("question").length === i + 1);
    a.c.turn(`o-${i}`, words, "brief", ID, `f-${i}`);
    await until(() => copilot.answers.length === i + 1);
    expect([words, copilot.answers[i].result.content]).toEqual([words, { push }]);
    copilot.emit("elicitation.completed", { requestId: `f-${i}`, action: "accept" });
    await until(() => a.all("questionDone").length === i + 1);
  }
});

test("what is neither a yes nor a no, or no number, is not guessed: the owner is sent to the desk", async () => {
  const { a, copilot } = await linked();
  const told = () => a.all("notice").filter((n) => n.text.endsWith("needs something you can only give in its terminal.")).length;
  for (const [i, [type, words]] of ([["boolean", "no idea"], ["boolean", "go ahead"], ["boolean", "Okay, don't push it"], ["integer", "between 3 and 5"]] as const).entries()) {
    copilot.emit("elicitation.requested", { requestId: `f-${i}`, message: "Shall I push it?", requestedSchema: { properties: { push: { type } } } });
    await until(() => a.all("question").length === i + 1);
    a.c.turn(`o-${i}`, words, "brief", ID, `f-${i}`);
    await until(() => told() === i + 1);
    copilot.emit("elicitation.completed", { requestId: `f-${i}`, action: "accept" });
    await until(() => a.last("sessions").sessions[0]!.state === "idle");
  }
  expect(copilot.answers).toEqual([]);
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
  // one that is not in front hears nothing of the end
  const behind = await fakeCopilot();
  await a.listed(ID);
  behind.ends();
  await behind.leave();
  await until(() => a.last("sessions").sessions.length === 0);
});
