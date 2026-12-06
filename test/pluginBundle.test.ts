import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("plugin bundle", () => {
  it("plugin/crashlens.mjs matches a fresh build from src/", () => {
    try {
      execFileSync(process.execPath, [join(root, "scripts", "build-plugin.mjs"), "--check"], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr?.trim() ?? "";
      assert.fail(stderr || "plugin/crashlens.mjs is stale. Run `npm run build:plugin` and commit it.");
    }
  });
});
