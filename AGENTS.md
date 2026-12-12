# CodeBuddy HUD (codebuddy-hud) — AGENTS.md

CodeBuddy Code v2.188.0 启动 statusLine 管理器时调度一次刷新，此后监听 **session / result / permission / settings / cost / runtimeModelChanged** 六类事件。最后一次调度约 300ms 后，宿主通过 stdin 传入 JSON，HUD 输出 ≤3 行 ANSI 看板后退出。CommonJS，Node >=18。

## 硬约束

1. **零 npm 依赖**：仅用 Node 内置模块（`fs`/`path`/`readline`/`crypto`/`os`/`child_process`/`https`/`http`）。
2. **恒 `exit(0)` 且极速**：预算 <1500ms（p50 ~200ms），stdin 保底 800ms；内部异常静默降级，监听 stdout/stderr error 防 EPIPE；用 `process.exitCode = 0` + 自然排空，禁用 `process.exit()`。
3. **严格 ≤3 行**：宿主逐块接收 stdout，已收文本不足 10240 个 UTF-16 码元时追加整块，最终保留前 3 个非空行。`display.maxLines` 结构上限 3。无数据行隐藏，字段缺失用 `--`。
4. **终端安全**：所有外部文本经 `sanitizeTerminalText()`（ANSI/OSC/DCS/APC/PM/SOS、C0/C1、Bidi）；`effort` 白名单；主题值经 `resolveTheme` 的 SGR 白名单。
5. **数据真实**：真实宿主的 `cost` 固定五键，不含 `credits`。Cache 和 Credits 均从 transcript 读取。Credits 未扫完时隐藏，扫完后仍可能漏计 `credit-usage` 或重复累计同一消息。`--status` 演示样本可通过 `cost.credits` 提供示例值。核对账目见 module-reference §10。

## 架构

```
runtime/bin/codebuddy-hud.js   入口；--setup/--status/--uninstall/--theme/--footer/--doctor|-d [--json]/--update/--version|-v/--help|-h
  ├ parser.js / config.js / model-info.js          payload 解析、配置/主题合并、effort/credits
  ├ renderer.js + renderer/{format,diff-render,agents-render}.js  3 行组装与分段渲染
  ├ transcript.js / session-stats.js               transcript 遥测、/clear 基线与 /compact 新鲜度
  ├ git.js / encoding.js / sanitize.js             环境探测与终端安全
  ├ paths.js / lang.js                             状态路径与 i18n
  ├ statusline-installer.js / settings-file.js     settings.json 原子写入、shim、技能挂载
  ├ uninstall.js / update-checker.js               卸载清理、后台版本检测与主动更新
  ├ doctor.js / theme-selector.js / footer-mode.js 诊断、换肤、官方第 4 行底栏模式
  └ codebuddy-hud.config.json                      内置默认配置（theme/display/thresholds）
tests/fixtures/*.json      3 个 payload fixture
tests/unit/*.test.mjs      26 个单元测试文件
scripts/                   install.ps1/.sh、bootstrap.js、run-tests.js、verify-*.js
.codebuddy-plugin/plugin.json · skills/hud-config/SKILL.md   插件元数据与伴生技能
```

> **单一来源**：宿主时序/上限/降级 → [architecture_zh.md](docs/architecture_zh.md)（英文 [architecture.md](docs/architecture.md)）；模块签名/常量/状态 schema/环境变量 → [module-reference.md](docs/module-reference.md)；用户安装/升级/卸载 → [README.md](README.md) / [README_en.md](README_en.md)。本文件只保留硬约束、高频陷阱与指针。

## 测试与验证

```bash
npm test                     # 全量单测（run-tests.js 自动喂全量路径，兼容 Node 18~24+）
npm run verify               # 11 个 E2E 场景
npm run verify:install       # 隔离宿主安装/卸载
node runtime/bin/codebuddy-hud.js --status
```

## 关键陷阱

1. **测试隔离**：改动后必须 `npm test` + 2 个 verify 全绿；测试同时隔离 `CODEBUDDY_HOME`、`CODEBUDDY_SETTINGS_PATH` 与 runtime 副本。
2. **Windows `.cmd`**：烘焙 `process.execPath`；`%`→`%%`；非 ASCII 路径用 8.3 短路径并前置 `@chcp 65001 >nul`；安全 ASCII 路径省略引号、含空格/非 ASCII 保留（受宿主 `spawn(..., { shell: true })` 经 `cmd.exe /d /s /c` 解析多层引号的兼容限制）；UTF-8，严禁 UTF-16LE。
3. **编码探测**：`spawnSync('chcp.com')` 免 shell、超时 300ms；成功缓存 1h，失败当帧 ASCII 且仅缓存 60s（`probeTtlMs`）；`FORCE_ASCII/UNICODE` 优先。
4. **错误日志**：`~/.codebuddy/codebuddy-hud-error.log` 超 1MB 自动重置。
5. **Cache 口径**：从 EOF 回扫至多 200 条/256KiB，用 transcript 的 `providerData.rawUsage` 或 `providerData.usage` 计算近期命中率 `sum(hit)/sum(prompt)`。无可用分母时显示 `cache --`。有分母但缺少可识别的命中字段时可能显示 `0%`。
6. **Token 占用**：HUD 用 `used_percentage` 辅助判断是否要把缓存加回输入量。如果合计超过已知窗口大小，保留原始 `input_tokens`，此时分子可能与宿主百分比不一致。`out` 单独显示。
7. **配置与写入**：`deepMerge` 跳过 `__proto__`、深度上限 64；JSONC 不改字符串内容，原子替换保留 POSIX 权限与软链，新配置/首次备份 `0600`。
8. **Payload 与工具**：团队会话可带 `team` 成员计数。工具活动从 transcript 的 `function_call`/`function_call_result` 读取并入 Line 3，payload 无顶层 `agents`/`tasks`。
9. **/clear**：宿主切换新 transcript；identity miss 即新会话，当前 payload 直接锚定新基线，Δ/⏱ 归零；无跨 identity handoff（旧机制已退役，存量由 uninstall 清理）。
10. **/compact**：宿主查找最近 usage 时跳过 compact 代理记录，压缩后可能仍返回上一笔 usage。HUD 用 transcript 判断新鲜度，识别为 `stale` 时显示 `--`。
11. **宿主刷新故障**：5s 超时回调可能先于 `close` 执行，导致已退出的 HUD 被判超时并清空状态栏。日志搜 `Status line command failed` 并核对具体错误。旧内容覆盖新内容还可能来自并发刷新乱序。两种复现见 architecture §4。
12. **技能与更新**：`--setup` 挂载 `skills/hud-config`（Junction/软链/复制三级降级），`--uninstall` 对称清理；渲染主进程保持零网络阻塞与零 `child_process` 预加载，仅在正常 statusLine `stdout` 写出后按 24h TTL 节流 `detached` 派生后台检查子进程写 `codebuddy-hud-update-status.json`（`CODEBUDDY_HUD_NO_UPDATE_CHECK=1` 可禁用），细节见 module-reference §21。
13. **Git**：Direct HEAD 零派生；`execFileSync` 免 shell（200ms）；10s 正缓存、无 HEAD 的 60s 失败负缓存、非 git 不派生；`child_process` 懒加载。细节见 module-reference §12。
14. **推理档位排查（2.191.0）**：先确认 statusLine 是否被调用，同模型 Session 改档可能不刷新。再分别核对 `/model` 面板、原生底栏和主请求，隔离自定义模型直接回车实测依次为 `Low`、`max`、`high`。`model` 仅含 `id/display_name`，切换回执不含档位。检查旧 `/effort` 及其相邻拒绝回执、其他会话对全局设置的写入。复现与解析顺序见 [README](README.md#为什么推理档位和-model-面板或原生底栏不同) 和 [module-reference §8](docs/module-reference.md#8-runtimemodel-infojs--推理强度归一化与-credits-解析)。

## 提交与发布

- 提交前必须通过 `npm test`、`npm run verify`、`npm run verify:install`；用例数以当次实际输出为准，严禁带错提交。
- Commit message 使用中文。
- 发布：更新 `package.json`、`.codebuddy-plugin/plugin.json`、`docs/` 目标版本与 `CHANGELOG.md` → 全量验证 → 创建注释 tag `vX.Y.Z` → 推送 master 与 tag → 创建 GitHub Release → 在隔离 `CODEBUDDY_HOME` 中真实远程安装并确认 `--status` 退出码 0。
