// Rules that keep crashlens trustworthy, checked here instead of written down.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { analyzeText } from "../src/analyze.js";
import { detectFile } from "../src/fileKind.js";
import { inspectWithGdb } from "../src/gdb.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const srcDir = join(root, "src");
const read = (path: string) => readFileSync(join(root, path), "utf8");

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out.sort();
}

function walk(dir: string, skip: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (skip.has(entry.name)) continue;
    if (entry.isDirectory()) out.push(...walk(path, skip));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

const srcFiles = listTsFiles(srcDir);

describe("crashlens never runs the program it analyzes", () => {
  it("starts processes only from the modules that run fixed tools", () => {
    // rea.ts runs REA, gdb.ts runs gdb on the core, disasm.ts runs objdump,
    // source.ts runs git. None of them executes the analyzed binary.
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
      `${offenders.join(", ")} imports child_process. crashlens must never run the analyzed program: ` +
        "run tools through rea.ts, gdb.ts, disasm.ts or source.ts, or get a new module reviewed and add it here.",
    );
  });

  it("opens the core in gdb with scripts and debuginfod off, and never starts the program", async () => {
    const gdb = readFileSync(join(srcDir, "gdb.ts"), "utf8");
    for (const required of ['"-batch"', '"-nx"', '"set auto-load off"', '"set debuginfod enabled off"'])
      assert.ok(gdb.includes(required), `src/gdb.ts must pass ${required} to gdb so it never runs target code or fetches symbols over the network.`);
    assert.doesNotMatch(
      gdb,
      /["'](?:-ex|-iex)["']\s*,\s*["'](?:run|start|continue)\b/,
      "src/gdb.ts must never pass run/start/continue to gdb.",
    );

    const dir = mkdtempSync(join(tmpdir(), "crashlens-gdb-"));
    const fake = join(dir, "gdb");
    const log = join(dir, "argv.json");
    writeFileSync(fake, `#!/bin/sh\nnode -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))' ${JSON.stringify(log)} "$@"\n`);
    chmodSync(fake, 0o755);
    await inspectWithGdb("/bin/app", "/tmp/core", fake);
    const argv = JSON.parse(readFileSync(log, "utf8")) as string[];
    const commands = argv.filter((_, i) => argv[i - 1] === "-ex" || argv[i - 1] === "-iex");
    for (const required of ["-batch", "-nx"]) assert.ok(argv.includes(required), `gdb must run with ${required}`);
    for (const required of ["set auto-load off", "set debuginfod enabled off"])
      assert.ok(commands.includes(required), `gdb must run with -iex "${required}"`);
    const starts = commands.filter((c) => /^(run|r|start|starti|attach|call|print .*\()\b/.test(c));
    assert.deepEqual(starts, [], "gdb commands must only read the core, never run code");
    assert.deepEqual(argv.slice(-3), ["--", "/bin/app", "/tmp/core"], "the core is passed as gdb's positional core file");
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
});

describe("crashlens sends nothing anywhere unless asked", () => {
  it("imports the Anthropic SDK only from src/ai.ts, which runs only with --ai", () => {
    const offenders: string[] = [];
    for (const file of srcFiles) {
      const rel = relative(root, file).replaceAll("\\", "/");
      if (rel === "src/ai.ts") continue;
      const text = readFileSync(file, "utf8");
      if (/["']@anthropic-ai\/sdk(?:\/[^"']*)?["']/.test(text)) offenders.push(rel);
    }
    assert.deepEqual(offenders, [], "only src/ai.ts may talk to the Anthropic API; route other callers through it");
  });

  it("uses REA through its CLI only, never its internals", () => {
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
      "crashlens runs REA's public CLI (scripts/rea.mjs) and parses its JSON; parse new facts in rea.ts or propose them upstream",
    );
  });
});

describe("signatures stay the same for the same bug", () => {
  it("ignore directories and addresses in every text fixture", () => {
    const dirs = ["test/fixtures/failures", "test/fixtures/panics"];
    let checked = 0;
    for (const dir of dirs)
      for (const file of readdirSync(join(root, dir))) {
        const text = read(`${dir}/${file}`);
        const original = analyzeText(text, file);
        if (!original.ok) continue;
        const moved = text
          // Move the project's own folders; library locations decide which frames are "yours".
          .replace(/(?<=^|[\s"'(=:])\/(?:[\w.@+-]+\/)+/gm, (folder) =>
            /^\/(usr|rustc|opt|nix)\/|site-packages|node_modules|\/go\/|\/lib\/python/.test(folder) ? folder : "/srv/build-7/",
          )
          .replace(/0x[0-9a-f]{6,}/gi, (hex) => `0x${(BigInt(hex) + 0x1000n).toString(16)}`);
        const again = analyzeText(moved, file);
        assert.ok(again.ok, `${file} stopped parsing after moving paths and addresses`);
        assert.equal(again.issue.signature, original.issue.signature, `${file}: the signature must not include paths or addresses`);
        checked++;
      }
    assert.ok(checked >= 30, `expected to check the text fixtures, checked ${checked}`);
  });
});

describe("the repository holds no private data", () => {
  const skip = new Set([".git", "node_modules", "dist"]);

  it("has no core dumps or executables", async () => {
    const found: string[] = [];
    for (const file of walk("", skip)) {
      if (statSync(join(root, file)).size < 18) continue;
      const kind = (await detectFile(join(root, file))).kind;
      if (kind === "core" || kind === "binary") found.push(`${file} (${kind})`);
    }
    assert.deepEqual(found, [], "core dumps hold process memory and binaries are build output: keep them out of the repo");
  });

  it("has no API keys or tokens", () => {
    const secret = /\b(sk-ant-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16})\b/;
    const found = walk("", skip)
      .filter((f) => !/\.(png|jpe?g|gif|ico|woff2?)$/.test(f))
      .filter((f) => secret.test(readFileSync(join(root, f), "latin1")));
    assert.deepEqual(found, [], "remove the key and rotate it");
  });

  it("uses /home/dev in captured fixtures, never a real home folder", () => {
    const found = walk("test/fixtures", new Set()).flatMap((f) =>
      [...readFileSync(join(root, f), "latin1").matchAll(/\/(?:home|Users)\/([A-Za-z0-9._-]+)/g)]
        .filter((m) => m[1] !== "dev")
        .map((m) => `${f}: ${m[0]}`),
    );
    assert.deepEqual(found, [], "anonymize captured output: replace the home folder with /home/dev");
  });
});

describe("the agent plugin ships the current code", () => {
  it("plugin/crashlens.mjs matches a fresh build of src/", () => {
    const run = spawnSync(process.execPath, [join(root, "scripts", "build-plugin.mjs"), "--check"], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  });
});

describe("the Ask AI model still describes the code", () => {
  it("covered code is unchanged since the model was last checked", () => {
    // verification/serve-ai/AskAi.tla models these parts; its comments map each step to the code.
    const server = read("src/server.ts");
    const page = read("src/web/page.ts");
    const between = (text: string, from: string, to: string) => {
      const start = text.indexOf(from);
      const end = text.indexOf(to, start);
      assert.ok(start >= 0 && end > start, `cannot find ${from} … ${to}; update this test with the model`);
      return text.slice(start, end);
    };
    const covered = [
      between(server, '"POST /api/ai"', '"POST /api/clear"'),
      between(server, '"POST /api/clear"', "};\n"),
      between(server, "const asking", "\n"),
      between(page, "var hasAi", "actions.appendChild(copy)"),
    ].join("\n");
    const sha = createHash("sha256").update(covered).digest("hex");
    const recorded = read("verification/serve-ai/covered.sha256").trim();
    assert.equal(
      sha,
      recorded,
      "the code modeled by verification/serve-ai/AskAi.tla changed. Make the model say what the code now does " +
        "(one step = the code between two awaits), run verification/serve-ai/check.sh, and on a broken rule replay " +
        "the steps on the real server: fix the code if they happen, the model if they can't. Never weaken " +
        "OneSuggestion or OneApiCall to pass. Then write the new hash to verification/serve-ai/covered.sha256.",
    );
  });
});
