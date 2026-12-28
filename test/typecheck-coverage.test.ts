import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isRecord } from "../src/result.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKIP_DIRS = new Set([".git", "node_modules", "dist"]);

function listRepoTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    const rel = relative(root, full).replaceAll("\\", "/");
    if (rel === "bench/cases") continue;
    if (entry.isDirectory()) out.push(...listRepoTsFiles(full));
    else if (entry.name.endsWith(".ts")) out.push(rel);
  }
  return out.sort();
}

function typecheckConfigPath(): string {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.ok(isRecord(pkg) && isRecord(pkg["scripts"]), "package.json must have a scripts object");
  const script = pkg["scripts"]["typecheck"];
  assert.equal(typeof script, "string", "package.json must define scripts.typecheck");
  assert.match(script as string, /\btsc\b/, "scripts.typecheck must run tsc");
  const match = /(?:^|\s)(?:-p|--project)(?:\s+|=)(\S+)/.exec(script as string);
  return match?.[1] ?? "tsconfig.json";
}

describe("typecheck coverage", () => {
  it("covers every .ts file in the repo with `npm run typecheck`", () => {
    const configRel = typecheckConfigPath();
    const configPath = resolve(root, configRel);
    const read = ts.readConfigFile(configPath, (path) => readFileSync(path, "utf8"));
    assert.equal(
      read.error,
      undefined,
      read.error === undefined ? "" : ts.flattenDiagnosticMessageText(read.error.messageText, "\n"),
    );

    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(configPath));
    assert.deepEqual(
      parsed.errors.map((e) => ts.flattenDiagnosticMessageText(e.messageText, "\n")),
      [],
      `Invalid TypeScript config ${configRel}`,
    );

    const covered = new Set(parsed.fileNames.map((file) => relative(root, file).replaceAll("\\", "/")));
    const uncovered = listRepoTsFiles(root).filter((file) => !covered.has(file));

    assert.deepEqual(
      uncovered,
      [],
      `TypeScript files not covered by \`npm run typecheck\` (${configRel}): ${uncovered.join(", ")}. Include them in ${configRel} so esbuild-bundled or helper .ts files cannot skip tsc.`,
    );
  });
});
