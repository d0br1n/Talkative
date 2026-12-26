import { existsSync } from "node:fs";
import { join } from "node:path";
import { clearCode, homeDir, setSpeech, type Config } from "../config";
import { runService } from "../lifecycle";
import { hasAddress } from "../setup/parts";
import { system } from "../setup/system";
import { VERSION, waitingVersion } from "../setup/version";
import { PhoneConnection, SAYS as CONNECTION_SAYS } from "./connection";
import { LinkServer } from "./link-server";
import { loadOrCreateKeys } from "./livekit";
import { PhoneLog } from "./phone-log";
import { Phrases } from "./phrases";
import { connectionOf, SetupSettings } from "./setup-settings";
import { SoundServer } from "./sound-server";
import { SpeechSwap } from "./speech-swap";
import { VoiceConversation } from "./conversation";
import { DirectWay } from "./way";

/** The exit code for "the room is gone"; systemd's Restart=on-failure brings the service back. */
export const EXIT_ROOM_LOST = 75;

/** By Tailscale only: a network in between could read the phone's token, and this computer alone has no phone. */
function directBlocked(bind: string): string | null {
  if (connectionOf(bind) !== "tailscale") return CONNECTION_SAYS.noTailscale;
  return hasAddress(system, bind) ? null : CONNECTION_SAYS.tailscaleOff;
}

/**
 * Start everything the voice side needs and run until a signal or a lost room. Resolves to the exit code.
 * `blocked` is for a test on one computer, which has no Tailscale address of its own to use.
 */
export function runVoice(config: Config, blocked: (bind: string) => string | null = directBlocked): Promise<number> {
  return runService(async (cleanup, lost) => {
    const v = config.voice;
    clearCode(); // never leave a stale code readable while starting
    cleanup.add("code file", () => clearCode());
    const keys = loadOrCreateKeys();
    const worker = new SpeechSwap({
      python: v.python, stt: v.stt, tts: v.tts, memoryMaxMb: v.memoryMaxMb, cwd: join(import.meta.dir, "..", ".."),
      // an installed one keeps its models beside the configuration, a checkout has its own
      env: existsSync(join(homeDir(), "models")) ? { TALKATIVE_MODELS: join(homeDir(), "models") } : {},
    });
    cleanup.add("speech worker", () => worker.stop());
    const link = new LinkServer({ host: v.bind, port: v.linkPort, secret: config.linkSecret });
    cleanup.add("link server", () => link.stop());
    const connection = new PhoneConnection({
      config, keys, sound: new SoundServer(system, v), directBlocked: () => blocked(v.bind),
      events: {
        frame: (f) => conversation.onFrame(f),
        message: (m) => {
          if (m.t === "setup") return setup.fromPhone(m);
          conversation.onPhone(m);
          // after the settings that end what is sent to a phone that joins
          if (m.t === "hello") setup.hello(m.protocol);
        },
        joined: () => {
          setup.joined();
          conversation.onPhoneJoined();
        },
        gone: () => conversation.onPhoneGone(),
        lost: () => {
          console.error("voice: lost the livekit room; exiting for a restart");
          lost(EXIT_ROOM_LOST);
        },
      },
    });
    cleanup.add("connection to the phone", () => connection.stop());

    const conversation = new VoiceConversation({
      stt: worker, tts: worker, speaker: connection.speaker, phone: connection.phone, agent: link, verbosity: v.verbosity,
      model: config.agent.model, effort: config.agent.effort, turnPrefix: `o-${Date.now().toString(36)}`,
      phoneLog: new PhoneLog({ path: join(homeDir(), "phone.log") }), phrases: new Phrases(),
      approvalTimeoutMs: /^\d+$/.test(process.env.TALKATIVE_APPROVAL_TIMEOUT_MS ?? "") ? Number(process.env.TALKATIVE_APPROVAL_TIMEOUT_MS) : undefined,
    });
    const setup = new SetupSettings({
      phone: connection.phone, agent: link, speech: worker, saveSpeech: setSpeech, connection,
      version: () => ({ version: VERSION, newer: waitingVersion() }),
    });
    link.onMessage((m) => (m.t === "setup" ? setup.fromAgent(m) : conversation.onAgent(m)));
    link.onConnection((up) => {
      const { restarting } = setup;
      setup.agentLink(up);
      conversation.onAgentConnection(up, restarting);
    });

    await link.start();
    await connection.open(); // writes the code file
    await worker.start();
    await setup.look();
    await connection.start();
    const linked = `link on ws://${v.bind}:${link.port}`;
    if (connection.way instanceof DirectWay) {
      const { code, port } = connection.way.pairs;
      console.log(`voice: ready. pairing code: ${code}`);
      console.log(`voice: pair at http://${v.bind}:${port}/pair, ${linked}`);
    } else {
      console.log("voice: ready. The phone comes by a relay; `talkative pair` shows a code");
      console.log(`voice: ${linked}`);
    }
  });
}
