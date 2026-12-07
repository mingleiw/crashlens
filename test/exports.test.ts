import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCAN_DIRS = ["src", "test", "site", "scripts", "bench", "verification"];

function walkCode(dir: string): string[] {
  const abs = join(root, dir);
  if (!existsSync(abs)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === "dist" || entry.name === "node_modules") continue;
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walkCode(rel));
    else if (/\.(?:[cm]?ts|[cm]?js)$/.test(entry.name)) out.push(rel);
  }
  return out.sort();
}

function resolveToSrc(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const resolved = normalize(join(dirname(fromFile), specifier))
    .replaceAll("\\", "/")
    .replace(/^dist\//, "")
    .replace(/\.[cm]?js$/, ".ts");
  return resolved.startsWith("src/") ? resolved : null;
}

describe("no dead or unimported runtime exports in src/", () => {
  it("every exported function, class, or variable in src/ is imported somewhere in the repo", () => {
    const importedByModule = new Map<string, Set<string>>();
    const mark = (target: string | null, name: string) => {
      if (target === null) return;
      const set = importedByModule.get(target) ?? new Set<string>();
      set.add(name);
      importedByModule.set(target, set);
    };

    for (const dir of SCAN_DIRS) {
      for (const file of walkCode(dir)) {
        const sf = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, false);
        const visit = (node: ts.Node) => {
          if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            const target = resolveToSrc(file, node.moduleSpecifier.text);
            const bindings = node.importClause?.namedBindings;
            if (bindings !== undefined && ts.isNamedImports(bindings)) {
              for (const el of bindings.elements) mark(target, (el.propertyName ?? el.name).text);
            } else if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
              mark(target, "*");
            }
          } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
            const target = resolveToSrc(file, node.moduleSpecifier.text);
            if (node.exportClause === undefined) mark(target, "*");
            else if (ts.isNamedExports(node.exportClause)) {
              for (const el of node.exportClause.elements) mark(target, (el.propertyName ?? el.name).text);
            }
          } else if (
            ts.isVariableDeclaration(node) &&
            ts.isObjectBindingPattern(node.name) &&
            node.initializer !== undefined &&
            ts.isAwaitExpression(node.initializer)
          ) {
            const expr = node.initializer.expression;
            if (
              ts.isCallExpression(expr) &&
              expr.expression.kind === ts.SyntaxKind.ImportKeyword &&
              expr.arguments[0] !== undefined &&
              ts.isStringLiteral(expr.arguments[0])
            ) {
              const target = resolveToSrc(file, expr.arguments[0].text);
              for (const el of node.name.elements) {
                const id = el.propertyName !== undefined && ts.isIdentifier(el.propertyName) ? el.propertyName : el.name;
                if (ts.isIdentifier(id)) mark(target, id.text);
              }
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(sf);
      }
    }

    const unused: string[] = [];
    for (const file of walkCode("src")) {
      const sf = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, false);
      const used = importedByModule.get(file) ?? new Set<string>();
      if (used.has("*")) continue;
      for (const stmt of sf.statements) {
        if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier === undefined && stmt.exportClause !== undefined && ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            const name = el.name.text;
            if (!used.has(name)) unused.push(`${file}: ${name}`);
          }
          continue;
        }
        const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
        if (!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
        if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name !== undefined) {
          if (!used.has(stmt.name.text)) unused.push(`${file}: ${stmt.name.text}`);
        } else if (ts.isVariableStatement(stmt)) {
          for (const decl of stmt.declarationList.declarations) {
            if (ts.isIdentifier(decl.name) && !used.has(decl.name.text)) unused.push(`${file}: ${decl.name.text}`);
          }
        }
      }
    }

    assert.deepEqual(
      unused,
      [],
      `Unimported runtime exports in src/: ${unused.join(", ")}. Remove dead code or drop \`export\` if the symbol is only used inside its own file.`,
    );
  });
});
