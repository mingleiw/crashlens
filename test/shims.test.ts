import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build, type BuildOptions } from "esbuild";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const siteDir = join(root, "site");

function prop(obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const property of obj.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const key = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : undefined;
    if (key === name) return property.initializer;
  }
  return undefined;
}

function joinArg(expr: ts.Expression): string | undefined {
  if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression) || expr.expression.text !== "join") return undefined;
  const last = expr.arguments.at(-1);
  return last !== undefined && ts.isStringLiteral(last) ? last.text : undefined;
}

function bundleConfig(source: string): { entry: string; alias: Record<string, string> } {
  const sf = ts.createSourceFile("site/build.mjs", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let options: ts.ObjectLiteralExpression | undefined;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "build" &&
      node.arguments[0] !== undefined &&
      ts.isObjectLiteralExpression(node.arguments[0])
    )
      options = node.arguments[0];
    ts.forEachChild(node, visit);
  };
  visit(sf);
  assert.ok(options, "site/build.mjs must pass an options object to esbuild's build()");

  const bundle = prop(options, "bundle");
  const platform = prop(options, "platform");
  assert.ok(bundle !== undefined && bundle.kind === ts.SyntaxKind.TrueKeyword, "site/build.mjs must bundle the browser entry");
  assert.ok(
    platform !== undefined && ts.isStringLiteral(platform) && platform.text === "browser",
    "site/build.mjs must build the browser bundle with platform: \"browser\"",
  );

  const entryPoints = prop(options, "entryPoints");
  assert.ok(entryPoints !== undefined && ts.isArrayLiteralExpression(entryPoints) && entryPoints.elements[0] !== undefined);
  const entryTail = joinArg(entryPoints.elements[0]);
  assert.ok(entryTail !== undefined, "site/build.mjs entryPoints must be join(site, ...)");

  const aliasInit = prop(options, "alias");
  assert.ok(aliasInit !== undefined && ts.isObjectLiteralExpression(aliasInit), "site/build.mjs must set an esbuild alias map");
  const alias: Record<string, string> = {};
  for (const property of aliasInit.properties) {
    assert.ok(ts.isPropertyAssignment(property));
    const key = ts.isStringLiteral(property.name) ? property.name.text : undefined;
    const target = joinArg(property.initializer);
    assert.ok(key !== undefined && target !== undefined, "each esbuild alias must be a string key and a join(site, ...) target");
    alias[key] = join(siteDir, target);
  }
  return { entry: join(siteDir, entryTail), alias };
}

describe("browser shims", () => {
  it("bundles every site/shims file the site build aliases", async () => {
    const { entry, alias } = bundleConfig(readFileSync(join(siteDir, "build.mjs"), "utf8"));
    const shimFiles = readdirSync(join(siteDir, "shims"))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => join(siteDir, "shims", name));
    const options: BuildOptions = {
      absWorkingDir: root,
      entryPoints: [entry],
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      metafile: true,
      alias,
      logLevel: "silent",
    };
    const result = await build(options);
    const bundled = new Set(Object.keys(result.metafile?.inputs ?? {}));
    const expected = [...new Set([...shimFiles, ...Object.values(alias)])]
      .map((file) => relative(root, file).replaceAll("\\", "/"))
      .sort();
    const missing = expected.filter((file) => !bundled.has(file));
    assert.deepEqual(
      missing,
      [],
      `Browser bundle does not include ${missing.join(", ")}. Delete the unused shim and its alias in site/build.mjs, or import that module from the text pipeline site/browser.ts bundles.`,
    );
  });
});
