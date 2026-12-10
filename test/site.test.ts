import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function runScript(script: string, args: readonly string[]): string {
  try {
    return execFileSync(process.execPath, [join(root, script), ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const err = error as { stderr?: string; stdout?: string };
    const detail = [err.stderr?.trim(), err.stdout?.trim()].filter(Boolean).join("\n");
    assert.fail(detail || `${script} failed. Run \`npm run build:site\` to reproduce.`);
  }
}

describe("demo site bundle", () => {
  const out = mkdtempSync(join(tmpdir(), "crashlens-site-"));
  after(() => rmSync(out, { recursive: true, force: true }));

  it("builds the browser bundle and matches Node on every captured fixture", () => {
    runScript("site/build.mjs", [out]);
    const checkOut = runScript("site/check.mjs", [out]);
    assert.match(checkOut, /browser bundle matches Node on \d+ fixtures/);

    const html = readFileSync(join(out, "index.html"), "utf8");
    for (const expected of ['href="app.css"', 'src="crashlens.js"', 'src="demo.js"', 'class="demo-bar"', 'id="sampleCore"'])
      assert.ok(html.includes(expected), `site/build.mjs produced index.html missing ${expected}; check its replacements against src/web/page.ts.`);
  });
});
