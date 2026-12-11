import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const out = mkdtempSync(join(tmpdir(), "crashlens-dist-"));
after(() => rmSync(out, { recursive: true, force: true }));

describe("build output", () => {
  it("deletes stale files in the emit directory before compiling", () => {
    const stale = join(out, "src", "retired.js");
    mkdirSync(dirname(stale), { recursive: true });
    writeFileSync(stale, "export const retired = true;\n");

    try {
      execFileSync("npm", ["run", "build", "--", "--outDir", out], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const err = error as { stdout?: string; stderr?: string };
      const detail = [err.stdout?.trim(), err.stderr?.trim()].filter(Boolean).join("\n");
      assert.fail(detail || "npm run build failed");
    }

    assert.equal(
      existsSync(stale),
      false,
      "npm run build left src/retired.js in the emit directory. Delete that directory before tsc so a removed module cannot keep shipping from dist/.",
    );
    assert.equal(existsSync(join(out, "src", "cli.js")), true);
  });
});
