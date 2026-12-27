// Starting at login: systemd user units on Linux, launch agents on the Mac. Neither needs sudo.
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homeDir } from "../config";
import { APP, livekitCommand, paths, program } from "./parts";
import type { Sys } from "./system";

export const SERVICES = ["livekit", "voice", "agent"] as const;
export type Service = (typeof SERVICES)[number];

const LABEL = "io.github.d0br1n.talkative";
const MARK = "Written by `talkative start`";
const ABOUT: Record<Service, string> = { livekit: "Talkative sound server (LiveKit)", voice: "Talkative voice", agent: "Talkative agent" };

/** Some version managers (fnm) put a folder on the PATH that lives as long as the terminal, and points at the lasting one. */
const real = (dir: string): string => {
  try { return realpathSync(dir); } catch { return dir; }
};

/** Where a program of this name is found: the folder first on the PATH that has it. */
function path(sys: Sys): string {
  const found = ["claude", "codex", "node", "bun", "git"].map((n) => sys.which(n)).filter((p) => p !== null).map((p) => real(dirname(p)));
  return [...new Set([dirname(process.execPath), join(sys.home, ".local", "bin"), ...found, "/usr/local/bin", "/usr/bin", "/bin"])].join(":");
}

function command(sys: Sys, s: Service): string[] {
  if (s !== "livekit") return [process.execPath, join(APP, "src", "main.ts"), s];
  const server = livekitCommand(sys);
  if (!server) throw new Error("LiveKit is not installed: `talkative doctor` says how to get it");
  return [server, "--config", join(homeDir(), "livekit.yaml")];
}

/** A service does not see what the owner's shell sets: these say where things are. */
const env = (sys: Sys): Record<string, string> => ({
  PATH: path(sys), BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(homeDir(), "cache"), ...(process.env.TALKATIVE_HOME ? { TALKATIVE_HOME: homeDir() } : {}),
  ...Object.fromEntries(["CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "PI_CODING_AGENT_DIR", "TALKATIVE_CLAUDE"].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : []))),
});

export function unit(sys: Sys, s: Service): string {
  // systemd reads % and quotes by rules of its own
  const word = (w: string) => `"${w.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;
  return `# ${MARK}.
[Unit]
Description=${ABOUT[s]}
After=network-online.target
Wants=network-online.target
# never give up restarting
StartLimitIntervalSec=0

[Service]
WorkingDirectory=${APP.replaceAll("%", "%%")}
${Object.entries(env(sys)).map(([k, v]) => `Environment=${word(`${k}=${v}`)}`).join("\n")}
ExecStart=${command(sys, s).map(word).join(" ")}
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
`;
}

export function plist(sys: Sys, s: Service): string {
  const text = (v: string) => `<string>${v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</string>`;
  const log = text(join(paths().logs, `${s}.log`));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${MARK} -->
<plist version="1.0">
<dict>
  <key>Label</key>${text(`${LABEL}.${s}`)}
  <key>ProgramArguments</key>
  <array>${command(sys, s).map(text).join("")}</array>
  <key>WorkingDirectory</key>${text(APP)}
  <key>EnvironmentVariables</key>
  <dict>${Object.entries(env(sys)).map(([k, v]) => `<key>${k}</key>${text(v)}`).join("")}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>2</integer>
  <key>StandardOutPath</key>${log}
  <key>StandardErrorPath</key>${log}
</dict>
</plist>
`;
}

/** For a computer where nothing can start them. By a relay, LiveKit is not needed. */
export const byHand = (sys: Sys, relay = false): string =>
  `each in a terminal of its own: ${[...(relay ? [] : [livekitByHand(sys)]), `${program(sys)} voice`, `${program(sys)} agent`].join("; ")}`;
const livekitByHand = (sys: Sys): string => sys.exists(paths().livekit) ? `${paths().livekit} --config ${join(homeDir(), "livekit.yaml")}` : `LiveKit, as \`${program(sys)} livekit\` says`;

export const unitFile = (sys: Sys, s: Service): string => join(sys.home, ".config", "systemd", "user", `talkative-${s}.service`);

export interface Manager {
  file(s: Service): string;
  content(s: Service): string;
  /** Pick up new files, then start them now and at every login. */
  start(which: Service[]): Promise<void>;
  /** Stop them now and at every login, and take the files away. */
  remove(which: Service[]): Promise<void>;
  running(s: Service): Promise<boolean>;
  /** How the owner reads what it says. */
  logs(s: Service): string;
}

/** Null where there is neither systemd for the user nor launchd. */
export async function manager(sys: Sys): Promise<Manager | null> {
  const must = async (argv: string[], tries = 1): Promise<void> => {
    const r = await sys.run(argv, { timeoutMs: 60_000 });
    if (r.code === 0) return;
    if (tries <= 1) throw new Error(`${argv.join(" ")}: ${r.err.trim() || r.out.trim() || `code ${r.code}`}`);
    await Bun.sleep(500);
    return must(argv, tries - 1);
  };
  // LiveKit ends only when everybody has left its rooms, and the phone need not. A second signal, from what follows this, ends it at once
  const release = async (which: Service[], argv: string[]): Promise<void> => {
    if (which.includes("livekit")) await sys.run(argv);
  };
  if (sys.platform === "darwin") {
    const domain = `gui/${process.getuid?.() ?? 501}`;
    const file = (s: Service) => join(sys.home, "Library", "LaunchAgents", `${LABEL}.${s}.plist`);
    const kill = ["launchctl", "kill", "SIGTERM", `${domain}/${LABEL}.livekit`];
    return {
      file, content: (s) => plist(sys, s), logs: (s) => `tail -f ${join(paths().logs, `${s}.log`)}`,
      async start(which) {
        mkdirSync(paths().logs, { recursive: true, mode: 0o700 });
        await release(which, kill);
        for (const s of which) {
          await sys.run(["launchctl", "bootout", `${domain}/${LABEL}.${s}`]);
          // bootout returns before the old one is gone, and until then this fails
          await must(["launchctl", "bootstrap", domain, file(s)], 20);
        }
      },
      async remove(which) {
        await release(which, kill);
        for (const s of which) {
          await sys.run(["launchctl", "bootout", `${domain}/${LABEL}.${s}`], { timeoutMs: 60_000 });
          rmSync(file(s), { force: true });
        }
      },
      running: async (s) => /state = running/.test((await sys.run(["launchctl", "print", `${domain}/${LABEL}.${s}`])).out),
    };
  }
  if (!["running", "degraded", "starting"].includes((await sys.run(["systemctl", "--user", "is-system-running"])).out.trim())) return null;
  const name = (s: Service) => `talkative-${s}.service`;
  const file = (s: Service) => unitFile(sys, s);
  const kill = ["systemctl", "--user", "kill", name("livekit")];
  return {
    file, content: (s) => unit(sys, s), logs: (s) => `journalctl _SYSTEMD_USER_UNIT=${name(s)} -f`,
    async start(which) {
      await must(["systemctl", "--user", "daemon-reload"]);
      await must(["systemctl", "--user", "enable", ...which.map(name)]);
      await release(which, kill);
      await must(["systemctl", "--user", "restart", ...which.map(name)]);
    },
    async remove(which) {
      await release(which, kill);
      for (const s of which) {
        await must(["systemctl", "--user", "disable", "--now", name(s)]);
        rmSync(file(s), { force: true });
      }
      await sys.run(["systemctl", "--user", "daemon-reload"]);
    },
    running: async (s) => (await sys.run(["systemctl", "--user", "is-active", name(s)])).out.trim() === "active",
  };
}

const read = (p: string): string | null => {
  try { return readFileSync(p, "utf8"); } catch { return null; }
};

/** Files the owner wrote, which `start` leaves alone. */
export const foreign = (m: Manager, which: readonly Service[]): Service[] =>
  which.filter((s) => {
    const now = read(m.file(s));
    return now !== null && !now.includes(MARK);
  });

export function write(m: Manager, s: Service): void {
  mkdirSync(dirname(m.file(s)), { recursive: true });
  writeFileSync(m.file(s), m.content(s));
  chmodSync(m.file(s), 0o600);
}
