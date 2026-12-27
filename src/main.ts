#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { flag, UsageError } from "./cli";
import { codePath, homeDir, initConfig, loadConfig } from "./config";

const USAGE = `usage: talkative <command>          (in a checkout: bun src/main.ts <command>)

  doctor [--json]             what is there and what is missing; changes nothing
  setup [--bind <ip> | --relay]
                              get the speech engine, the models and LiveKit, and write the configuration
  relay [off]                 let the iPhone come by a LiveKit project of yours, instead of Tailscale
  start [--force]             run everything now and at every login
  pair                        show the QR code for the iPhone
  unpair                      forget the iPhone
  live <on | off>             talk to the sessions open in terminals
  t3 --url <url> [--mode <mode>] | t3 --off
                              talk to the sessions of a T3 Code server
  uninstall                   stop everything and remove the services

  voice, agent                run one side in this terminal
  code                        print the pairing code; by a relay, the link while \`pair\` shows it
  init --bind <ip> --project <dir> [--force], livekit
                              set up by hand (deploy/README.md)`;

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "doctor":
    case "status": {
      const { doctor } = await import("./setup/doctor");
      const { system } = await import("./setup/system");
      return await doctor(system, rest.includes("--json"));
    }
    case "setup":
    case "start":
    case "uninstall":
    case "live": {
      const s = await import("./setup/setup");
      const { system } = await import("./setup/system");
      if (command === "live") return s.live(rest);
      return command === "uninstall" ? await s.uninstall(system) : await s[command](system, rest);
    }
    case "init": {
      const bind = flag(rest, "bind");
      const project = flag(rest, "project");
      if (!bind || !project) return fail(USAGE);
      const abs = resolve(project);
      initConfig({ bind, project: abs, force: rest.includes("--force") });
      console.log(`wrote ${resolve(homeDir(), "config.json")} (bind ${bind}, project ${abs})`);
      return 0;
    }
    case "livekit": {
      const { writeLivekitConfig } = await import("./voice/livekit");
      const { path, dockerCommand } = writeLivekitConfig(loadConfig().voice.bind);
      console.log(`wrote ${path}\n\n${dockerCommand}`);
      return 0;
    }
    case "voice": {
      const { runVoice } = await import("./voice/service");
      return await runVoice(loadConfig());
    }
    case "agent": {
      const { runAgent } = await import("./agent/service");
      return await runAgent(loadConfig());
    }
    case "t3": {
      const { setupT3 } = await import("./t3/setup");
      return await setupT3(rest);
    }
    case "pair": {
      const { pair } = await import("./setup/pair");
      return await pair();
    }
    case "relay": {
      const { relay } = await import("./setup/relay");
      const { system } = await import("./setup/system");
      return await relay(system, rest);
    }
    case "unpair": {
      const { unpair } = await import("./setup/relay");
      const { system } = await import("./setup/system");
      return unpair(system);
    }
    case "code": {
      let code = "";
      try {
        code = readFileSync(codePath(), "utf8").trim();
      } catch {}
      if (!code) return fail("no pairing code: is `voice` running? By a relay there is one only while `pair` shows it.");
      console.log(code);
      return 0;
    }
    default:
      return fail(USAGE);
  }
}

function fail(msg: string): number {
  console.error(msg);
  return 2;
}

try {
  process.exit(await main());
} catch (e) {
  console.error(`talkative: ${(e as Error).message}`);
  process.exit(e instanceof UsageError ? 2 : 1);
}
