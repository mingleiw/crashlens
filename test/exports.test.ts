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

function collectImportedByModule(): Map<string, Set<string>> {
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
  return importedByModule;
}

function leftmostIdentifier(name: ts.EntityName): string {
  return ts.isIdentifier(name) ? name.text : leftmostIdentifier(name.left);
}

function signatureTypeRefs(node: ts.Node): Set<string> {
  const refs = new Set<string>();
  const visitType = (n: ts.Node) => {
    if (ts.isTypeReferenceNode(n)) refs.add(leftmostIdentifier(n.typeName));
    else if (ts.isTypeQueryNode(n)) refs.add(leftmostIdentifier(n.exprName));
    else if (ts.isExpressionWithTypeArguments(n) && ts.isIdentifier(n.expression)) refs.add(n.expression.text);
    ts.forEachChild(n, visitType);
  };
  const visitFunctionLike = (fn: ts.SignatureDeclarationBase) => {
    if (fn.typeParameters !== undefined) for (const tp of fn.typeParameters) visitType(tp);
    for (const p of fn.parameters) visitType(p);
    if (fn.type !== undefined) visitType(fn.type);
  };
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
    visitType(node);
  } else if (ts.isFunctionDeclaration(node)) {
    visitFunctionLike(node);
  } else if (ts.isClassDeclaration(node)) {
    if (node.typeParameters !== undefined) for (const tp of node.typeParameters) visitType(tp);
    if (node.heritageClauses !== undefined) for (const hc of node.heritageClauses) visitType(hc);
    for (const member of node.members) {
      if (ts.isPropertyDeclaration(member) && member.type !== undefined) visitType(member.type);
      else if (ts.isMethodDeclaration(member) || ts.isConstructorDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member))
        visitFunctionLike(member);
    }
  } else if (ts.isVariableDeclaration(node)) {
    if (node.type !== undefined) visitType(node.type);
    if (node.initializer !== undefined && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)))
      visitFunctionLike(node.initializer);
  }
  return refs;
}

describe("no dead or unimported exports in src/", () => {
  const importedByModule = collectImportedByModule();

  it("every exported function, class, or variable in src/ is imported somewhere in the repo", () => {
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

  it("every exported interface or type in src/ is imported or part of an exported API signature", () => {
    const unused: string[] = [];
    for (const file of walkCode("src")) {
      const sf = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, false);
      const used = importedByModule.get(file) ?? new Set<string>();
      if (used.has("*")) continue;

      const decls = new Map<string, ts.Node>();
      const exported = new Map<string, string>();
      const exportedTypes = new Set<string>();

      for (const stmt of sf.statements) {
        const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
        const isExport = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
        if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
          decls.set(stmt.name.text, stmt);
          if (isExport) {
            exported.set(stmt.name.text, stmt.name.text);
            exportedTypes.add(stmt.name.text);
          }
        } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name !== undefined) {
          decls.set(stmt.name.text, stmt);
          if (isExport) exported.set(stmt.name.text, stmt.name.text);
        } else if (ts.isVariableStatement(stmt)) {
          for (const decl of stmt.declarationList.declarations) {
            if (ts.isIdentifier(decl.name)) {
              decls.set(decl.name.text, decl);
              if (isExport) exported.set(decl.name.text, decl.name.text);
            }
          }
        }
      }
      for (const stmt of sf.statements) {
        if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier === undefined && stmt.exportClause !== undefined && ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            const local = (el.propertyName ?? el.name).text;
            const pub = el.name.text;
            exported.set(pub, local);
            const target = decls.get(local);
            if (target !== undefined && (ts.isInterfaceDeclaration(target) || ts.isTypeAliasDeclaration(target)))
              exportedTypes.add(pub);
          }
        }
      }

      const reachableLocals = new Set<string>();
      const queue: string[] = [];
      for (const [pub, local] of exported) {
        if (used.has(pub) && !reachableLocals.has(local)) {
          reachableLocals.add(local);
          queue.push(local);
        }
      }
      while (queue.length > 0) {
        const local = queue.shift() as string;
        const decl = decls.get(local);
        if (decl === undefined) continue;
        for (const ref of signatureTypeRefs(decl)) {
          if (decls.has(ref) && !reachableLocals.has(ref)) {
            reachableLocals.add(ref);
            queue.push(ref);
          }
        }
      }

      for (const pub of exportedTypes) {
        const local = exported.get(pub) ?? pub;
        if (!reachableLocals.has(local)) unused.push(`${file}: ${pub}`);
      }
    }

    assert.deepEqual(
      unused,
      [],
      `Unreachable exported types in src/: ${unused.join(", ")}. Drop \`export\` if the type is only used inside its own file.`,
    );
  });
});
