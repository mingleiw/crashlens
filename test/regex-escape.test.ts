import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const srcDir = join(root, "src");

const ESCAPE_BODY = "[.*+?^${}()|[\\]\\\\]";

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out.sort();
}

function regexBody(literal: string): string | null {
  if (!literal.startsWith("/")) return null;
  let end = literal.length - 1;
  while (end > 0 && /[dgimsuvy]/.test(literal[end] ?? "")) end--;
  if (literal[end] !== "/") return null;
  return literal.slice(1, end);
}

function ownedByEscape(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
    if (ts.isFunctionDeclaration(current) && current.name?.text === "escape") return true;
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name) && current.name.text === "escape") return true;
  }
  return false;
}

describe("regex escaping", () => {
  it("allows the metacharacter class only inside escape() in src/trace.ts", () => {
    const offenders: string[] = [];
    for (const file of listTsFiles(srcDir)) {
      const rel = relative(root, file).replaceAll("\\", "/");
      const sf = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
      const visit = (node: ts.Node) => {
        if (ts.isRegularExpressionLiteral(node) && regexBody(node.text) === ESCAPE_BODY && !(rel === "src/trace.ts" && ownedByEscape(node)))
          offenders.push(`${rel}:${lineOf(node.getStart(sf))}`);
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    assert.deepEqual(
      offenders,
      [],
      `Inline regex escape in ${offenders.join(", ")}. Call escape() from src/trace.ts instead of repeating the metacharacter class.`,
    );
  });
});
