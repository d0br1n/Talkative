// The plugin is one folder for every harness: these keep its many manifests saying the same.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { LIVEKIT_IMAGE } from "../src/voice/livekit";
import { DEFAULT_PAIR_PORT } from "../src/shared/pair-link";
import { LIVE_PORT } from "../src/config";

const ROOT = join(import.meta.dir, "..");
const PLUGIN = join(ROOT, "plugins", "talkative");
const text = (path: string) => readFileSync(join(ROOT, path), "utf8");
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return lstatSync(p).isDirectory() ? files(p) : [p];
});
const ALL = files(PLUGIN);
const MANIFESTS = ALL.filter((f) => f.endsWith("plugin.json"));

test("every manifest gives the same name, version, description and licence, and so does the installer", () => {
  expect(MANIFESTS.length).toBeGreaterThanOrEqual(3);
  const all = MANIFESTS.map((f) => JSON.parse(readFileSync(f, "utf8")));
  for (const key of ["name", "version", "description", "license"]) expect(new Set(all.map((m) => m[key])).size).toBe(1);
  expect(text("plugins/talkative/skills/talkative-setup/scripts/install.sh")).toContain(`\nVERSION=${all[0].version}\n`);
  // a release is made of the app's version, and the installer gets the one of the plugin's
  expect(text("ios/project.yml")).toContain(`\n    MARKETING_VERSION: "${all[0].version}"\n`);
});

test("every place that names Talkative's own licence says the GNU GPL, version 3", () => {
  const says: Record<string, string | undefined> = {};
  for (const f of ["package.json", "plugins/talkative/package.json", ...MANIFESTS.map((f) => relative(ROOT, f))]) says[f] = JSON.parse(text(f)).license;
  for (const f of ["pyproject.toml", ...ALL.filter((f) => f.endsWith("SKILL.md")).map((f) => relative(ROOT, f))]) says[f] = /^license(?: = |: )"?([^"\n]+)"?$/m.exec(text(f))?.[1];
  expect(says).toEqual(Object.fromEntries(Object.keys(says).map((f) => [f, "GPL-3.0-only"])));
  // the text may not be changed, so nothing of ours is in it; the plugin is installed without the rest and has its own
  for (const f of ["LICENSE", "plugins/talkative/LICENSE"]) {
    expect([f, createHash("sha256").update(readFileSync(join(ROOT, f))).digest("hex")]).toEqual([f, "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986"]);
  }
  for (const f of ["README.md", "plugins/talkative/README.md"]) expect(text(f)).toContain("under the [GNU GPL, version 3](LICENSE)");
  expect(text("site/index.html").match(/GNU GPL, version 3\./g)?.length).toBe(2);
});

test("every marketplace points at the plugin", () => {
  for (const f of [".claude-plugin/marketplace.json", ".cursor-plugin/marketplace.json", ".agents/plugins/marketplace.json"]) {
    const [p] = JSON.parse(text(f)).plugins;
    expect(p.name).toBe("talkative");
    expect(existsSync(join(ROOT, typeof p.source === "string" ? p.source : p.source.path, "skills"))).toBe(true);
  }
});

test("a path a manifest names is in the plugin", () => {
  for (const f of MANIFESTS) {
    for (const [, path] of readFileSync(f, "utf8").matchAll(/"(\.\/[^"]+)"/g)) expect(existsSync(join(PLUGIN, path!))).toBe(true);
  }
});

test("Codex drops symlinks, and reads a manifest at the plugin's root before its own", () => {
  expect(ALL.filter((f) => lstatSync(f).isSymbolicLink())).toEqual([]);
  expect(existsSync(join(PLUGIN, "plugin.json"))).toBe(false);
});

test("the skills use only what every harness reads, and name only files that are there", () => {
  const skills = ALL.filter((f) => f.endsWith("SKILL.md"));
  expect(skills.map((f) => relative(PLUGIN, f)).sort()).toEqual(["skills/talkative-pair/SKILL.md", "skills/talkative-setup/SKILL.md", "skills/talkative-status/SKILL.md"]);
  for (const f of skills) {
    const [, head, body] = readFileSync(f, "utf8").split(/^---$/m) as [string, string, string];
    const fields = head.trim().split("\n").map((l) => l.split(":")[0]!);
    expect(fields.filter((k) => !["name", "description", "license", "compatibility", "metadata"].includes(k))).toEqual([]);
    expect(f).toContain(`/${/^name: (.+)$/m.exec(head)![1]}/SKILL.md`);
    expect(/^description: (.+)$/m.exec(head)![1]!.length).toBeLessThan(1024);
    // no harness agrees with the next on the name of the plugin's folder
    expect(body).not.toContain("PLUGIN_ROOT");
    for (const [, path] of body.matchAll(/`((?:\.\.|scripts|references)\/[^` ]+)`/g)) {
      if (path!.endsWith("/")) continue;
      expect(existsSync(join(f, "..", path!))).toBe(true);
    }
  }
  expect(statSync(join(PLUGIN, "skills/talkative-setup/scripts/install.sh")).mode & 0o111).toBeTruthy();
});

test("Claude Code's module uses nothing that a team's login keeps from it", () => {
  // `cc-plugin-sec-default` passes these over in a module the user installed: ordinary hooks do that part
  expect(text("plugins/talkative/claude/register.ts")).not.toMatch(/on\('(classic\.|prompt\.(compose|section|context|attachment)|skill\.prompt|session\.compact|settings\.read)/);
  const hooks = JSON.parse(text("plugins/talkative/claude/hooks.json"));
  expect(Object.keys(hooks.hooks)).toEqual(["PermissionRequest", "UserPromptSubmit", "Stop"]);
});

test("the installer verifies each program it downloads", () => {
  const sh = text("plugins/talkative/skills/talkative-setup/scripts/install.sh");
  expect(sh.match(/(bun|uv)_sum=[0-9a-f]{64}/g)!.length).toBe(9);
  expect(sh).not.toContain("sudo ");
});

test("the help for problems names the ports and versions in use", () => {
  const help = text("plugins/talkative/skills/talkative-setup/references/problems.md");
  expect(help).toContain(`7880 and ${DEFAULT_PAIR_PORT}`);
  // sessions in terminals are for this computer alone
  expect(help).not.toContain(String(LIVE_PORT));
  expect(text("src/setup/parts.ts")).toContain(LIVEKIT_IMAGE.split(":v")[1]!);
});
