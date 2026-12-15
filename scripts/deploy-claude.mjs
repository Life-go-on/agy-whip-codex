import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const marketPath = path.join(root, "dist", "claude-marketplace");
const marketName = "overseer-local";
const plugin = "codex-overseer";
const pluginId = `${plugin}@${marketName}`;
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const normalizePath = (file) => fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file);

function claude(args, json = false) {
  try {
    return execFileSync("claude", args, { cwd: root, encoding: "utf8", stdio: json ? ["ignore", "pipe", "inherit"] : "inherit" });
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("Claude Code CLI (claude) was not found in PATH.");
    throw new Error(`claude ${args.slice(0, args[1] === "marketplace" ? 3 : 2).join(" ")} failed (${error.status ?? error.signal ?? error.code}).`);
  }
}

function list(args) {
  const result = JSON.parse(claude([...args, "--json"], true));
  if (!Array.isArray(result)) throw new Error(`Unexpected output from claude ${args.join(" ")}.`);
  return result;
}

function deploy() {
  const { values } = parseArgs({ options: {
    "dry-run": { type: "boolean" },
    "proxy-url": { type: "string" },
    "codex-path": { type: "string" },
    help: { type: "boolean" },
  } });
  if (values.help) {
    console.log("Usage: npm run deploy:claude -- [--dry-run] [--proxy-url <url|inherit>] [--codex-path <file|auto>]");
    console.log("Install from this checkout or update the existing user installation. Options apply only on first install.");
    return;
  }
  const manifest = readJson(path.join(root, "claude-code", ".claude-plugin", "plugin.json"));
  const market = list(["plugin", "marketplace", "list"]).find(({ name }) => name === marketName);
  if (market && (market.source !== "directory" || !market.path || normalizePath(market.path) !== normalizePath(marketPath))) {
    throw new Error(`Marketplace ${marketName} already points elsewhere. Check 'claude plugin marketplace list' before deploying.`);
  }
  const scoped = list(["plugin", "list"]).filter(({ id }) => id === pluginId);
  const installed = scoped.find(({ scope }) => scope === "user");
  if (!installed && scoped.length) {
    throw new Error(`${pluginId} is installed outside user scope. Resolve that installation before deploying to user scope.`);
  }
  if (installed && !market) throw new Error(`The user installation is missing marketplace ${marketName}. Restore its registration first.`);
  if (installed && (values["proxy-url"] !== undefined || values["codex-path"] !== undefined)) {
    throw new Error(`Startup options are only accepted on first install. Change existing values with /plugin configure ${pluginId}.`);
  }

  let installArgs;
  if (!installed) {
    const proxy = values["proxy-url"] ?? readJson(path.join(root, "claude-code", "mcp_config.json")).mcpServers.overseer.env.HTTPS_PROXY;
    const binary = values["codex-path"] ?? "auto";
    if (proxy !== "inherit" && (!URL.canParse(proxy) || !["http:", "https:"].includes(new URL(proxy).protocol))) {
      throw new Error("--proxy-url must be an HTTP(S) URL or inherit.");
    }
    if (binary !== "auto") {
      if (!path.isAbsolute(binary) || !fs.statSync(binary, { throwIfNoEntry: false })?.isFile()) {
        throw new Error("--codex-path must be an absolute path to an executable file, or auto.");
      }
      fs.accessSync(binary, fs.constants.X_OK);
    }
    installArgs = ["plugin", "install", plugin, "--marketplace", marketPath, "--scope", "user",
      "--config", `proxy_url=${proxy}`, "--config", `codex_path=${binary}`];
  }

  console.log(installed ? `Update ${pluginId}: ${installed.version} → ${manifest.version} (keep saved configuration).`
    : `Install ${pluginId} ${manifest.version} (user scope).`);
  if (values["dry-run"]) {
    console.log("Dry run: no build or Claude Code configuration changes.");
    return;
  }

  execFileSync(process.execPath, [path.join(root, "scripts", "build-claude-marketplace.mjs")], { cwd: root, stdio: "inherit" });
  if (installed) {
    claude(["plugin", "marketplace", "update", marketName]);
    claude(["plugin", "update", pluginId, "--scope", "user"]);
  } else {
    claude(installArgs);
  }
  const deployed = list(["plugin", "list"]).find(({ id, scope }) => id === pluginId && scope === "user");
  if (!deployed || deployed.version !== manifest.version) {
    throw new Error(`Expected ${pluginId} ${manifest.version}, but Claude Code reports ${deployed?.version ?? "no user installation"}.`);
  }
  console.log(deployed.enabled === false
    ? `Plugin is still disabled. Enable it in /plugin if desired, then restart Claude Code.`
    : "Restart Claude Code to load the deployment.");
}

try { deploy(); }
catch (error) {
  console.error(`Deployment failed: ${error.message}`);
  process.exitCode = 1;
}
