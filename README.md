# CodeBuddy HUD

[![CI](https://github.com/XisFool/codebuddy-hud/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/XisFool/codebuddy-hud/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/XisFool/codebuddy-hud)](https://github.com/XisFool/codebuddy-hud/releases/latest)
[![Node.js >=18](https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![npm dependencies](https://img.shields.io/badge/npm%20dependencies-0-2ea44f)](#安装)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> 面向 **CodeBuddy Code** 的终端状态栏看板与插件（StatusLine HUD Plugin），提供类似 Claude Code `cc-hud` 的事件驱动监控体验。
>
> HUD 启动后随宿主事件刷新，最多用 3 行显示模型与推理档位、Git 分支、上下文 Token、近期 Prompt Cache 命中率、代码变更、会话 Credits 统计和工具活动。
>
> 纯 Node.js 内置模块实现（零 npm 依赖）；push 到 master/main、PR 与每日定时任务会在 **macOS / Linux / Windows × Node 18/20/22** 矩阵上运行单元测试与安装验证。

[English](./README_en.md)

---

## 效果预览

![CodeBuddy HUD 预览](./assets/codebuddy-hud-preview.svg)

**UTF-8 终端**：

```text
Deepseek-V4.1-Flash ● max  │  main*  │  my-project  │  default
Context Token 249k/1M [███░░░░░░░] 25%  │  out 1.1k  │  cache 96.8%
Δ +1.7k -161  │  82.04 credits  │  ⏱ 2h47m  │  ◐ Edit: parser.js  ✓ Read ×3  ✓ Grep ×2
```

**GBK 终端**（Windows 默认代码页 936 等 Unicode 支持不佳的环境）自动降级为纯 ASCII 字形，数据与布局不变：

```text
Deepseek-V4.1-Flash max  |  main*  |  my-project  |  default
Context Token 249k/1M [###-------] 25%  |  out 1.1k  |  cache 96.8%
[D] +1.7k -161  |  82.04 credits  |  [t] 2h47m  |  [A] Edit: parser.js  [T] Read ×3  [T] Grep ×2
```

> 可用 `CODEBUDDY_HUD_FORCE_ASCII=1` / `CODEBUDDY_HUD_FORCE_UNICODE=1` 强制指定形态；乱码排查见「诊断」。

### 布局说明

- **Line 1（身份）**：模型名称、推理强度（如 `● max`）、Git 分支（`*` 表示有未提交改动）、工作区目录名、当前权限模式。
- **Line 2（资源）** 显示上下文输入量、窗口占用、输出 Token 和近期 Prompt Cache 命中率。HUD 参考宿主 `used_percentage` 判断是否加回缓存。若合计超过已知窗口大小，则保留原始输入量，可能与百分比不一致。`/compact` 完成后宿主可能继续显示上一帧。后续刷新时，HUD 若结合 transcript 确认压缩后的用量缺失或过时，会显示 `--` 并提示等待更新。
- **Line 3（会话活动）** 显示代码变更 `Δ +N -M`（ASCII 下为 `[D]`）、Credits、耗时、当前工具和本轮已完成的工具调用次数（最多 3 项）。Δ 和耗时按会话基线计算。Credits 和工具活动从 transcript 读取。

CodeBuddy Code 2.191.3 最多保留 HUD 输出的前 3 个非空行。HUD 隐藏无数据的行，部分缺失字段用 `--` 占位（如 `cache --`）。

---

## 安装

要求：Node.js >= 18（安装脚本会先校验）。在普通终端中执行一条命令，无需克隆仓库或配置环境。

**Windows（PowerShell）**

```powershell
irm https://raw.githubusercontent.com/XisFool/codebuddy-hud/master/scripts/install.ps1 | iex
```

**Windows（CMD）**

```cmd
powershell -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/XisFool/codebuddy-hud/master/scripts/install.ps1 | iex"
```

**macOS / Linux（Bash）**

```bash
curl -fsSL https://raw.githubusercontent.com/XisFool/codebuddy-hud/master/scripts/install.sh | bash
```

> **为什么要运行安装脚本？** 本项目的插件清单（`.codebuddy-plugin/plugin.json`）只声明元数据。宿主清单没有顶层 `statusLine` 字段，安装脚本负责下载运行时并把 `statusLine.command` 写入 `settings.json`。

安装器会：

1. 查询最新 Release 的 `tag_name` 并将 runtime 固定到该 release（下载失败最多重试 3 次，按 1s、2s 退避；`bootstrap.js` 自身仍取自 master）。
2. 部署 runtime 至 `~/.codebuddy/codebuddy-hud-runtime/`（核心代码在 `runtime/` 子目录）。
3. 备份并写入 `~/.codebuddy/settings.json` 的 `statusLine.command`。Windows 安装时自动测试能否用 Node 绝对路径直启，检测失败则使用 `.cmd`。两种方式都不依赖系统 PATH。
4. 注册 PATH：Windows 追加到用户级注册表 PATH；macOS / Linux 在 PATH 含 `~/.local/bin` 时创建软链接。`CODEBUDDY_HUD_NO_PATH=1` 可跳过。
5. 挂载 `hud-config` 技能至 `~/.codebuddy/skills/hud-config/`（Windows 优先 Junction，POSIX 优先软链接，失败降级为复制），之后可在会话内用自然语言换肤与定制。

**幂等**：重复运行同一条命令即可修复、升级或清理旧版本残留。

**更新**　运行 `codebuddy-hud --update` 或重跑安装命令来升级。正常状态行输出后，HUD 可在后台联网检查新版本，默认间隔 24 小时。检查不会自动安装更新。

**首次显示**　安装后重启 CodeBuddy Code。状态行管理器启动时会安排刷新，无需先发送消息。

**网络受限、离线或自建发行源**：镜像加速、Git Clone 本地安装、Fork 安装见 [docs/install-advanced_zh.md](docs/install-advanced_zh.md)。

---

## 安装验证

```bash
# 1. settings.json 中应存在指向 runtime 的 statusLine.command
grep -A2 '"statusLine"' ~/.codebuddy/settings.json

# 2. 直接运行入口，应以演示数据渲染 3 行看板后退出
node ~/.codebuddy/codebuddy-hud-runtime/runtime/bin/codebuddy-hud.js --status
```

Windows PowerShell：

```powershell
Get-Content "$env:USERPROFILE\.codebuddy\settings.json"
& "$env:USERPROFILE\.codebuddy\codebuddy-hud-runtime\runtime\bin\codebuddy-hud.cmd" --status
```

> 下文以 `codebuddy-hud` 简记入口：一键安装已自动注册 PATH；若未生效，请确认 `~/.local/bin` 在 PATH 中或使用上面的完整路径。

**如何判断是否正常**

- `--status` 使用演示数据。要确认宿主已调用 HUD，请查看交互会话底部。空闲时不会定时刷新，持续空白请按下方步骤诊断。
- `cache --` 表示缺少可用的近期命中率数据。Credits 扫描未完成或缺少记录时会隐藏。CodeBuddy Code 2.191.0 的 `cost` 没有 `credits`，`total_cost_usd` 固定为 0。transcript 统计可能漏计或重复，核账请以服务方记录为准。

---

## 诊断

```bash
codebuddy-hud --doctor   # 体检 Node 环境、settings.json 与 statusLine 指向、终端编码、Git、transcript 访问
```

| 现象 | 处理 |
| :--- | :--- |
| 底部始终无 HUD | 运行 `codebuddy-hud --doctor` 核对命令路径。在宿主日志中搜索 `Status line command failed`，检查退出码、stdin 错误或超时 |
| ⏱ 耗时或工具状态不会实时走字跳动 | 正常现象，见「宿主刷新机制与局限说明」 |
| 乱码 / 方块符号 | 运行 `chcp 65001` 切换 UTF-8；仍不兼容时设 `CODEBUDDY_HUD_FORCE_ASCII=1`，或设 `CODEBUDDY_HUD_FORCE_UNICODE=1` 强制 Unicode |
| `cache --` / 无消费数据 | 遥测字段不可得时的正常降级，见「安装验证」 |
| `/clear` 后 Δ / 耗时表现 | 宿主会切换会话和 transcript。HUD 收到新会话首帧时重建基线，零值暂时隐藏 |
| 需要排查底层错误 | 查看 `~/.codebuddy/codebuddy-hud-error.log`（超过 1MB 自动轮转） |

---

## 卸载

```bash
codebuddy-hud --uninstall
```

卸载程序会：

- 仅当当前 `statusLine` 仍指向本 HUD 时，从安装时的备份还原；若备份里的命令本身也指向 codebuddy-hud，则直接移除 `statusLine` 项。安装后你自行替换或删除的 `statusLine` 保持不变。同时仅在 `tui.statusLine` 处于 HUD 托管的 `clean`/`off` 模式时按备份安全还原或清理（保留你在 `tui` 下的其他字段及自定义数组）。
- 删除 Windows `.cmd` shim，清理 HUD 自身的缓存与状态文件；技能只清理指向本 HUD 源目录的链接或带归属标记的复制目录，未知同名目录会保留。
- 清理 PATH 注册：移除 Windows 用户级注册表 PATH 中的 runtime bin 目录；macOS / Linux 上删除 `~/.local/bin/codebuddy-hud` 软链接（设置了 `CODEBUDDY_HOME` 时自动跳过）。

用户主题配置（`codebuddy-hud.config.json`）与 `~/.codebuddy/codebuddy-hud-runtime/` 运行时目录会被保留（可手动删除）；除 `statusLine` 与 HUD 托管的 `tui.statusLine` 外不会改动 `settings.json` 的其他配置项。

安装与卸载保留 `settings.json` 未涉及的注释、BOM 和格式。卸载后若文件与安装前备份不同，原文另存为旁边的 `.bak.codebuddy-hud.retained-<time>-<pid>`，路径会在卸载输出中显示；也可用 `codebuddy-hud --doctor` 查看残留副本（只列出、不自动删除）。

---

## 主题

内置 5 套主题，每套均提供深色 / 浅色两种配色：

| 主题 | 说明 |
| :--- | :--- |
| `ocean`（默认） | 深海青蓝 |
| `emerald` | 翡翠绿 |
| `cyberpunk` | 赛博朋克（粉紫；模型、分支、项目名及 out Token 同色） |
| `amber` | 琥珀金 |
| `monochrome` | 黑白极简 |

```bash
codebuddy-hud --theme           # 交互式选择：↑/↓ 实时预览，1-5 数字快选，Enter 确认，Esc 取消
codebuddy-hud --theme cyberpunk # 直接指定
codebuddy-hud --theme list      # 仅列出全部主题
```

也可以在 CodeBuddy Code 会话中直接描述需求（内置 `hud-config` Skill 会写入配置），例如：“把 HUD 主题换成 cyberpunk”。

`themeMode` 默认 `auto`，结合终端背景信号（如 `COLORFGBG`）自动切换深 / 浅配色，也可强制 `dark` 或 `light`。

---

## 官方第 4 行底栏模式 (`--footer`)

CodeBuddy Code 在 HUD 下方单独渲染原生底栏。常称“第 4 行”，实际行数取决于 HUD 内容和终端布局。以下三种模式已在 2.191.0 的交互会话中验证。

| 模式 | 效果 | 写入 `settings.json` 的 `tui.statusLine` |
| :--- | :--- | :--- |
| `full`（默认） | 显示宿主默认底栏 | 移除 `tui.statusLine`（若 `tui` 为 `{}` 则一并移除） |
| `clean`（推荐去重） | 隐藏原生模型与推理档位，保留快捷键、权限提示等 | `["agents", "shortcuts", "permission", "thinking", "shells", "context-remaining", "tokens"]` |
| `off` | 隐藏全部可配置的原生底栏片段，保留 HUD | `[]` |

```bash
codebuddy-hud --footer          # 交互式选择：↑/↓ 实时预览第 4 行状态，1-3 快选，Enter 确认，Esc 取消
codebuddy-hud --footer clean    # 直接切换为推荐去重模式
codebuddy-hud --footer list     # 列出全部模式及当前激活状态
```

安装时也可直接指定：`codebuddy-hud --setup --footer clean`（TTY 下交互安装会在选完主题后继续提示选择底栏模式；非 TTY 保持默认 `full`）。

---

## 配置

可选。在项目根目录创建 `codebuddy-hud.config.json` 仅对当前项目生效；在 `~/.codebuddy/` 创建同名文件对所有项目生效。优先级：项目 > 用户 > 内置默认。下面是完整字段与默认值：

HUD 配置使用严格 JSON（不含注释或尾逗号）；单个文件超过 256 KiB 时忽略该层。换主题遇到无效配置会报错并保留原文件。

```json
{
  "theme": "ocean",
  "themeMode": "auto",
  "language": "en",
  "defaultEffortLevel": null,
  "thresholds": {
    "warning": 0.7,
    "critical": 0.9
  },
  "cacheHitThresholds": {
    "excellent": 80,
    "partial": 50
  },
  "display": {
    "showTokenBar": true,
    "showCacheHitRate": true,
    "showDiffStats": true,
    "showCost": true,
    "showDuration": true,
    "showToolActivity": true,
    "showGitBranch": true,
    "showGitDirty": true,
    "showCurrentDir": true,
    "showVersion": false,
    "showPermissionMode": true,
    "maxLines": 3,
    "progressBarWidth": 10,
    "toolActivityTailBytes": 16384,
    "useNerdFonts": false,
    "unicode": "auto"
  }
}
```

- `language`：界面语言 `zh` / `en`（内置默认 `en`；设为其他值时按系统 locale 判定）。
- `defaultEffortLevel` 默认为 `null`。缺少档位信息时，HUD 显示 `--`，不按模型名猜测。可显式指定 `low`、`medium`、`high`、`xhigh`、`max` 或 `ultracode` 作为显示兜底，不影响模型请求。旧配置中显式写入的 `"medium"` 仍生效，删除该项或改成 `null` 即可取消。
- `thresholds`：上下文进度条的警告 / 危险阈值；`cacheHitThresholds`：缓存命中率配色分级阈值。
- `display.*`：各片段开关与显示参数。`maxLines` 超过宿主硬截断的 3 行不会多显示，建议保持默认；`toolActivityTailBytes` 是工具活动的尾读字节数（低于 `64` 重置为 `16384`，上限 `262144`）；`unicode` 取值 `auto` / `true` / `false`。

**只显示 Git 分支**。在 `display` 中设置 `"showGitDirty": false`，HUD 将只读 Git HEAD，跳过 `git status` 和 Git 状态缓存。分支名保留，未提交改动的 `*` 随之隐藏，第三行的增删行数不受影响。默认值为 `true`。如果 `showGitBranch` 为 `false`，HUD 会跳过整个 Git 检测。

### 环境变量

| 变量 | 作用 |
| :--- | :--- |
| `CODEBUDDY_HOME` | 覆盖 HUD 使用的 `~/.codebuddy` 目录（安装、状态、技能、缓存） |
| `CODEBUDDY_SETTINGS_PATH` | 指定 HUD 读写的 `settings.json`。自定义路径时请确认宿主也在使用同一文件 |
| `CODEBUDDY_HUD_DIR` | 指定 HUD 专用安装目录。可用新目录、空目录或已有 HUD 安装目录。升级会整体替换该目录，不能使用 CodeBuddy 主目录或设置文件所在目录 |
| `CODEBUDDY_HUD_VERSION` | 指定 bootstrap 安装的 Release tag；`--update` 自行查询最新 Release |
| `CODEBUDDY_HUD_MIRROR` | 为安装、更新与 tag 查询添加镜像前缀 |
| `CODEBUDDY_HUD_BOOTSTRAP_URL` | 覆盖 bootstrap.js 下载源（安装与 `--update`） |
| `CODEBUDDY_HUD_LATEST_RELEASE_URL` | 覆盖 Latest Release 查询 URL（旧名 `CODEBUDDY_HUD_REMOTE_PKG_URL`） |
| `CODEBUDDY_HUD_RAW_BASE` | 直接指定 runtime 下载源并跳过 tag 查询 |
| `CODEBUDDY_HUD_NO_PATH` | 设为 `1` 跳过安装时的 PATH 自动注册 |
| `CODEBUDDY_HUD_NO_UPDATE_CHECK` | 设为 `1` 禁用后台版本检查 |
| `CODEBUDDY_HUD_FORCE_ASCII` / `CODEBUDDY_HUD_FORCE_UNICODE` | 强制 ASCII / Unicode 字形 |
| `CODEBUDDY_HUD_NO_GIT_CACHE` | 设为 `1` 绕过 Git 持久化缓存 |

镜像与 Fork 相关变量的用法见 [docs/install-advanced_zh.md](docs/install-advanced_zh.md)。

---

## 命令行参考

| 命令 | 说明 |
| :--- | :--- |
| `--setup [--theme <name>] [--footer <mode>]` | 将 `statusLine` 写入 `settings.json`、生成 Windows `.cmd` shim 并挂载 `hud-config` 技能（TTY 下交互引导主题与底栏模式，也可显式指定；供源码本地安装使用，PATH 注册由一键安装脚本完成） |
| `--status` | 以演示数据渲染一次看板并退出 |
| `--theme [name\|list]` | 交互式主题选择器；`list` 列出主题；带名称时直接切换 |
| `--footer [mode\|list]` | 交互式官方第 4 行底栏模式选择器；`list` 列出模式；支持 `full\|clean\|off` 直接切换 |
| `--doctor` / `-d` `[--json]` | 输出环境诊断报告（`--json` 输出结构化数据） |
| `--update` | 检查最新 Release 并在落后时下载 bootstrap 完成自举升级（仅用户主动调用） |
| `--uninstall` | 卸载并在当前 `statusLine` 仍指向本 HUD 时从备份还原 `statusLine` 与 HUD 托管的 `tui.statusLine`，清理已挂载技能与 PATH 注册 |
| `--version` / `-v` | 输出当前版本号并退出 |
| `--help` / `-h` | 输出命令行选项帮助信息并退出 |

`--version`/`-v`、`--help`/`-h` 优先于安装、卸载等操作，且不读取 stdin。`--theme --help` / `--footer --help`（或 `-h`）只列出对应选项，TTY 下也不交互；与 `--setup` 组合时显示全局帮助。

---

## 跨平台说明

- **Windows** 安装或升级时会显示 `direct Node.js` 或 `.cmd shim`。如 Node 路径含空格、路径包含不支持的字符或启动验证失败，安装器会选用 `.cmd`。直启成功后也保留 `.cmd` 供手动调用。更换 Node 路径或终端编码后，重新运行 `--setup` 可重新检测。
- **ASCII 降级**：终端不支持 Unicode 时自动切换为纯 ASCII 符号，功能不受影响。
- **macOS / Linux**：直接以 `node` 调用入口，无需 shim。

---

## 宿主刷新机制与局限说明

**为什么耗时和工具活动不会每秒更新？** CodeBuddy Code 的状态行管理器按事件刷新，空闲时不轮询。以下行为已在 **2.191.3** 的 Windows 发布包中复核，并于 **2.191.9** 发布包中静态复核未变（未做登录态回放）。

- **调度**　启动时安排一次刷新，之后监听 `session`、`result`、`permission`、`settings`、`cost`、`runtimeModelChanged`。每次调度重置 **300 ms** 定时器。模型变更事件仅对当前会话生效。
- **输出**　每次执行时宿主启动子进程，经 stdin 发送 JSON。接收每块 stdout 前，若已收文本少于 **10240 个 UTF-16 码元**，宿主会追加整块，因此总长度可能超过该值。成功时逐行去除首尾空白，保留前 3 个非空行。
- **偶发空白**　宿主按子进程的 `close` 回调判定完成。受控测试中，命令已在 **5 秒**内退出，但宿主事件循环阻塞，先处理了超时回调，结果判为失败并清空 HUD。后续刷新成功时会恢复。遇到空白时，可先在 `Status line command failed` 日志里核对具体错误。
- **旧内容覆盖新内容**　300 ms 去抖只合并尚未开始的刷新。两次命令同时运行时，宿主按完成顺序写入结果。隔离测试中，让旧会话的命令延迟完成后执行 `/clear`，终端先显示新会话的帧，随后又显示旧会话的帧。

复现条件和观测结果见 [宿主执行流与生命周期](docs/architecture_zh.md#4-单次交互执行流与生命周期时序-execution-flow)。

### 为什么推理档位和 `/model` 面板或原生底栏不同？

在 CodeBuddy Code **2.191.3** 的 Windows 隔离测试中，全局档位为 `max`，用 `/model` 切到只支持 `low / medium / high` 的自定义模型时，面板显示 `Low`。直接回车后，原生底栏仍显示 `max`，本机模拟接口收到的主请求则使用 `reasoning_effort: "high"`。宿主会按模型能力调整请求档位（**2.191.9** 静态复核确认上述逻辑及同模型 `setOverrideThinking` 不派发刷新事件的行为未变）。

| 现象 | 排查方法 |
| --- | --- |
| 面板显示了上次保存的档位，回车后没有应用 | 用左右键明确调档再确认。即使按 Esc 取消，下次打开面板也可能看到上次调过的值。 |
| 只改同一模型的 Session 档位，HUD 没变 | 宿主可能没有立即调用 HUD。2.191.3 实测下一条主请求已用新档位，`/model` 确认记录和后续状态行输入均未提供该档位。 |
| `/effort max` 提示当前模型不支持 | 查看命令回执。若之前成功设为 `low`，HUD 在下次刷新读到拒绝回执后会保留 `low`。 |
| HUD 显示旧值或其他会话的档位 | HUD 优先读取本会话的 `/effort`，旧记录可能盖过后续 `/model` 选择。全局设置也可能被另一会话改写。核对最近的 `/effort` 回执，必要时用模型支持的档位重新设置。普通 `/effort` 会写入全局设置。 |

---

## 开发

```bash
git clone https://github.com/XisFool/codebuddy-hud.git
cd codebuddy-hud

node runtime/bin/codebuddy-hud.js --setup   # 注册到本机 CodeBuddy
npm link                                    # 可选：全局 codebuddy-hud 命令

npm test && npm run verify && npm run verify:install   # 全量验证
npm run benchmark                            # 可选，隔离测速，需 Git 支持 init -b
```

CI 会在 push 到 master/main、PR 与每日定时任务时运行 3 OS × Node 18/20/22 矩阵：`npm test`（单元测试）、`npm run verify`（E2E：payload 渲染、CLI 形态与边界场景）、`npm run verify:install`（隔离宿主下的真实安装 / 卸载，CI 直接调用 `node scripts/verify-install.js`）。

基准测试使用临时仓库、合成会话和独立运行时。每个场景预热 3 次，再交替采样 30 次，记录新进程启动至退出的 P50、P95、最大毫秒数和失败数。Windows 启动对照包含宿主使用的 Shell，其他场景直接运行 Node。结果不含宿主约 300 ms 的防抖时间。

参考文档：

- [AGENTS.md](AGENTS.md) — 开发硬约束、避坑指南与提交验证闭环（含源码目录结构）。
- [docs/architecture_zh.md](docs/architecture_zh.md) — 系统架构与数据流（英文版：[architecture.md](docs/architecture.md)）。
- [docs/module-reference.md](docs/module-reference.md) — 模块接口与落盘状态参考。
- [docs/install-advanced_zh.md](docs/install-advanced_zh.md) — 镜像、本地与 Fork 安装。
- [CHANGELOG.md](CHANGELOG.md) — 版本变更记录。

---

## 许可证

本项目基于 [MIT License](LICENSE) 开源发布。
