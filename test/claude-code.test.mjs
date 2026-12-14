import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLAUDE_ROOT = process.env.TEST_CLAUDE_PLUGIN_ROOT || path.join(REPO_ROOT, "claude-code");
const START_SCRIPT = path.join(CLAUDE_ROOT, "start.mjs");
const SESSION_A = "claude-session-alpha";
const SESSION_B = "claude-session-beta";

function toolText(result) {
  return (result.content || [])
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

function decodeBoard(result) {
  return JSON.parse(result.content.find((item) => item.type === "text").text);
}

async function readJsonLines(filePath) {
  try {
    const contents = await fs.readFile(filePath, "utf8");
    return contents.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function until(check, { timeoutMs = 15_000, intervalMs = 50, description = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await check();
    if (lastValue) return lastValue;
    await delay(intervalMs);
  }
  assert.fail(`Timed out waiting for ${description}; last value: ${JSON.stringify(lastValue)}`);
}

async function connectClaudeServer({ dataDir, homeDir, fakeCodex, fakeLog, sessionId, proxyUrl }) {
  const environment = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    CLAUDE_CODE_SESSION_ID: sessionId,
    CODEX_OVERSEER_CLAUDE_DATA_DIR: dataDir,
    CODEX_OVERSEER_DISABLE_UPDATE_CHECK: "1",
    CODEX_OVERSEER_USE_LOCAL_PROXY: proxyUrl ? "0" : "1",
    OVERSEER_PROXY_URL: proxyUrl ?? "inherit",
    OVERSEER_CODEX_PATH: proxyUrl ? fakeCodex : "auto",
    CODEX_BINARY_PATH: fakeCodex,
    FAKE_CODEX_LOG: fakeLog,
  };
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [START_SCRIPT],
    env: environment,
    cwd: REPO_ROOT,
    stderr: "pipe",
  });
  const client = new Client({ name: "claude-code-integration-test", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport };
}

async function makeFakeCodex(binDir, logPath) {
  const executable = path.join(binDir, "fake-codex");
  const source = String.raw`#!/usr/bin/env node
const fs = require("node:fs");

const logPath = process.env.FAKE_CODEX_LOG;
const log = (entry) => fs.appendFileSync(logPath, JSON.stringify(entry) + "\n");
const send = (entry) => process.stdout.write(JSON.stringify(entry) + "\n");
const args = process.argv.slice(2);
log({
  kind: "launch",
  args,
  env: {
    HTTP_PROXY: process.env.HTTP_PROXY,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
    WSS_PROXY: process.env.WSS_PROXY,
    ALL_PROXY: process.env.ALL_PROXY,
    NO_PROXY: process.env.NO_PROXY,
    http_proxy: process.env.http_proxy,
    https_proxy: process.env.https_proxy,
    wss_proxy: process.env.wss_proxy,
    all_proxy: process.env.all_proxy,
    no_proxy: process.env.no_proxy,
  },
});
if (args[0] !== "app-server" || args[1] !== "--stdio") process.exit(64);

let inputBuffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  inputBuffer += chunk;
  const lines = inputBuffer.split(/\r?\n/);
  inputBuffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (!message.method) continue;
    log({ kind: "rpc", method: message.method, params: message.params || {} });
    if (message.method === "initialized") continue;

    if (message.method === "turn/start") {
      const threadId = message.params.threadId;
      const turnId = "fake-turn-" + process.pid + "-" + message.id;
      const prompt = message.params.input?.[0]?.text || "";
      const reply = "Fake Codex reply: " + prompt;
      send({ jsonrpc: "2.0", id: message.id, result: { turn: { id: turnId } } });
      setTimeout(() => {
        send({
          jsonrpc: "2.0",
          method: "item/completed",
          params: {
            threadId,
            turnId,
            item: { id: "fake-message-" + turnId, type: "agentMessage", text: reply },
          },
        });
        send({
          jsonrpc: "2.0",
          method: "turn/completed",
          params: {
            threadId,
            turn: {
              id: turnId,
              status: "completed",
              items: [{ id: "fake-message-" + turnId, type: "agentMessage", text: reply }],
            },
          },
        });
      }, 300);
      continue;
    }

    let result = {};
    if (message.method === "initialize") {
      result = { userAgent: "fake-codex-app-server/1.0" };
    } else if (message.method === "thread/start" || message.method === "thread/resume") {
      result = { thread: { id: "fake-thread-" + process.pid } };
    } else if (message.method === "model/list") {
      result = { data: [] };
    }
    send({ jsonrpc: "2.0", id: message.id, result });
  }
});
`;
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(executable, source, { mode: 0o755 });
  await fs.chmod(executable, 0o755);
  return executable;
}

async function makeGitWorkspace(directory) {
  await fs.mkdir(directory, { recursive: true });
  execFileSync("git", ["init", "--quiet", directory], { stdio: "ignore" });
  execFileSync("git", ["-C", directory, "config", "user.name", "MCP Integration Test"]);
  execFileSync("git", ["-C", directory, "config", "user.email", "mcp-test@example.invalid"]);
  await fs.writeFile(path.join(directory, "README.md"), "fake-runner worktree fixture\n");
  execFileSync("git", ["-C", directory, "add", "README.md"], { stdio: "ignore" });
  execFileSync("git", ["-C", directory, "commit", "--quiet", "-m", "fixture"], { stdio: "ignore" });
}

test("Claude Code mode uses isolated stdio MCP state and a fake Codex runner", { timeout: 60_000 }, async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "claude-code-mcp-test-"));
  const firstHome = path.join(tempRoot, "home-one");
  const secondHome = path.join(tempRoot, "home-two");
  const dataOne = path.join(tempRoot, "claude-data-one");
  const dataTwo = path.join(tempRoot, "claude-data-two");
  const fakeLog = path.join(tempRoot, "fake-codex.jsonl");
  const gitWorkspace = path.join(tempRoot, "workspace");
  const clients = [];

  t.after(async () => {
    await Promise.all(clients.map(async ({ client }) => {
      try {
        await client.close();
      } catch {
        // The MCP child can already have exited after its stdin closes.
      }
    }));
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  await fs.mkdir(firstHome, { recursive: true });
  await fs.mkdir(secondHome, { recursive: true });
  const fakeCodex = await makeFakeCodex(path.join(tempRoot, "bin"), fakeLog);
  await makeGitWorkspace(gitWorkspace);

  const pluginMcp = JSON.parse(await fs.readFile(path.join(CLAUDE_ROOT, ".mcp.json"), "utf8"));
  assert.deepEqual(pluginMcp.mcpServers.overseer, {
    command: "node",
    args: ["${CLAUDE_PLUGIN_ROOT}/start.mjs"],
    env: {
      OVERSEER_PROXY_URL: "${user_config.proxy_url}",
      OVERSEER_CODEX_PATH: "${user_config.codex_path}",
    },
  });
  assert.equal(await fs.readFile(START_SCRIPT, "utf8").then((text) => text.includes("--claude-code")), true);

  const first = await connectClaudeServer({
    dataDir: dataOne,
    homeDir: firstHome,
    fakeCodex,
    fakeLog,
    sessionId: SESSION_A,
  });
  clients.push(first);
  const listed = await first.client.listTools();
  const toolNames = new Set(listed.tools.map(({ name }) => name));
  for (const name of [
    "codex_dispatch",
    "codex_status",
    "codex_worktree_cleanup",
    "codex_manage_get_snapshot",
    "codex_manage_delete_job",
    "board_post",
    "board_read",
  ]) assert.ok(toolNames.has(name), `expected Claude Code MCP tool ${name}`);
  assert.ok(!toolNames.has("open_codex_monitor"), "Claude Code mode must not expose the Antigravity monitor");

  const deleteDefinition = listed.tools.find(({ name }) => name === "codex_manage_delete_job");
  assert.match(deleteDefinition.description, /confirmation first/i);
  assert.ok(deleteDefinition.inputSchema.required.includes("confirm"));
  const confirmSchema = deleteDefinition.inputSchema.properties.confirm;
  assert.ok(confirmSchema.const === true || confirmSchema.enum?.includes(true), "delete confirmation must require literal true");

  const dispatch = await first.client.callTool({
    name: "codex_dispatch",
    arguments: {
      prompt: "integration task for alpha session",
      title: "alpha fake job",
      cwd: gitWorkspace,
      worktree: true,
      wait_seconds: 0,
    },
  });
  const dispatchText = toolText(dispatch);
  assert.match(dispatchText, /status: running/, "wait_seconds=0 should return a background job handle");
  const jobId = dispatchText.match(/job_id: ([a-zA-Z0-9_-]+)/)?.[1];
  assert.ok(jobId, `dispatch result should include job_id: ${dispatchText}`);

  const completedText = await until(async () => {
    const result = await first.client.callTool({
      name: "codex_status",
      arguments: { job_id: jobId, wait_seconds: 0 },
    });
    const text = toolText(result);
    return /status: completed/.test(text) ? text : undefined;
  }, { description: "fake Codex background job completion" });
  assert.match(completedText, /Fake Codex reply: integration task for alpha session/);

  const jobLog = await until(async () => {
    const records = await readJsonLines(fakeLog);
    const threadStart = records.find((entry) => entry.kind === "rpc" && entry.method === "thread/start");
    const turnStart = records.find((entry) => entry.kind === "rpc" && entry.method === "turn/start");
    return threadStart && turnStart ? { records, threadStart, turnStart } : undefined;
  }, { description: "fake Codex thread and turn requests" });
  const launch = jobLog.records.find((entry) => entry.kind === "launch");
  assert.deepEqual(launch.args, ["app-server", "--stdio"]);
  const proxyConfig = JSON.parse(await fs.readFile(path.join(CLAUDE_ROOT, "mcp_config.json"), "utf8"));
  assert.deepEqual(launch.env, proxyConfig.mcpServers.overseer.env);

  const threadParams = jobLog.threadStart.params;
  const turnParams = jobLog.turnStart.params;
  assert.equal(threadParams.sandbox, "workspace-write", "omitted sandbox should use the configured default");
  assert.equal(turnParams.sandboxPolicy.type, "workspaceWrite");
  assert.equal(turnParams.sandboxPolicy.networkAccess, false);
  assert.deepEqual(turnParams.sandboxPolicy.writableRoots, [threadParams.cwd]);
  assert.notEqual(path.resolve(threadParams.cwd), path.resolve(gitWorkspace));
  assert.equal(await fs.stat(threadParams.cwd).then((stat) => stat.isDirectory()), true);
  assert.equal(
    execFileSync("git", ["-C", threadParams.cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim(),
    await fs.realpath(threadParams.cwd),
    "worktree=true should launch the fake runner in the detached worktree",
  );

  const defaultSessionJobs = await first.client.callTool({ name: "codex_status", arguments: {} });
  assert.match(toolText(defaultSessionJobs), new RegExp(jobId));
  const otherSessionStatus = await first.client.callTool({
    name: "codex_status",
    arguments: { job_id: jobId, session_id: SESSION_B },
  });
  assert.match(toolText(otherSessionStatus), /未找到任务/);

  const alphaPost = await first.client.callTool({
    name: "board_post",
    arguments: { session_id: SESSION_A, body: "private note for alpha" },
  });
  const betaPost = await first.client.callTool({
    name: "board_post",
    arguments: { session_id: SESSION_B, body: "private note for beta" },
  });
  assert.equal(alphaPost.isError, undefined);
  assert.equal(betaPost.isError, undefined);
  const alphaBoard = decodeBoard(await first.client.callTool({ name: "board_read", arguments: { session_id: SESSION_A } }));
  const betaBoard = decodeBoard(await first.client.callTool({ name: "board_read", arguments: { session_id: SESSION_B } }));
  assert.deepEqual(alphaBoard.messages.map(({ body }) => body), ["private note for alpha"]);
  assert.deepEqual(betaBoard.messages.map(({ body }) => body), ["private note for beta"]);

  const responseDetail = await first.client.callTool({
    name: "codex_manage_get_snapshot",
    arguments: { job_id: jobId, detail: "response" },
  });
  assert.equal(responseDetail.structuredContent.detail, "response");
  assert.match(responseDetail.structuredContent.text, /Fake Codex reply: integration task for alpha session/);
  const promptDetail = await first.client.callTool({
    name: "codex_manage_get_snapshot",
    arguments: { job_id: jobId, detail: "prompt" },
  });
  assert.equal(promptDetail.structuredContent.detail, "prompt");
  assert.equal(promptDetail.structuredContent.text, "integration task for alpha session");

  const wrongSessionDetail = await first.client.callTool({
    name: "codex_manage_get_snapshot",
    arguments: { job_id: jobId, session_id: SESSION_B },
  });
  assert.equal(wrongSessionDetail.isError, true);

  let missingConfirmationRejected = false;
  try {
    const unconfirmed = await first.client.callTool({
      name: "codex_manage_delete_job",
      arguments: { job_id: jobId },
    });
    missingConfirmationRejected = unconfirmed.isError === true;
  } catch {
    missingConfirmationRejected = true;
  }
  assert.equal(missingConfirmationRejected, true, "delete without explicit confirmation must be rejected");
  const stillPresent = await first.client.callTool({
    name: "codex_manage_get_snapshot",
    arguments: { job_id: jobId },
  });
  assert.equal(stillPresent.structuredContent.jobId, jobId, "unconfirmed delete must not remove the job");

  const cleanup = await first.client.callTool({
    name: "codex_worktree_cleanup",
    arguments: { job_id: jobId, session_id: SESSION_A },
  });
  assert.match(toolText(cleanup), /Job worktree removed/);
  const deleted = await first.client.callTool({
    name: "codex_manage_delete_job",
    arguments: { job_id: jobId, confirm: true },
  });
  assert.equal(deleted.isError, undefined);
  assert.match(toolText(deleted), /deleted/);

  const second = await connectClaudeServer({
    dataDir: dataTwo,
    homeDir: secondHome,
    fakeCodex,
    fakeLog: path.join(tempRoot, "configured.jsonl"),
    proxyUrl: "http://127.0.0.1:9876",
    sessionId: SESSION_A,
  });
  clients.push(second);
  const secondStatus = await second.client.callTool({ name: "codex_status", arguments: {} });
  assert.match(toolText(secondStatus), /当前会话没有 Codex 任务记录/);
  const secondBoard = decodeBoard(await second.client.callTool({ name: "board_read", arguments: { session_id: SESSION_A } }));
  assert.deepEqual(secondBoard.messages, [], "same session ID in another Claude data dir must start with an independent board");

  const firstSnapshot = await first.client.callTool({ name: "codex_manage_get_snapshot", arguments: {} });
  const secondSnapshot = await second.client.callTool({ name: "codex_manage_get_snapshot", arguments: {} });
  assert.equal(firstSnapshot.structuredContent.activeSessionId, SESSION_A);
  assert.equal(secondSnapshot.structuredContent.activeSessionId, SESSION_A);
  assert.notEqual(dataOne, dataTwo);
  assert.equal(await fs.stat(path.join(dataOne, "jobs.json")).then((stat) => stat.isFile()), true);
  await assert.rejects(fs.stat(path.join(dataTwo, "jobs.json")), { code: "ENOENT" });
  await second.client.callTool({ name: "codex_manage_refresh_quota", arguments: {} });
  const configured = (await readJsonLines(path.join(tempRoot, "configured.jsonl"))).find((entry) => entry.kind === "launch");
  for (const [key, value] of Object.entries(launch.env)) {
    assert.equal(configured.env[key], key.toLowerCase() === "no_proxy" ? value : "http://127.0.0.1:9876");
  }
});

test("Antigravity mode keeps its app-only tools and monitor resource", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "antigravity-mcp-test-"));
  const client = new Client({ name: "antigravity-regression-test", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(REPO_ROOT, "src", "server.mjs"), "--data-dir", dataDir],
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: SESSION_A },
    cwd: REPO_ROOT,
    stderr: "pipe",
  });
  await client.connect(transport);
  const { tools } = await client.listTools();
  const snapshot = tools.find(({ name }) => name === "app_get_snapshot");
  assert.deepEqual(snapshot?._meta?.ui?.visibility, ["app"]);
  assert.ok(tools.some(({ name }) => name === "open_codex_monitor"));
  assert.ok(tools.some(({ name }) => name === "board_clear"));
  assert.ok(!tools.some(({ name }) => name.startsWith("codex_manage_")));
  const { resources } = await client.listResources();
  assert.ok(resources.some(({ uri }) => uri === "ui://codex-overseer/monitor.html"));
});
