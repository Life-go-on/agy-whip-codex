import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const proxy = "http://127.0.0.1:8766";
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

// Use a synthetic upstream and a temporary install; no real workspace, login or Codex calls.
test("deploy:agy builds upstream main, preserves local MCP env and backs up the old install", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-agy-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const upstream = path.join(root, "upstream");
  const working = path.join(root, "working");
  const target = path.join(root, "plugins", "agy-whip-codex");
  const backups = path.join(root, "backups");
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  fs.mkdirSync(upstream);
  git(upstream, "init", "-b", "main");
  const pkg = { name: "codex-overseer", version: "1.9.0" };
  writeJson(path.join(upstream, "plugin.json"), pkg);
  writeJson(path.join(upstream, "package.json"), { ...pkg, scripts: { "build:ui": "node scripts/build.js" } });
  writeJson(path.join(upstream, "package-lock.json"), { ...pkg, lockfileVersion: 3, packages: { "": pkg } });
  writeJson(path.join(upstream, "mcp_config.json"), { mcpServers: { overseer: {
    command: "node", args: ["new/server.mjs"], env: { UPSTREAM_ONLY: "yes", HTTPS_PROXY: "replace-me" },
  } } });
  for (const dir of ["assets", "scripts", "skills", "src"]) {
    fs.mkdirSync(path.join(upstream, dir));
    fs.writeFileSync(path.join(upstream, dir, "fixture.txt"), "upstream");
  }
  for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) fs.writeFileSync(path.join(upstream, file), "fixture");
  fs.writeFileSync(path.join(upstream, "scripts/build.js"), `const fs = require('node:fs');
    fs.mkdirSync('dist'); fs.mkdirSync('node_modules', { recursive: true });
    fs.writeFileSync('dist/monitor.html', 'new sidebar');`);
  git(upstream, "add", ".");
  git(upstream, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null",
    "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  git(root, "clone", upstream, working);
  git(working, "switch", "-c", "fixture-feature");
  const launcher = path.join(working, "scripts/deploy-agy.mjs");
  fs.copyFileSync(new URL("../scripts/deploy-agy.mjs", import.meta.url), launcher);
  fs.writeFileSync(path.join(working, "src/fixture.txt"), "uncommitted feature edits");
  fs.mkdirSync(target, { recursive: true });
  writeJson(path.join(target, "plugin.json"), { ...pkg, version: "1.8.0" });
  const localConfig = { mcpServers: { overseer: {
    command: "node", args: ["old/server.mjs"], env: { HTTPS_PROXY: proxy, https_proxy: proxy },
  } } };
  writeJson(path.join(target, "mcp_config.json"), localConfig);
  const runtimeData = path.join(root, "data.json");
  fs.writeFileSync(runtimeData, "preserve");
  const deploy = (...args) => {
    const result = spawnSync(process.execPath, [launcher, "--target", target, "--backup-dir", backups, ...args], {
      encoding: "utf8", env: { ...process.env, npm_config_offline: "true" },
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    return result.stdout;
  };
  assert.match(deploy("--dry-run"), /Dry run/);
  assert.equal(readJson(path.join(target, "plugin.json")).version, "1.8.0");
  assert.equal(fs.existsSync(backups), false);
  assert.match(deploy(), /Installed Antigravity plugin 1\.9\.0/);
  assert.equal(readJson(path.join(target, "plugin.json")).version, "1.9.0");
  assert.equal(fs.readFileSync(path.join(target, "src/fixture.txt"), "utf8"), "upstream");
  assert.deepEqual(readJson(path.join(target, "mcp_config.json")).mcpServers.overseer, {
    command: "node", args: ["new/server.mjs"], env: { UPSTREAM_ONLY: "yes", HTTPS_PROXY: proxy, https_proxy: proxy },
  });
  const [backup] = fs.readdirSync(backups);
  assert.deepEqual(readJson(path.join(backups, backup, "mcp_config.json")), localConfig);
  assert.equal(fs.readFileSync(runtimeData, "utf8"), "preserve");
  assert.equal(git(working, "branch", "--show-current"), "fixture-feature");
  assert.equal(fs.readFileSync(path.join(working, "src/fixture.txt"), "utf8"), "uncommitted feature edits");
  assert.equal(git(working, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).length, 1);
});
