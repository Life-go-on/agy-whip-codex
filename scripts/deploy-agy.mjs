import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const repo = fileURLToPath(new URL("../", import.meta.url));
const { values } = parseArgs({ options: {
  "dry-run": { type: "boolean" },
  target: { type: "string" },
  "backup-dir": { type: "string" },
  help: { type: "boolean" },
} });
if (values.help) {
  console.log("Usage: npm run deploy:agy -- [--dry-run] [--target <path>] [--backup-dir <path>]");
  console.log("Build origin/main without switching branches. Quit Antigravity before applying.");
  process.exit(0);
}

const gemini = path.join(os.homedir(), ".gemini");
const target = path.resolve(values.target ?? path.join(gemini, "config/plugins/agy-whip-codex"));
const backupDir = path.resolve(values["backup-dir"] ?? path.join(gemini, "plugin-backups"));
const manifestFile = "plugin.json";
const pluginName = "codex-overseer";
const configFile = "mcp_config.json";
const npm = process.env.npm_execpath;
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const git = (args, options = {}) => execFileSync("git", args, { cwd: repo, ...options });

function validateTarget() {
  const installed = stat(target);
  if (installed && (!installed.isDirectory() || readJson(path.join(target, manifestFile)).name !== pluginName)) {
    throw new Error(`Refusing to replace an unrelated directory or symlink: ${target}`);
  }
  if (installed && stat(path.join(target, ".git"))) {
    throw new Error(`Refusing to replace a Git checkout: ${target}`);
  }
  if (backupDir === target || backupDir.startsWith(`${target}${path.sep}`)) {
    throw new Error("The backup directory must be outside the plugin directory.");
  }
  return Boolean(installed);
}

function mergeMcpEnvironment(source, installedConfig) {
  const config = readJson(source);
  const previous = stat(installedConfig) ? readJson(installedConfig) : {};
  for (const [name, server] of Object.entries(config.mcpServers)) {
    const localEnv = previous.mcpServers?.[name]?.env;
    if (localEnv !== undefined) {
      if (!localEnv || typeof localEnv !== "object" || Array.isArray(localEnv) ||
          Object.values(localEnv).some((value) => typeof value !== "string")) {
        throw new Error(`Invalid existing MCP environment for ${name}; deployment cancelled.`);
      }
      server.env = { ...server.env, ...localEnv };
    }
  }
  return config;
}

function install() {
  if (!npm) throw new Error("Run this script through npm run deploy:agy.");
  validateTarget();
  git(["fetch", "origin", "main"], { stdio: "inherit" });
  const revision = git(["rev-parse", "--verify", "FETCH_HEAD^{commit}"], { encoding: "utf8" }).trim();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-agy-"));
  const checkout = path.join(temp, "source");
  let attached = false;
  let staging;
  try {
    git(["worktree", "add", "--detach", checkout, revision], { stdio: "inherit" });
    attached = true;
    const runNpm = (...args) => execFileSync(process.execPath, [npm, ...args], { cwd: checkout, stdio: "inherit" });
    runNpm("ci", "--no-audit", "--no-fund");
    runNpm("run", "build:ui");
    runNpm("prune", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund");
    const sourceManifest = readJson(path.join(checkout, manifestFile));
    if (sourceManifest.name !== pluginName ||
        sourceManifest.version !== readJson(path.join(checkout, "package.json")).version ||
        !fs.statSync(path.join(checkout, "dist/monitor.html")).size) {
      throw new Error("Invalid build: manifest, version or sidebar output did not match expectations.");
    }
    const installed = validateTarget();
    const config = mergeMcpEnvironment(path.join(checkout, configFile), path.join(target, configFile));
    console.log(`Built Antigravity plugin ${sourceManifest.version} from origin/main (${revision.slice(0, 12)}).`);
    if (values["dry-run"]) {
      console.log(`Dry run: ${target} was not changed.`);
      return;
    }

    fs.mkdirSync(backupDir, { recursive: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    staging = fs.mkdtempSync(path.join(backupDir, ".agy-deploy-"));
    for (const file of [manifestFile, "package.json", "package-lock.json", "LICENSE", "THIRD_PARTY_NOTICES.md",
      "assets", "dist", "node_modules", "scripts", "skills", "src"]) {
      fs.cpSync(path.join(checkout, file), path.join(staging, file), { recursive: true, verbatimSymlinks: true });
    }
    fs.writeFileSync(path.join(staging, configFile), JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    const suffix = new Date().toISOString().replaceAll(":", "-") + "-" + path.basename(staging).slice(-6);
    const backup = path.join(backupDir, `agy-whip-codex-${suffix}`);
    if (installed) fs.renameSync(target, backup);
    try {
      fs.renameSync(staging, target);
      staging = undefined;
    } catch (error) {
      if (installed) {
        try { fs.renameSync(backup, target); }
        catch { console.error(`Automatic rollback failed; the previous install is still at ${backup}`); }
      }
      throw error;
    }
    console.log(`Installed Antigravity plugin ${readJson(path.join(target, manifestFile)).version}: ${target}`);
    if (installed) console.log(`Previous installation: ${backup}`);
    console.log("Reopen Antigravity to load the new version. Runtime data was not changed.");
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
    if (attached) {
      try { git(["worktree", "remove", "--force", checkout], { stdio: "inherit" }); }
      catch { console.error(`Could not unregister the temporary worktree: ${checkout}`); }
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

try { install(); }
catch (error) {
  console.error(`Deployment failed: ${error.message}`);
  process.exitCode = 1;
}
