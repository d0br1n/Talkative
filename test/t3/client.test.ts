import { afterEach, expect, test } from "bun:test";
import { checkUrl, T3Client, type T3Down } from "../../src/t3/client";
import type { ShellItem, ThreadItem } from "../../src/t3/wire";
import { until } from "../agent/helpers";
import { FakeT3 } from "./fake-t3";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); });

function make(o: { token?: string; before?: (t3: FakeT3) => void; times?: object } = {}) {
  const t3 = new FakeT3();
  o.before?.(t3);
  const log = { ups: 0, downs: [] as T3Down[], shell: [] as ShellItem[] };
  const client = new T3Client({
    url: t3.url, token: () => o.token ?? "good", backoff: () => 5, times: o.times,
    onUp: () => log.ups++, onDown: (why) => log.downs.push(why), onConfig: () => {}, onShell: (i) => log.shell.push(i),
  });
  cleanups.push(() => { client.stop(); t3.stop(); });
  client.start();
  return { t3, client, log };
}

test("comes up after the config and a shell snapshot, and acknowledges every chunk", async () => {
  const { t3, log } = make();
  await until(() => log.ups === 1);
  expect(log.shell[0]).toEqual({ kind: "snapshot", projects: [], threads: [] });
  t3.push("orchestration.subscribeShell", { kind: "project.removed", projectId: "p" });
  await until(() => t3.acks === 2);
  expect(log.shell[1]).toEqual({ kind: "projectGone", id: "p" });
});

test("a refused token, an unsupported protocol and no server are told apart, and all are retried", async () => {
  const refused = make({ token: "bad" });
  await until(() => refused.log.downs.length >= 2);
  expect(new Set(refused.log.downs)).toEqual(new Set(["refused"]));
  refused.t3.tokens.add("bad");
  await until(() => refused.log.ups === 1);

  const old = make({ before: (t) => (t.protocol = 1) });
  await until(() => old.log.downs.length >= 1);
  expect(old.log.downs[0]).toBe("unsupported");

  const gone = make({ before: (t) => t.stop() });
  await until(() => gone.log.downs.length >= 2);
  expect(gone.log.downs[0]).toBe("unreachable");
});

test("after a drop it reconnects and starts each watched thread over", async () => {
  const { t3, client, log } = make();
  const items: ThreadItem[] = [];
  await until(() => log.ups === 1);
  client.watch("a", (i) => items.push(i));
  await until(() => items.length === 1);
  t3.drop();
  await until(() => log.ups === 2 && items.length === 2);
  expect(log.downs).toEqual(["unreachable"]);
  expect(items.map((i) => i.kind)).toEqual(["snapshot", "snapshot"]);
});

test("a stopped watch is cancelled at T3 Code and says nothing more", async () => {
  const { t3, client, log } = make();
  const items: ThreadItem[] = [];
  await until(() => log.ups === 1);
  const stop = client.watch("a", (i) => items.push(i));
  await until(() => items.length === 1);
  stop();
  await until(() => t3.interrupts === 1);
  t3.push("orchestration.subscribeThread", { kind: "snapshot", projection: {} });
  await Bun.sleep(20);
  expect(items.length).toBe(1);
});

test("a command whose answer was lost is sent again with the same id; a refused one is not", async () => {
  const { t3, client, log } = make();
  await until(() => log.ups === 1);
  t3.mute.add("orchestration.dispatchCommand");
  const sent = client.send("a", "m1", "hi");
  await until(() => t3.sent("orchestration.dispatchCommand").length === 1);
  t3.mute.clear();
  t3.drop();
  await sent;
  const [one, two] = t3.sent("orchestration.dispatchCommand");
  expect(two).toEqual(one);
  expect(one).toMatchObject({ type: "message.dispatch", threadId: "a", messageId: "m1", deliveryIntent: "auto" });

  t3.answers["orchestration.dispatchCommand"] = () => { throw new Error("thread is archived"); };
  await expect(client.send("a", "m2", "hi")).rejects.toThrow("thread is archived");
  expect(t3.sent("orchestration.dispatchCommand").length).toBe(3);
});

test("a socket that goes silent is given up", async () => {
  const { log } = make({ times: { pingMs: 10, silenceMs: 40 } });
  await until(() => log.ups >= 2);
  expect(log.downs[0]).toBe("unreachable");
});

test("a defect ends the connection, which comes back", async () => {
  const { t3, log } = make();
  await until(() => log.ups === 1);
  t3.raw({ _tag: "Defect", defect: "boom" });
  await until(() => log.ups === 2);
});

test("the token only goes to this machine, the tailnet or over TLS", () => {
  for (const ok of ["http://127.0.0.1:3773", "http://localhost:3773/x?y", "http://[::1]:3773", "http://100.78.1.2:3773", "http://box.tail1.ts.net", "https://t3.example.com"]) {
    expect(checkUrl(ok)).toBe(new URL(ok).origin);
  }
  for (const bad of ["http://192.168.1.5:3773", "http://100.200.1.1", "http://example.com", "http://127.0.0.1.evil.com", "http://evil.com/.ts.net", "ftp://localhost", "http://a:b@localhost", "nope"]) {
    expect(() => checkUrl(bad)).toThrow();
  }
});

test("a proxy in the environment never sees the token", async () => {
  const seen: string[] = [];
  const proxy = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => { seen.push(r.url); return new Response("no", { status: 502 }); } });
  const script = `import { connectT3 } from ${JSON.stringify(new URL("../../src/t3/client.ts", import.meta.url).pathname)};
    const { rpc } = await connectT3(process.argv[1], "good"); rpc.close(); console.log("connected");`;
  const t3 = new FakeT3();
  cleanups.push(() => { proxy.stop(true); t3.stop(); });
  const p = Bun.spawn([process.execPath, "-e", script, t3.url], {
    env: { PATH: process.env.PATH!, http_proxy: `http://127.0.0.1:${proxy.port}`, HTTP_PROXY: `http://127.0.0.1:${proxy.port}` }, stdout: "pipe", stderr: "pipe",
  });
  expect((await new Response(p.stdout).text()).trim()).toBe("connected");
  expect(seen).toEqual([]);
});
