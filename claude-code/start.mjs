import fs from "node:fs";
import path from "node:path";

const proxy = process.env.OVERSEER_PROXY_URL;
const binary = process.env.OVERSEER_CODEX_PATH;
const customProxy = proxy && proxy !== "inherit";
if (customProxy || process.env.CODEX_OVERSEER_USE_LOCAL_PROXY === "1") {
  if (customProxy && !["http:", "https:"].includes(new URL(proxy).protocol)) {
    throw new Error("Configure proxy_url as an HTTP(S) URL or inherit.");
  }
  const config = JSON.parse(fs.readFileSync(new URL("./mcp_config.json", import.meta.url), "utf8"));
  for (const [key, value] of Object.entries(config.mcpServers.overseer.env)) {
    process.env[key] = customProxy && key.toLowerCase() !== "no_proxy" ? proxy : value;
  }
}
if (binary && binary !== "auto") {
  if (!path.isAbsolute(binary) || !fs.statSync(binary, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Configure codex_path as an absolute executable path or auto.");
  }
  fs.accessSync(binary, fs.constants.X_OK);
  process.env.CODEX_BINARY_PATH = binary;
}

process.argv.splice(2, 0, "--claude-code");
// Marketplace installs contain their own runtime. Only source checkouts use the parent repository.
const packaged = new URL("./runtime/", import.meta.url);
await import(new URL("src/server.mjs", fs.existsSync(packaged) ? packaged : new URL("../", import.meta.url)));
