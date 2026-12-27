// The iPhone app carries the licence texts of everything that is in it.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const text = (path: string) => readFileSync(join(ROOT, path), "utf8");
const PROJECT = text("ios/project.yml");
const NOTICES = text("THIRD_PARTY_NOTICES.md");

test("the project puts the licence and the notices into the app", () => {
  for (const f of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    expect(existsSync(join(ROOT, f))).toBe(true);
    expect(PROJECT).toContain(`\n      - path: ../${f}\n        buildPhase: resources\n`);
  }
});

test("the notices name every package of the app, in the version it has", () => {
  const block = PROJECT.match(/^packages:\n((?: .*\n)+)/m)![1]!;
  const packages = block.split(/^  (?=\w)/m).filter(Boolean);
  expect(packages.length).toBeGreaterThanOrEqual(2);
  for (const p of packages) {
    // a folder of this repository is our own code
    if (/^    path: /m.test(p)) continue;
    const url = p.match(/^    url: (\S+)$/m)![1]!;
    const version = p.match(/^    exactVersion: (\S+)$/m)![1]!;
    const row = NOTICES.split("\n").find((l) => l.startsWith("|") && l.includes(`| ${url} |`));
    expect(row).toContain(` ${version} |`);
  }
});

test("every licence text stands between its own fences, as the app reads it", () => {
  const fences = NOTICES.split("\n").filter((l) => l.startsWith("```"));
  expect(fences.length % 2).toBe(0);
  fences.forEach((f, i) => expect(f).toBe(i % 2 ? "```" : "```text"));
});
