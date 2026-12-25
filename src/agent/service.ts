import { livePath, t3StatePath, t3TokenPath, type Config } from "../config";
import { runService } from "../lifecycle";
import { spawnClaude } from "./claude";
import { Coordinator } from "./coordinator";
import { connectAgent, LinkClient, type AgentHost } from "./link-client";

/** Run the agent host until a signal: the connector to many sessions or the coordinator, the link client, and the wiring between them. Resolves to the exit code. */
export function runAgent(config: Config): Promise<number> {
  return runService(async (cleanup) => {
    const a = config.agent;
    let client: LinkClient;
    let host: AgentHost & { start(): void; stop(): void };
    if (a.t3 || a.live) {
      const { openConnector } = await import("../t3/setup");
      host = openConnector({ t3: a.t3, live: a.live }, { tokenPath: t3TokenPath(), statePath: t3StatePath(), livePath: livePath(), emit: (m) => client.send(m) });
    } else {
      const timeout = process.env.TALKATIVE_APPROVAL_TIMEOUT_MS;
      const approvalTimeoutMs = timeout !== undefined && /^\d+$/.test(timeout) ? Number(timeout) : undefined;
      host = new Coordinator({
        spawn: spawnClaude, cwd: a.project, model: a.model, effort: a.effort,
        emit: (m) => client.send(m), approvalTimeoutMs,
      });
    }
    cleanup.add("agent host", () => host.stop());
    client = new LinkClient({
      url: a.voiceUrl, secret: config.linkSecret, onMessage: () => {},
      onState: (s) => console.log(`agent: link ${s}`),
    });
    cleanup.add("link client", () => client.stop());
    connectAgent(host, client);
    host.start();
    client.start();
    const on = [...(a.t3 ? [`T3 Code at ${a.t3.url}`] : []), ...(a.live ? ["the sessions in terminals"] : [])];
    console.log(`agent: started ${on.length ? `on ${on.join(" and ")}` : `in ${a.project}`}, dialling ${a.voiceUrl}`);
  });
}
