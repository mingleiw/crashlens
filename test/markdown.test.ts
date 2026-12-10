import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { renderBatchMarkdown } from "../src/batch.js";
import { toCoreIssue } from "../src/coreIssue.js";
import { parseFailure } from "../src/failure.js";
import { toFailureIssue } from "../src/failureIssue.js";
import { renderIssueMarkdown } from "../src/issue.js";
import { serveMcp } from "../src/mcp.js";
import type { TriageReport } from "../src/triage.js";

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

function isRegexPatternArg(node: ts.Node): boolean {
  const parent = node.parent;
  if (parent === undefined || (!ts.isNewExpression(parent) && !ts.isCallExpression(parent))) return false;
  return ts.isIdentifier(parent.expression) && parent.expression.text === "RegExp" && parent.arguments?.[0] === node;
}

function stepBackticks(openTicks: number, text: string): number {
  for (const match of text.matchAll(/`+/g)) {
    const len = match[0].length;
    if (openTicks === 0) openTicks = len;
    else if (len === openTicks) openTicks = 0;
  }
  return openTicks;
}

describe("Markdown code spans and fences", () => {
  it("never interpolates values inside raw backtick spans or fences in src/", () => {
    const offenders = new Set<string>();
    for (const file of listTsFiles(srcDir)) {
      const rel = relative(root, file).replaceAll("\\", "/");
      const sf = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
      const visit = (node: ts.Node) => {
        if (ts.isTemplateExpression(node) && !isRegexPatternArg(node)) {
          let openTicks = stepBackticks(0, node.head.text);
          for (const span of node.templateSpans) {
            if (openTicks > 0) offenders.add(`${rel}:${lineOf(span.expression.getStart(sf))}`);
            openTicks = stepBackticks(openTicks, span.literal.text);
          }
        } else if (
          rel !== "src/issue.ts" &&
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.PlusToken
        ) {
          for (const side of [node.left, node.right]) {
            if ((ts.isStringLiteral(side) || ts.isNoSubstitutionTemplateLiteral(side)) && side.text.includes("`")) {
              offenders.add(`${rel}:${lineOf(node.getStart(sf))}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    assert.deepEqual(
      [...offenders],
      [],
      `Raw backtick interpolation in src/: ${[...offenders].join(", ")}. Use inlineCode(...) or fenceFor(...) from ./issue.js instead.`,
    );
  });

  it("escapes backticks in failure rule explanations and input names", () => {
    const rust = [
      "thread 'main' panicked at src/main.rs:10:5:",
      "called `Result::unwrap()` on an `Err` value: ParseError(\"bad `token`\")",
    ].join("\n");
    const parsedRust = parseFailure(rust);
    assert.equal(parsedRust.ok, true);
    const rustIssue = toFailureIssue(parsedRust.value, "crash`1.log", rust);
    assert.ok(
      rustIssue.cause.includes("`` ParseError(\"bad `token`\") ``"),
      `expected escaped Rust Err explanation, got: ${rustIssue.cause}`,
    );
    assert.ok(
      rustIssue.evidence.some((e) => e.includes("Input: `` crash`1.log ``")),
      `expected escaped input path in evidence, got: ${rustIssue.evidence.join("; ")}`,
    );

    const node = [
      "TypeError: Cannot read properties of undefined (reading 'foo`bar')",
      "    at run (/app/index.js:12:5)",
    ].join("\n");
    const parsedNode = parseFailure(node);
    assert.equal(parsedNode.ok, true);
    const nodeIssue = toFailureIssue(parsedNode.value, "node.log", node);
    assert.ok(
      nodeIssue.cause.includes("`` .foo`bar ``"),
      `expected escaped Node property name, got: ${nodeIssue.cause}`,
    );
  });

  it("escapes backticks in batch markdown tables, file lists, and skipped entries", () => {
    const rust = "thread 'main' panicked at src/main.rs:10:5:\nboom";
    const parsed = parseFailure(rust);
    assert.equal(parsed.ok, true);
    const issue = { ...toFailureIssue(parsed.value, "a`b.log", rust), where: "fn`1" };
    const md = renderBatchMarkdown({
      directory: "/tmp/crashes",
      failures: 1,
      groups: [{ signature: issue.signature, files: ["dir/a`b.log"], issue }],
      skipped: [{ file: "skip`1.txt", reason: "unreadable" }],
    });
    assert.ok(md.includes("| `` fn`1 `` |"), `expected escaped where cell, got:\n${md}`);
    assert.ok(md.includes("Files: `` dir/a`b.log ``"), `expected escaped file list, got:\n${md}`);
    assert.ok(md.includes("- `` skip`1.txt ``: unreadable"), `expected escaped skipped path, got:\n${md}`);
  });

  it("escapes backticks in core issue fields, headings, and evidence", () => {
    const report: TriageReport = {
      corePath: "/tmp/core`1",
      binaryPath: "/tmp/app`bin",
      program: "app`bin",
      crash: {
        evidenceId: "ev_crash",
        coreSha256: "c".repeat(64),
        historicalPid: 42,
        registers: [],
        signal: { number: 11, code: 1, faultAddress: 0n },
        loadSegments: [],
        ntFileDescriptor: null,
        limitations: [],
      },
      layout: {
        evidenceId: "ev_layout",
        binarySha256: "b".repeat(64),
        imageType: "ET_DYN",
        loadSegments: [],
        functions: [],
        mitigations: null,
      },
      gdb: { status: "unavailable" },
      buildId: { binary: null, core: null, status: "unknown" },
      pc: 0x1000n,
      faultLocation: { kind: "binary-function", module: "app`bin", symbol: { name: "bad`fn", value: 0x1000n, size: 0x20n }, symbolOffset: 0n, moduleOffset: 0x1000n },
      frames: [
        {
          index: 0,
          address: 0x1000n,
          location: { kind: "binary-function", module: "app`bin", symbol: { name: "bad`fn", value: 0x1000n, size: 0x20n }, symbolOffset: 0n, moduleOffset: 0x1000n },
          gdbFunction: null,
          source: "src/a`b.c:9",
        },
      ],
      firstOwnFrame: {
        index: 0,
        address: 0x1000n,
        location: { kind: "binary-function", module: "app`bin", symbol: { name: "bad`fn", value: 0x1000n, size: 0x20n }, symbolOffset: 0n, moduleOffset: 0x1000n },
        gdbFunction: null,
        source: "src/a`b.c:9",
      },
      instructions: [],
      focus: { name: "bad`fn", start: 0x1000n, end: 0x1020n, target: 0x1000n, reason: "fault", fromUnwindTables: false },
      disassembly: [{ address: 0x1000n, text: "nop", marked: true }],
      decompiled: [{ name: "bad`fn", address: 0x1000n, role: "crash", pseudocode: "void f() {}", provider: "ghidra", evidenceId: "ev_dec" }],
      relevantRegisters: [],
      nullCall: null,
      classification: {
        kind: "null-pointer-dereference",
        title: "NULL pointer dereference",
        signalName: "SIGSEGV",
        explanation: "Dereferenced NULL.",
        nextSteps: [],
        confidence: "high",
      },
      warnings: [],
      limitations: [],
      signature: "deadbeef1234",
    };

    const md = renderIssueMarkdown(toCoreIssue(report));
    assert.ok(md.includes("## Function around the fault: `` bad`fn ``"), `expected escaped focus heading:\n${md}`);
    assert.ok(md.includes("`` app`bin `` crashed with"), `expected escaped program in summary:\n${md}`);
    assert.ok(md.includes("Core: `` /tmp/core`1 ``"), `expected escaped core path:\n${md}`);
    assert.ok(md.includes("Binary: `` /tmp/app`bin ``"), `expected escaped binary path:\n${md}`);
    assert.ok(md.includes("| Source | `` src/a`b.c:9 `` |"), `expected escaped source fact:\n${md}`);
  });

  it("uses a longer code fence when MCP decompile_function output contains triple backticks", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk) => (written += chunk));
    const fakeRea = [
      "console.log(JSON.stringify({",
      '  evidence_id: "ev-1",',
      '  provider: { id: "ghidra" },',
      '  normalized_result: "void f() {\\n  /* ``` */\\n}"',
      "}));",
    ].join("");
    const done = serveMcp(input, output, {
      rea: { file: process.execPath, args: ["-e", fakeRea] },
      gdb: null,
    });
    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "decompile_function", arguments: { binary_path: "/tmp/app", function: "f" } },
      })}\n`,
    );
    input.end();
    await done;
    const reply = JSON.parse(written.trim()) as { result?: { content?: { text?: string }[]; isError?: boolean } };
    assert.equal(reply.result?.isError, undefined);
    const body = reply.result?.content?.[0]?.text ?? "";
    assert.match(body, /^````c\nvoid f\(\) \{\n  \/\* ``` \*\/\n\}\n````$/m, `expected 4-backtick fence, got:\n${body}`);
  });
});
