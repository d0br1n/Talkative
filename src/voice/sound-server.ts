import { existsSync } from "node:fs";
import { join } from "node:path";
import { homeDir } from "../config";
import { livekitCommand } from "../setup/parts";
import { foreign, manager, write } from "../setup/services";
import type { Sys } from "../setup/system";
import { writeLivekitConfig } from "./livekit";

/** The LiveKit server on this computer, as the voice side needs it when the phone changes the way it comes. */
export class SoundServer {
  constructor(private readonly sys: Sys, private readonly voice: { bind: string; livekitUrl: string }, private readonly waitMs = 15_000) {}

  /** It runs, or does now. One that the owner runs in their own way, in Docker for example, is as good. */
  async start(): Promise<boolean> {
    if (await this.answers()) return true;
    const m = await manager(this.sys);
    if (!m || !livekitCommand(this.sys) || foreign(m, ["livekit"]).length) return false;
    writeLivekitConfig(this.voice.bind);
    write(m, "livekit");
    await m.start(["livekit"]);
    for (const until = Date.now() + this.waitMs; Date.now() < until; await Bun.sleep(300)) if (await this.answers()) return true;
    await this.stop();
    return false;
  }

  /** By a relay nothing here needs it. Only the service that `talkative start` wrote is taken away. */
  async stop(): Promise<void> {
    if (!existsSync(join(homeDir(), "livekit.yaml"))) return;
    const m = await manager(this.sys);
    if (m && existsSync(m.file("livekit")) && !foreign(m, ["livekit"]).length) await m.remove(["livekit"]);
  }

  private async answers(): Promise<boolean> {
    return (await this.sys.get(this.voice.livekitUrl.replace(/^ws/, "http")))?.status === 200;
  }
}
