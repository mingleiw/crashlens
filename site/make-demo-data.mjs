// Generates site/demo-data.json: real crashlens reports for the demo's
// preloaded bugs. Run after `npm run build`, from the repo root:
//
//   node site/make-demo-data.mjs [--check] [--source DIR] [--core CORE --binary BIN]
//
// Without --source or --core/--binary, existing source snippets/blame on the
// worker reports and the precomputed core sample are preserved while every
// report and rendered Markdown is refreshed from the current pipeline.
// --check verifies the committed site/demo-data.json is up to date.
//
// --source points at a git checkout containing the sample shop.py so the
// Python reports include code and blame; --core/--binary add the native crash
// behind the demo's "Try a sample core dump" button (needs REA and
// REA_PWNTOOLS_PYTHON, like the CLI). Only the report is published, never the
// core: build site/sample/parser.c and capture the core with an empty
// environment (`env -i ./parser config.ini`) so the report shows nothing local.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { toCoreIssue } from "../dist/src/coreIssue.js";
import { parseFailure } from "../dist/src/failure.js";
import { toFailureIssue } from "../dist/src/failureIssue.js";
import { renderIssueMarkdown } from "../dist/src/issue.js";
import { resolveReaCommand } from "../dist/src/rea.js";
import { attachSource } from "../dist/src/source.js";
import { triage } from "../dist/src/triage.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outPath = join(root, "site", "demo-data.json");
const fixture = (name) => readFileSync(join(root, "test", "fixtures", name), "utf8");
const { values } = parseArgs({
  options: {
    check: { type: "boolean", default: false },
    source: { type: "string" },
    core: { type: "string" },
    binary: { type: "string" },
  },
});

const existing = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : { issues: [], sample: undefined };
const existingByName = new Map((existing.issues ?? []).map((item) => [item.name, item]));

/** [file name shown in the demo, fixture path] */
const SAMPLES = [
  ["api.log", "failures/node-undef.txt"],
  ["order-service.asan.log", "failures/asan-uaf.txt"],
  ["billing.log", "failures/java-cause.txt"],
  ["shop-go.log", "panics/go-nil.txt"],
  ["worker-1.log", "failures/py-none.txt"],
  ["worker-2.log", "failures/py-none.txt"],
  ["worker-3.log", "failures/py-none.txt"],
];

const issues = [];
let id = 0;
const entry = (name, issue) => {
  id += 1;
  return { id: `sample-${id}`, name, at: "2026-10-15T02:14:00.000Z", issue, markdown: renderIssueMarkdown(issue) };
};
const add = (name, issue) => issues.push(entry(name, issue));

for (const [name, path] of SAMPLES) {
  const text = fixture(path);
  const parsed = parseFailure(text);
  if (!parsed.ok) throw new Error(`${path}: ${parsed.error.message}`);
  let issue = toFailureIssue(parsed.value, name, text);
  if (values.source && name.startsWith("worker")) issue = await attachSource(issue, values.source);
  else if (!values.source && name.startsWith("worker")) issue = preserveSource(issue, existingByName.get(name)?.issue);
  add(name, scrub(issue, values.source ? [[values.source, "~/code/shop"]] : []));
}

let sample;
if (values.core && values.binary) {
  const result = await triage({ corePath: values.core, binaryPath: values.binary, rea: resolveReaCommand(), gdb: "gdb" });
  if (!result.ok) throw new Error(result.error.message);
  const shown = [[values.core, "parser.core"], [values.binary, basename(values.binary)]];
  sample = entry("parser.core", scrub(toCoreIssue(result.value), shown));
} else if (existing.sample) {
  sample = entry(existing.sample.name, existing.sample.issue);
}

const expected = `${JSON.stringify({ issues, sample }, (_k, v) => (typeof v === "bigint" ? `0x${v.toString(16)}` : v), 1)}\n`;
if (values.check) {
  const actual = existsSync(outPath) ? readFileSync(outPath, "utf8") : null;
  if (actual !== expected) {
    console.error("site/demo-data.json is stale. Run `npm run build && node site/make-demo-data.mjs` and commit it.");
    process.exit(1);
  }
  console.log(`site/demo-data.json matches current pipeline (${issues.length} samples${sample ? " + core sample" : ""})`);
} else {
  writeFileSync(outPath, expected);
  console.log(`wrote ${issues.length} sample reports`);
}

/** Keep attached code/blame sections from the previous worker report when --source is not passed. */
function preserveSource(issue, previous) {
  if (!previous) return issue;
  const lead = previous.sections.filter((s) => s.heading === "Hypotheses to check first" || s.heading === "Where the bad value came from");
  const code = previous.sections.filter((s) => s.heading.startsWith("Code: ") || s.heading === "Last change to these lines");
  const sourceEvidence = previous.evidence.filter((e) => e.startsWith("Source:"));
  if (lead.length === 0 && code.length === 0 && sourceEvidence.length === 0) return issue;
  const at = issue.sections.findIndex((s) => s.heading === "Stack trace" || s.heading === "Backtrace");
  const merged = [...issue.sections];
  merged.splice(at === -1 ? 0 : at + 1, 0, ...code);
  return { ...issue, sections: [...lead, ...merged], evidence: [...issue.evidence, ...sourceEvidence] };
}

/** Replace local paths with the names a visitor should see. */
function scrub(issue, replacements) {
  let text = JSON.stringify(issue, (_k, v) => (typeof v === "bigint" ? `0x${v.toString(16)}` : v));
  for (const [from, to] of replacements) text = text.replaceAll(from, to);
  return JSON.parse(text);
}
