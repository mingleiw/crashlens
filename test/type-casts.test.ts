import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKIP_DIRS = new Set([".git", "node_modules", "dist"]);

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out.sort();
}

function unwrapParens(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isParenthesizedExpression(current)) current = current.expression;
  return current;
}

function isEscapeHatchCast(node: ts.Expression): boolean {
  const inner = unwrapParens(node);
  if (!ts.isAsExpression(inner) && !ts.isTypeAssertionExpression(inner)) return false;
  return inner.type.kind === ts.SyntaxKind.UnknownKeyword || inner.type.kind === ts.SyntaxKind.AnyKeyword;
}

describe("type cast safety", () => {
  it("forbids double type assertions (`as unknown as` / `as any as`) across all .ts files", () => {
    const offenders: string[] = [];
    for (const file of listTsFiles(root)) {
      const rel = relative(root, file).replaceAll("\\", "/");
      const sf = ts.createSourceFile(rel, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
      const visit = (node: ts.Node) => {
        if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && isEscapeHatchCast(node.expression))
          offenders.push(`${rel}:${lineOf(node.type.getStart(sf))}`);
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    assert.deepEqual(
      offenders,
      [],
      `Double type assertion in ${offenders.join(", ")}. Return or narrow the real type instead of bypassing TypeScript with \`as unknown as\`.`,
    );
  });
});
