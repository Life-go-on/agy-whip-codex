import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = path.join(root, "claude-code");
const dist = path.join(root, "dist");
const output = path.join(dist, "claude-marketplace");
const manifest = JSON.parse(fs.readFileSync(path.join(source, ".claude-plugin/plugin.json"), "utf8"));
const catalog = {
  name: "overseer-local",
  owner: manifest.author,
  metadata: { description: "Local Claude Code plugins for managing Codex jobs." },
  plugins: [{ name: manifest.name, source: "./plugins/codex-overseer", description: manifest.description }],
};

fs.mkdirSync(dist, { recursive: true });
const staging = fs.mkdtempSync(path.join(dist, ".claude-build-"));
const plugin = path.join(staging, "plugins/codex-overseer");
const runtime = path.join(plugin, "runtime");
function copy(from, to, files) {
  for (const file of files) fs.cpSync(path.join(from, file), path.join(to, file), { recursive: true });
}

try {
  fs.mkdirSync(path.join(staging, ".claude-plugin"));
  fs.writeFileSync(path.join(staging, ".claude-plugin/marketplace.json"), JSON.stringify(catalog, null, 2) + "\n");
  copy(source, plugin, [".claude-plugin/plugin.json", ".mcp.json", "start.mjs", "mcp_config.json", "README.md", "skills"]);
  copy(root, runtime, [
    "package.json", "package-lock.json", "LICENSE", "THIRD_PARTY_NOTICES.md",
    "scripts/board-mcp.mjs", "scripts/job-runner.mjs", "scripts/wait-job.mjs",
    "skills/codex-overseer/references/dragon-speak-corpus.md",
    ...fs.readdirSync(path.join(root, "src")).filter((file) => file.endsWith(".mjs")).map((file) => `src/${file}`),
  ]);
  execFileSync(process.execPath, [process.env.npm_execpath, "ci", "--omit=dev", "--ignore-scripts",
    "--no-bin-links", "--prefer-offline", "--no-audit", "--no-fund"], { cwd: runtime, stdio: "inherit" });

  // Keep the last working marketplace until dependency installation succeeds.
  const previous = path.join(dist, `${path.basename(staging)}-old`);
  if (fs.existsSync(output)) {
    const current = JSON.parse(fs.readFileSync(path.join(output, ".claude-plugin/marketplace.json"), "utf8"));
    if (current.name !== catalog.name) throw new Error(`Unexpected marketplace in ${output}`);
    fs.renameSync(output, previous);
  }
  try {
    fs.renameSync(staging, output);
  } catch (error) {
    if (fs.existsSync(previous)) fs.renameSync(previous, output);
    throw error;
  }
  if (fs.existsSync(previous)) fs.rmSync(previous, { recursive: true });
  console.log(`Built ${manifest.name}@${catalog.name} ${manifest.version}: ${output}`);
} finally {
  if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true });
}
