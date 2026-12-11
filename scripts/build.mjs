// Delete the emit directory before compiling. tsc keeps .js for removed
// sources, and the package publishes dist/src.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);

function configuredOutDir() {
  const raw = readFileSync(join(root, "tsconfig.json"), "utf8");
  const match = raw.match(/"outDir"\s*:\s*"([^"]+)"/);
  if (match === null || match[1] === undefined || match[1] === "") {
    console.error("tsconfig.json has no outDir");
    process.exit(1);
  }
  return resolve(root, match[1]);
}

function outDirFromArgs(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--outDir") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        console.error("tsc --outDir needs a directory");
        process.exit(1);
      }
      return resolve(root, next);
    }
    if (arg !== undefined && arg.startsWith("--outDir=")) return resolve(root, arg.slice("--outDir=".length));
  }
  return configuredOutDir();
}

function inside(parent, dir) {
  const rel = relative(parent, dir);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function assertSafeToRemove(dir) {
  const resolved = resolve(dir);
  if (resolved === configuredOutDir() && inside(root, resolved)) return;
  if (inside(resolve(tmpdir()), resolved)) return;
  console.error(`refusing to delete ${resolved}`);
  process.exit(1);
}

const outDir = outDirFromArgs(args);
assertSafeToRemove(outDir);
rmSync(outDir, { recursive: true, force: true });

const tsc = join(root, "node_modules", "typescript", "lib", "tsc.js");
const result = spawnSync(process.execPath, [tsc, "-p", join(root, "tsconfig.json"), ...args], {
  cwd: root,
  stdio: "inherit",
});
process.exit(result.status === null ? 1 : result.status);
