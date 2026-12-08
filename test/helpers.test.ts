import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { upperFirst } from "../src/rules.js";
import { callArgs, editDistance, escape } from "../src/trace.js";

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

// Distinct domain-specific functions that intentionally share a short local name.
const DOMAIN_HOMONYMS = new Set(["signature"]);

describe("shared helpers stay consolidated", () => {
  it("defines no duplicate top-level helper functions across src/", () => {
    const locations = new Map<string, string[]>();
    for (const file of listTsFiles(srcDir)) {
      const rel = relative(root, file).replaceAll("\\", "/");
      const sf = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false);
      for (const stmt of sf.statements) {
        if (!ts.isFunctionDeclaration(stmt) || stmt.name === undefined) continue;
        const name = stmt.name.text;
        if (DOMAIN_HOMONYMS.has(name)) continue;
        const list = locations.get(name) ?? [];
        list.push(rel);
        locations.set(name, list);
      }
    }

    const duplicates = [...locations.entries()]
      .filter(([, files]) => files.length > 1)
      .map(([name, files]) => `${name} (${files.join(", ")})`);

    assert.deepEqual(
      duplicates,
      [],
      `Duplicate top-level functions in src/: ${duplicates.join("; ")}. Export the helper from one module and import it where needed, or give distinct domain-specific functions distinct names.`,
    );
  });

  it("caps editDistance input length so the shared helper stays bounded", () => {
    assert.equal(editDistance("kitten", "sitting"), 3);
    assert.equal(editDistance("a".repeat(201), "b".repeat(201)), Infinity);
  });

  it("exposes shared callArgs, escape, and upperFirst helpers", () => {
    assert.deepEqual(callArgs("render(a, fn(b, c), d)", "render"), ["a", "fn(b, c)", "d"]);
    assert.equal(new RegExp(`^${escape("a.b[0]+$1")}$`).test("a.b[0]+$1"), true);
    assert.equal(upperFirst("related stack"), "Related stack");
  });
});
