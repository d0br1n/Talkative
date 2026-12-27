// The parts Talkative is made of on this computer, and where each one is.
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { homeDir } from "../config";
import type { Sys } from "./system";

/** The program's own folder: `~/.talkative/app` when it was installed by a plugin, or a checkout. */
export const APP = join(import.meta.dir, "..", "..");

export const paths = () => ({
  models: join(homeDir(), "models"),
  venv: join(homeDir(), "venv"),
  livekit: join(homeDir(), "bin", "livekit-server"),
  launcher: join(homeDir(), "bin", "talkative"),
  logs: join(homeDir(), "logs"),
});

const word = (path: string): string => (/\s/.test(path) ? `"${path}"` : path);
/** What the owner types to run this program. */
export const program = (sys: Sys): string => {
  const { launcher } = paths();
  if (!sys.exists(launcher)) return `bun ${word(join(APP, "src", "main.ts"))}`;
  return homeDir() === join(homedir(), ".talkative") ? "~/.talkative/bin/talkative" : word(launcher);
};

/** This computer has the address now. */
export const hasAddress = (sys: Sys, address: string): boolean => address.startsWith("127.") || sys.addresses().includes(address);

/** The voice side belongs to this computer. Its address does not tell when Tailscale is off or gave another; its keys do, which stay here. */
export const isVoiceSide = (sys: Sys, bind: string): boolean => hasAddress(sys, bind) || sys.exists(join(homeDir(), "keys.json"));

interface Download { url: string; sha256: string; mb: number }

const SHERPA = "https://github.com/k2-fsa/sherpa-onnx/releases/download";
/** The folders of `VOICE`, and of `RESEARCH_VOICE`, which is not downloaded any more. */
export const VOICE_MODEL = "vits-piper-en_US-kristin-medium";
export const RESEARCH_MODEL = "vits-piper-en_US-lessac-medium";
/** The two the voice side uses, by the folder each unpacks to. */
export const MODELS: Record<string, Download> = {
  "sherpa-onnx-moonshine-base-en-int8": { url: `${SHERPA}/asr-models/sherpa-onnx-moonshine-base-en-int8.tar.bz2`, sha256: "21870cecaa2e44e4e2bf63e02d1072bed183ccd10284871353bd9d24dad14e5e", mb: 251 },
  [VOICE_MODEL]: { url: `${SHERPA}/tts-models/${VOICE_MODEL}.tar.bz2`, sha256: "c2206f572df2956c50b1ae3367eebce3853c663e890cba8048cd62b1e4dbe6c7", mb: 67 },
};

const LIVEKIT = "https://github.com/livekit/livekit/releases/download/v1.13.11/livekit_1.13.11_linux_";
/** There is no build for the Mac: Homebrew has one. The version is the one of `LIVEKIT_IMAGE`. */
const LIVEKIT_BUILDS: Record<string, Download> = {
  "linux-x64": { url: `${LIVEKIT}amd64.tar.gz`, sha256: "1e9ee90ca301e1842b2887fc77cb122759756a9c8aeb4334ee91de3325ec43fb", mb: 19 },
  "linux-arm64": { url: `${LIVEKIT}arm64.tar.gz`, sha256: "2af6ce091d6b3c79d1677f8ff1bbb91a8007f40b2325c059b52d38383c0830b6", mb: 18 },
};

/** The one folder with the models, for the setup and the voice side: beside the configuration, or in a checkout that has one. */
export const modelsFolder = (exists: (path: string) => boolean): string =>
  [paths().models, join(APP, "models")].find(exists) ?? paths().models;

/** The model's folder, where the voice side finds it. */
export function modelDir(sys: Sys, name: string): string | null {
  const dir = join(modelsFolder(sys.exists), name);
  return sys.exists(dir) ? dir : null;
}

/** The server that carries the sound: ours, or one installed otherwise. */
export function livekitCommand(sys: Sys): string | null {
  return sys.exists(paths().livekit) ? paths().livekit : (sys.which("livekit-server") ?? ["/opt/homebrew/bin/livekit-server", "/usr/local/bin/livekit-server"].find((p) => sys.exists(p)) ?? null);
}

export function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path).on("data", (d) => hash.update(d)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
  });
}

/** Download and unpack beside the target, then move it there: an interrupted run leaves nothing half done. */
async function unpack(sys: Sys, d: Download, member: string, target: string): Promise<void> {
  mkdirSync(dirname(target), { recursive: true });
  // what a run that was killed left behind; a younger one may still be running
  for (const name of readdirSync(dirname(target)).filter((n) => n.startsWith(".fetch-"))) {
    const old = join(dirname(target), name);
    if ((statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < Date.now() - 3_600_000) rmSync(old, { recursive: true, force: true });
  }
  const tmp = mkdtempSync(join(dirname(target), ".fetch-"));
  try {
    const archive = join(tmp, basename(d.url));
    const got = await sys.run(["curl", "-fsSL", "--retry", "3", "--connect-timeout", "20", "--speed-limit", "1000", "--speed-time", "60", "-o", archive, d.url], { timeoutMs: 1_800_000 });
    if (got.code !== 0) throw new Error(`could not download ${d.url}: ${got.err.trim()}`);
    const sum = await sha256(archive);
    if (sum !== d.sha256) throw new Error(`${d.url} is not the file this version was tested with (sha256 ${sum}); nothing was installed`);
    const out = await sys.run(["tar", "-xf", archive, "-C", tmp], { timeoutMs: 300_000 });
    if (out.code !== 0) throw new Error(`could not unpack ${basename(archive)}: ${out.err.trim()}`);
    if (!sys.exists(target)) renameSync(join(tmp, member), target);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export async function fetchModels(sys: Sys, say: (s: string) => void): Promise<void> {
  const folder = modelsFolder(sys.exists);
  await Promise.all(Object.entries(MODELS).filter(([name]) => !modelDir(sys, name)).map(async ([name, d]) => {
    say(`Downloading ${name} (${d.mb} MB)`);
    await unpack(sys, d, name, join(folder, name));
    say(`Got ${name}`);
  }));
}

/** Get the LiveKit server. False when the owner has to: there is no build for this computer. */
export async function fetchLivekit(sys: Sys, say: (s: string) => void): Promise<boolean> {
  if (livekitCommand(sys)) return true;
  const build = LIVEKIT_BUILDS[`${sys.platform}-${sys.arch}`];
  if (!build) return false;
  say(`Downloading LiveKit (${build.mb} MB)`);
  await unpack(sys, build, "livekit-server", paths().livekit);
  return true;
}

/** The Python the voice side runs, with what it needs and nothing of the benchmarks. */
export async function installSpeech(sys: Sys, say: (s: string) => void): Promise<string> {
  const python = join(paths().venv, "bin", "python");
  const uv = [join(homeDir(), "bin", "uv")].find((p) => sys.exists(p)) ?? sys.which("uv");
  if (!uv) throw new Error("uv is not installed: run the plugin's install script again, or see https://docs.astral.sh/uv/");
  say("Installing the speech engine");
  // all of it stays in the one folder: a Python that uv has to fetch, and no cache
  const r = await sys.run([uv, "sync", "--project", APP, "--frozen", "--no-default-groups", "--no-install-project", "--no-cache"], {
    env: { UV_PROJECT_ENVIRONMENT: paths().venv, UV_PYTHON_INSTALL_DIR: join(homeDir(), "python") }, timeoutMs: 900_000,
  });
  if (r.code !== 0) throw new Error(`could not install the speech engine: ${r.err.trim()}`);
  say("Installed the speech engine");
  return python;
}

/** It can load the speech engine. */
export async function speechWorks(sys: Sys, python: string): Promise<boolean> {
  return sys.exists(python) && (await sys.run([python, "-c", "import numpy, sherpa_onnx"], { timeoutMs: 30_000 })).code === 0;
}
