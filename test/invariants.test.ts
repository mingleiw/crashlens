// Enforces the safety and architecture boundaries stated in CONTRIBUTING.md.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const srcDir = join(root, "src");

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out.sort();
}

const srcFiles = listTsFiles(srcDir);

describe("safety and architecture invariants", () => {
  it("only allowlisted modules import child_process", () => {
    const allowed = new Set(["src/disasm.ts", "src/gdb.ts", "src/rea.ts", "src/source.ts"]);
    const offenders: string[] = [];
    for (const file of srcFiles) {
      const rel = relative(root, file).replaceAll("\\", "/");
      const text = readFileSync(file, "utf8");
      if (/from\s+["'](?:node:)?child_process["']|require\(\s*["'](?:node:)?child_process["']\s*\)/.test(text) && !allowed.has(rel))
        offenders.push(rel);
    }
    assert.deepEqual(
      offenders,
      [],
      `Unexpected child_process import in: ${offenders.join(", ")}. Route external commands through one of: ${[...allowed].join(", ")}.`,
    );
  });

  it("gdb stays in read-only core-file mode with auto-load and debuginfod disabled", () => {
    const gdb = readFileSync(join(srcDir, "gdb.ts"), "utf8");
    for (const required of ['"-batch"', '"-nx"', '"set auto-load off"', '"set debuginfod enabled off"'])
      assert.ok(gdb.includes(required), `src/gdb.ts must pass ${required} to gdb so it never runs target code or fetches symbols over the network.`);
    assert.doesNotMatch(
      gdb,
      /["'](?:-ex|-iex)["']\s*,\s*["'](?:run|start|continue)\b/,
      "src/gdb.ts must never pass run/start/continue to gdb.",
    );
  });

  it("git invocations in src/source.ts disable repo-configured commands and filters", () => {
    const source = readFileSync(join(srcDir, "source.ts"), "utf8");
    for (const required of ['"core.fsmonitor=false"', '"core.hooksPath=/dev/null"', '"--no-textconv"'])
      assert.ok(
        source.includes(required),
        `src/source.ts must pass ${required} to git so an untrusted repository's config cannot execute commands.`,
      );
    assert.doesNotMatch(
      source,
      /["']--contents["']/,
      "src/source.ts must not pass --contents to git blame (it executes repo clean filters); map lines in memory instead.",
    );
  });

  it("only src/ai.ts imports @anthropic-ai/sdk", () => {
    const offenders: string[] = [];
    for (const file of srcFiles) {
      const rel = relative(root, file).replaceAll("\\", "/");
      if (rel === "src/ai.ts") continue;
      const text = readFileSync(file, "utf8");
      if (/["']@anthropic-ai\/sdk(?:\/[^"']*)?["']/.test(text)) offenders.push(rel);
    }
    assert.deepEqual(
      offenders,
      [],
      `Only src/ai.ts may import @anthropic-ai/sdk; move AI calls from ${offenders.join(", ")} into src/ai.ts.`,
    );
  });

  it("uses REA only through its public CLI, never by importing rea-agents internals", () => {
    const offenders: string[] = [];
    for (const file of srcFiles) {
      const rel = relative(root, file).replaceAll("\\", "/");
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/(?:from|import|require(?:\.resolve)?)\s*\(?\s*["'](rea-agents(?:\/[^"']*)?)["']/g)) {
        const spec = match[1];
        // src/rea.ts resolves package.json only to locate the CLI script.
        if (rel === "src/rea.ts" && spec === "rea-agents/package.json") continue;
        offenders.push(`${rel} (${spec})`);
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `Do not import or resolve rea-agents internals in ${offenders.join(", ")}; invoke the REA CLI via src/rea.ts instead.`,
    );
  });
});
