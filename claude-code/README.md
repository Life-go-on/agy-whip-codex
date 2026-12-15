# Claude Code 本地插件

与 Antigravity 共用 Codex 执行器，但独立管理任务和配置。需要 Node.js ≥ 20、npm 和已登录的 Codex CLI（支持 `app-server`）。不需要构建 Antigravity 侧栏。

## 本地 Marketplace 安装（推荐）

在 `zxc_dev` 分支的仓库根目录执行：

```bash
npm run deploy:claude -- --dry-run  # 查看将安装还是更新；不构建、不修改 Claude 配置
npm run deploy:claude              # 首次安装，以后用同一条命令更新
```

脚本从当前工作区构建 `dist/claude-marketplace`。首次会注册本地市场并安装到用户范围；之后只更新同一个市场和插件，不覆盖已保存的配置。首次安装默认使用 `mcp_config.json` 中的 `127.0.0.1:8766` 代理并自动查找 Codex。可用 `npm run deploy:claude -- --proxy-url inherit --codex-path /opt/homebrew/bin/codex` 指定其他首次配置；已安装后用 `/plugin configure` 修改。

部署后重启 Claude Code，用 `/mcp` 确认 `plugin:codex-overseer:overseer` 已连接。不需要修改 `.zshrc`；如果曾把开发版加入 `CLAUDE_CODE_PLUGIN_DIRS`，请先移除该路径，避免重复加载。

- **启动选项**：在 `/plugin configure codex-overseer@overseer-local` 修改 `proxy_url`（HTTP(S) 地址或 `inherit`）和 `codex_path`（绝对路径或 `auto`），重启生效。代理只传给本插件及子进程，沿用 `mcp_config.json` 的大小写变量和本地免代理列表。`inherit` 和 `auto` 保留原有环境配置。
- **保留市场目录**：本地市场可能直接从生成目录加载。不要移动或清理 `dist/claude-marketplace`。打包产物不依赖仓库的 `node_modules`，也不纳入 Git。
- **更新**：修改源码后重新运行 `npm run deploy:claude`。发布新版本时同时递增 `claude-code/.claude-plugin/plugin.json` 的版本；相同版本重建时，本地目录版会在下次启动读取新文件。
- **卸载**：运行 `claude plugin uninstall codex-overseer@overseer-local`；如不再使用此市场，再运行 `claude plugin marketplace remove overseer-local`。插件的作业数据单独保留。

## 日常使用

- **委派**：说「让 Codex 在当前项目给这个模块补测试」；要只读就说「让 Codex 分析，不要改文件」。默认允许写工作区，不自动建 worktree；需要隔离时明确说「在独立 worktree 里做」。
- **控制台**：输入 `/codex-overseer:console`。可加参数，例如 `history`、`job <job_id> diff`、`quota`、`settings` 或 `board`。在控制台可以查看和管理任务、黑板、配额与默认设置；它是对话入口，不是常驻侧栏。
- **续跑与急停**：说「让 Codex 在任务 `<job_id>` 上继续……」或「中止 Codex 任务 `<job_id>`」。短任务直接回传；长任务先给作业 ID，允许后台 Bash 时尝试在完成后查回结果，也可手动查询。

默认数据目录是 `~/.claude/codex-overseer`，不会读取 Antigravity 的历史或设置。用 `CODEX_OVERSEER_CLAUDE_DATA_DIR` 指定其他目录。当前会话默认使用 Claude Code 的会话 ID；「全部历史」只指这个数据目录下的作业。删除历史不删除 worktree，批量清空会保留运行中任务和仍有 worktree 的记录。

## 开发模式（不安装）

如仅想试用源码，在仓库根目录执行 `npm ci`，再从目标项目目录运行 `claude --plugin-dir /绝对路径/agy-whip-codex/claude-code`。不要和市场版同时加载。

Claude Code 从 `.mcp.json` 启动插件。以下开关使启动脚本从本目录的 `mcp_config.json` 读取 `127.0.0.1:8766` 代理配置，只应用到 MCP 服务和它启动的 Codex 进程，不改变 Claude Code 本身的代理：

```bash
CODEX_OVERSEER_USE_LOCAL_PROXY=1 \
  claude --plugin-dir /绝对路径/agy-whip-codex/claude-code
```

如果终端里的 `codex` 是 shell 函数或别名，MCP 不会解析它。可在启动命令前加 `CODEX_BINARY_PATH=/实际路径/codex` 指定可执行文件。控制台沿用原项目的发布检查；如不希望查询 GitHub，可在启动前设置 `CODEX_OVERSEER_DISABLE_UPDATE_CHECK=1`。

## 更新本机 Antigravity 插件

以下命令在仓库根目录运行，只部署 Antigravity 版，不更新 Claude Code Marketplace：

```bash
npm run deploy:agy -- --dry-run   # 拉取和构建，但不替换安装目录
npm run deploy:agy                # 退出 Antigravity 后执行
```

脚本从最新 `origin/main` 的临时 worktree 构建，不切换当前分支。它更新 `~/.gemini/config/plugins/agy-whip-codex`，先将旧安装移到 `~/.gemini/plugin-backups/`，再写入新版。新版 `mcp_config.json` 使用上游的启动命令和参数，保留同名 MCP 服务的本机环境变量（如代理和 Codex 路径）；不会复制其他自定义字段，也不迁移运行数据或修改 Claude Code 配置。脚本拒绝替换 Git checkout。部署完成后重新打开 Antigravity。

## 本地验证

在仓库根目录运行 `claude plugin validate ./claude-code` 校验插件，运行 `npm test` 验证 MCP 接入。自动测试使用临时目录和模拟 Codex，不消耗 Codex 额度。
