# CodeBuddy HUD 系统架构设计全景文档

> **目标版本：** `v0.4.0+`  
> **宿主核验基线：** [CodeBuddy Code CLI v2.188.0](https://www.npmjs.com/package/@tencent-ai/codebuddy-code/v/2.188.0)，Windows，2026-12-01。§4 的刷新行为于 2026-12-16 在 v2.191.3 上复核，并于 2026-12-25 对 [v2.191.9](https://www.npmjs.com/package/@tencent-ai/codebuddy-code/v/2.191.9) 发布包做静态复核（未在登录会话中回放）。
> **底层运行环境：** 纯 Node.js 标准库 (`>= 18.0.0`，绝对零外部 npm 依赖)

---

## 1. 架构总览与核心设计哲学

`codebuddy-hud` 是专为 **CodeBuddy Code** AI 结对编程终端助手量身打造的高性能状态栏看板插件。它在宿主触发会话事件时以极低的系统开销渲染紧凑、高信息密度的 ANSI 彩色状态看板；不作周期轮询刷新，启动时及宿主六类离散事件后去抖触发。

### 核心架构不变量（不可动摇的设计红线）：
1. **绝对零外部依赖 (Zero npm dependencies)**：
   - 纯基于 Node.js 原生标准库（`fs`, `path`, `os`, `crypto`, `child_process`, `readline`, `https`, `http` 等）构建，无需执行 `npm install`，分发体积保持在百 KB 级别。
2. **状态栏宿主契约 (Statusline Contract)**：
   - **执行预算**：整体单次执行预算 $\le 1500\text{ms}$，内部 Stdin 超时保底 $800\text{ms}$。定时器不能抢占同步文件调用或 JSON 解析。
   - **恒零退出码保证**：进程必须**恒定以 `process.exitCode = 0` 退出**。任何未捕获的运行时异常均重定向记录至 `~/.codebuddy/codebuddy-hud-error.log`（权限 `0o600`，上限 1MB 自动覆盖轮转），严禁抛出非零 Exit Code 破坏终端主会话。
   - **渲染输出行数约束**：终端渲染输出严格限制在 $\le 3$ 行，与宿主 stdout 前 3 行截断上限对齐，无数据行自动向上裁剪合并。
3. **真实遥测契约 (Truthful Telemetry)**：
   - HUD 从 transcript 计算近期 Cache 命中率及会话 Credits。缺少可用分母时显示 `cache --`，有分母但缺少可识别的命中字段时可能显示 `0%`。扫描尚未完成时隐藏 Credits，已完成扫描的计数范围见 §5.4。

---

## 2. 两层物理分层架构 (Two-Layer Design)

`codebuddy-hud` 实现了插件元数据声明层与底层运行时执行层的物理隔离：

```
┌──────────────────────────────────────────────────────────────────────────┐
│  插件声明层 (PLUGIN LAYER)  CodeBuddy/Agent 识别入口 (根目录与 skills/)  │
│   .codebuddy-plugin/plugin.json · skills/hud-config/SKILL.md             │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     │  bootstrap.js 执行原子安装与覆盖
┌────────────────────────────────────▼─────────────────────────────────────┐
│  运行时执行层 (RUNTIME LAYER)  ~/.codebuddy/codebuddy-hud-runtime/ 或本地源码检出 │
│   runtime/bin/codebuddy-hud.js    ← 注册到 settings.json 的 statusLine   │
│   runtime/bin/codebuddy-hud.cmd   ← Windows 平台绝对路径 Shim 启动脚本   │
│   codebuddy-hud.config.json (内置默认配置模板；主题预设在 config.js)     │
│   parser.js · config.js · paths.js · encoding.js · git.js · sanitize.js  │
│   lang.js · model-info.js · settings-file.js · statusline-installer.js   │
│   theme-selector.js · footer-mode.js · doctor.js · session-stats.js      │
│   transcript.js (逆向滑窗扫描与 SHA-256 增量遥测状态机) · uninstall.js   │
│   update-checker.js (24h 后台版本检测缓存与 --update 自举升级)            │
│   renderer.js (3 行看板装配引擎) ──> renderer/ (format, diff, agents)    │
└──────────────────────────────────────────────────────────────────────────┘
```

- **插件声明层 (Plugin Layer)**：包含 `.codebuddy-plugin/` 元数据声明与 `skills/hud-config/`，提供 AI Agent 自助交互配置能力。
- **运行时执行层 (Runtime Layer)**：包含所有核心业务逻辑、渲染管道、状态机缓存与跨平台 Shim 适配脚本。

---

## 3. 模块依赖拓扑图 (Module Dependency Graph)

> **注**：本图展示核心执行主链路与关键子系统流转；模块签名、常量与持久化契约详见 [docs/module-reference.md](module-reference.md)。

```mermaid
graph TD
    Entry["runtime/bin/codebuddy-hud.js"] --> Parser["runtime/parser.js"]
    Entry --> Config["runtime/config.js"]
    Entry --> Renderer["runtime/renderer.js"]
    Entry --> Doctor["runtime/doctor.js"]
    Entry --> ThemeSelector["runtime/theme-selector.js"]
    Entry --> FooterMode["runtime/footer-mode.js"]
    Entry --> Installer["runtime/statusline-installer.js"]
    Entry --> Uninstall["runtime/uninstall.js"]
    Entry --> UpdateChecker["runtime/update-checker.js"]
    Entry --> Paths["runtime/paths.js"]
    Entry --> Sanitize["runtime/sanitize.js"]
    Entry --> Lang["runtime/lang.js"]

    Config --> SettingsFile["runtime/settings-file.js"]
    Config --> Paths
    SessionStats["runtime/session-stats.js"] --> Parser
    SessionStats --> Paths
    ModelInfo["runtime/model-info.js"] --> Paths
    ModelInfo --> SettingsFile
    Git --> Paths
    Encoding --> Paths

    Renderer --> Transcript["runtime/transcript.js"]
    Renderer --> SessionStats
    Renderer --> Format["runtime/renderer/format.js"]
    Renderer --> DiffRender["runtime/renderer/diff-render.js"]
    Renderer --> AgentsRender["runtime/renderer/agents-render.js"]
    DiffRender --> Format
    AgentsRender --> Format
    AgentsRender --> Sanitize
    Renderer --> Encoding["runtime/encoding.js"]
    Renderer --> Git["runtime/git.js"]
    Renderer --> Sanitize
    Renderer --> Parser
    Renderer --> ModelInfo["runtime/model-info.js"]
    Renderer --> Lang

    Transcript --> Sanitize
    Transcript --> Paths
    Doctor --> Lang
    Doctor --> Paths
    Doctor --> Encoding
    Doctor --> Git
    Doctor --> Config
    Doctor --> Sanitize
    Doctor --> SettingsFile
    Doctor --> FooterMode
    ThemeSelector --> Config
    ThemeSelector --> Paths
    ThemeSelector --> Sanitize
    ThemeSelector --> Lang
    ThemeSelector --> Format
    ThemeSelector --> SettingsFile
    FooterMode --> Paths
    FooterMode --> Lang
    FooterMode --> SettingsFile
    FooterMode --> Config
    FooterMode --> ThemeSelector
    FooterMode --> Format
    Installer --> Paths
    Installer --> SettingsFile
    Installer --> Sanitize
    Installer -.->|lazy| ThemeSelector
    Installer -.->|lazy| FooterMode
    Uninstall --> Paths
    Uninstall --> SettingsFile
    Uninstall --> Sanitize
    Uninstall --> Installer
    Uninstall --> FooterMode
```

---

## 4. 单次交互执行流与生命周期时序 (Execution Flow)

宿主启动状态栏管理器时调度一次刷新，此后监听 **session / result / permission / settings / cost / runtimeModelChanged** 六类事件。模型变更仅触发当前会话刷新。每次调度都会重置 300ms 定时器。空闲时没有周期刷新，命令失败会清空状态栏，直到后续刷新成功。

宿主在已收 stdout 文本不足 10240 个 UTF-16 码元时追加整块。实测单次写入 16000 个 ASCII 字符，全部保留。命令成功时，宿主去除每行首尾空白，保留前三个非空行。

在 Windows 上复测了状态栏服务和管理器方法。两项问题此前也在 v2.188.0 上复现过；v2.191.9 发布包静态复核确认上述调度、超时、无并发取消/序号校验、10240/3 行上限、失败清空与 Windows `shell: true` 行为均未变化。[CodeBuddy Code CLI v2.191.3 发布包](https://www.npmjs.com/package/@tencent-ai/codebuddy-code/v/2.191.3)

| 现象 | 受控复现与结果 |
| --- | --- |
| 命令提前退出，状态栏仍判为超时 | 启动立即输出并退出的命令，再让宿主事件循环阻塞超过 5 秒。独立进程在 466 ms 内确认命令已退出。宿主恢复后先报告 `Command execution timeout and failed to terminate the process` 和空文本；测试夹具观测到随后 `close` 回调的退出码为 `0`（v2.191.9 发布包中，超时锁存后 `close` 回调直接静默返回，不再写入日志）。普通成功和非零退出的对照测试分别得到有效文本和带实际退出码的错误。 |
| 旧帧覆盖新帧 | 让第一条命令启动后延迟约 1.2 秒输出，再安排一次快速刷新。发布顺序为第 2 帧、第 1 帧，宿主最后保留第 1 帧。去抖只影响尚未启动的刷新，管理器写入结果时未检查它是否已被更新的刷新取代。 |

另外在隔离的交互终端测试了 `/clear`。让第 1 次状态行调用读取当时的 `session_id`，再延迟约 2.85 秒输出。读到第 1 次调用后执行 `/clear`，后续调用立即输出。两个 stdin JSON 的 `session_id` 不同，终端先显示新会话的第 2 帧，再显示旧会话的第 1 帧。

阻塞测试验证了误判条件。排查具体会话时，结合 `Status line command failed` 的错误详情和子进程实际完成时间判断。单条超时日志无法区分命令本身运行过久和宿主延迟处理 `close`。

在另一次 2.191.3 隔离交互测试中，`/compact` 成功后仍显示上一帧。切换权限模式触发刷新时，宿主省略了 `context_window.current_usage`。HUD 读取该帧与 transcript 后，显示 `--` 并提示等待压缩后的用量。

```mermaid
sequenceDiagram
    autonumber
    actor Host as CodeBuddy 宿主 (事件触发)
    participant Entry as codebuddy-hud.js
    participant Stdin as Stdin 管道
    participant Engine as 解析与状态机子系统
    participant Renderer as renderer.js

    Host->>Entry: 派生 node codebuddy-hud.js 并喂入 stdin JSON
    activate Entry
    
    par 超时竞争与数据接收
        Entry->>Stdin: 启动 800ms 保底定时器 (TIMEOUT_MS)
        Entry->>Stdin: 累加接收 stdin 数据块 (上限 1MB)
    end

    alt Stdin 正常结束 (EOF)
        Entry->>Engine: parseCodeBuddyInput(rawStdin) 解析基础 Payload
    else 800ms 超时 / 超过 1MB / 读取错误
        Entry->>Stdin: process.stdin.destroy() (释放 libuv 句柄)
        Entry->>Engine: parseCodeBuddyInput(已收数据或空串)
    end
    Entry->>Engine: loadConfig(cwd) 合并配置 & getAvailableUpdate() 读本地更新缓存
    Entry->>Renderer: renderHUD(cbData, config, { updateInfo })
    Renderer->>Engine: getGitStatus() & getLogicalSessionCostData()
    Renderer->>Engine: getSessionUsageMetrics() & getTurnMetricsAndActivity()
    Renderer-->>Entry: 装配输出 ≤3 行 ANSI 看板字符串
    Entry->>Host: stdout.write(renderedOutput) (EPIPE 由 stdout.on('error') 静默捕获)
    opt 正常 statusLine && 未设 NO_UPDATE_CHECK && 距上次检查 ≥24h
        Entry->>Engine: stampUpdateCheck() 前置写入 lastCheck
        Entry-)Engine: detached + unref + windowsHide 派生 update-checker.js 后台检查
    end

    Entry->>Host: process.exitCode = 0 (libuv 事件循环自然排空退出)
    deactivate Entry
```

---

## 5. 核心子系统与底层机制深度解析

> 本节只讲各子系统「为什么这样设计」；签名、常量、判据、状态文件 schema 一律以 [module-reference.md](module-reference.md) 对应章节为唯一来源。

### 5.1 逆向滑窗遥测扫描 (`transcript.js`)
HUD 逆向扫描 transcript 尾部，聚合扫描窗口内的 API 调用与工具活动，按 `sum(hitTokens) / sum(promptTokens)` 计算近期 Cache 命中率。会话 Credits 另走前向增量扫描（§5.4）。v2.188.0 宿主源码在查找最新用量时跳过 compact 代理记录，因此 `/compact` 后可能仍返回前一次 API 调用的 usage。HUD 读取 transcript 判断新鲜度，识别为 `stale` 时隐藏输入量。本轮对 `/compact` 及下节 `/clear` 的核验依据为发布包源码，未在登录会话中回放这两个命令。扫描预算、字段优先级与判据见 [module-reference.md §10](module-reference.md#10-runtimetranscriptjs--逆向滑窗遥测与-checkpoint-状态机)。

### 5.2 Git 分支与状态非阻塞探测 (`git.js`)
关闭 `display.showGitBranch` 可跳过 Git 检测。仅关闭 `display.showGitDirty` 时只读取 HEAD，不访问 Git 状态缓存或启动 Git 子进程。默认完整模式在缓存未命中时免 shell 运行 `git status`，使用正负缓存减少重复查询。超时和缓存规则见 [module-reference.md §12](module-reference.md#12-runtimegitjs--git-分支与状态探测器)。

### 5.3 会话基线捕获与 `/clear` 判定 (`session-stats.js`)
CLI `/clear` 创建并切换到新会话，宿主按会话 ID 选择 transcript（另据 v2.191.9 静态核验，ACP 路径存在原地写入 `isSessionSeparator: true` 而不切换会话 ID 的分支；v2.191.4 `#215830` 修复的是分隔符后的上下文占用统计，不涉及 statusLine 并发乱序），但宿主累计的行数、耗时与 token 可能出现负增量或残留历史，因此 HUD 在状态目录记录会话基线，并在检测到「上下文断崖 / 回到初值 / 累计量倒退 / transcript 或 session 切换 / 显式清除信号」等重置迹象时重建基线，使 Δ 与 ⏱ 严格反映当前会话增量。identity 未命中即视为新会话，直接以当前 payload 累计为新基线，不依赖任何跨 identity 共享状态（旧 handoff 机制已退役）。判定条件、阈值与状态 schema 见 [module-reference.md §11](module-reference.md#11-runtimesession-statsjs--会话基线与-clear-重置状态机) 与 [§15](module-reference.md#15-runtimepathsjs--跨平台路径解析与目录管理)。

### 5.4 增量 SHA-256 Credits Checkpoint (`transcript.js`)
每次事件都全量重扫长 JSONL 会重复解析已有消费记录，因此以 transcript 绝对路径的 SHA-256 隔离状态文件，仅从 `offset` 增量解析，并以大小、mtime/ctime 与内容哈希识别截断、轮转与原地覆写后整体重建。扫描受 100ms 预算约束：未完成时保存进度并返回 `complete: false`，渲染层**隐藏** Credits 且不回退 payload（Credits 仅取 transcript 增量，真实遥测契约见 §1）；写到一半的尾行留待下次续读。扫描完成后，HUD 按记录累加 `providerData.rawUsage.credit`，独立 `credit-usage` 记录可能漏计，同一消息的重复记录可能多计（v2.189.0+ 宿主汇总还支持 `stage:team:` 全局去重、`billingUsage` 与 `providerData.credit`）。预算、失效条件与 version 5 schema 见 [module-reference.md §10](module-reference.md#10-runtimetranscriptjs--逆向滑窗遥测与-checkpoint-状态机) 与 [§15](module-reference.md#15-runtimepathsjs--跨平台路径解析与目录管理)。

### 5.5 多层级配置合并与主题引擎 (`config.js`)
配置按「内置默认 → 随包 → 用户全局 → 项目局部」四层 `deepMerge`，再由 `resolveTheme` 后处理（后处理而非合并层；`--theme <name>` 是写入用户配置的持久操作，不是运行时覆盖层）。项目配置不可信，因此合并跳过 `__proto__`、限制递归深度，主题覆盖值只能是严格 SGR 序列或受限短字符串，未知颜色名降级为无样式文本，阻断项目配置的终端注入。effort 的 transcript 信号按 transcript 哈希持久化，使长任务可凭尾部扫描裁决并在冷启动时有兜底。5 套预设、校验规则与 effort 解析链见 [module-reference.md §3](module-reference.md#3-runtimeconfigjs--多层配置合并与主题引擎) 与 [§8](module-reference.md#8-runtimemodel-infojs--推理强度归一化与-credits-解析)。

### 5.6 3 行自适应布局 (`renderer.js`)
宿主（源码复核确认仍为常量）仅保留 stdout 前 3 个非空行，HUD 的 3 行输出契约与之严格对齐：Line 1 标识与状态、Line 2 Tokens 与上下文、Line 3 变更/消费/耗时并**并入工具活动**，确保关键信息在截断下完整可见；无数据的行整行隐藏，字段缺失以 `--` 占位。Line 2 以 `fresh` / `stale` / `unknown` 三态表达上下文数据的可信度，避免 `/compact` 后展示过期数字。各行字段、排版与三态渲染细则见 [module-reference.md §4](module-reference.md#4-runtimerendererjs--3-行看板装配与布局编排)。

---

## 6. 终端安全威胁模型与过滤机制

所有外部文本输出前必须调用 `runtime/sanitize.js` 的 `sanitizeTerminalText()`：

| 攻击威胁 | 载荷示例 | 防御过滤实现 (`runtime/sanitize.js`) |
| :--- | :--- | :--- |
| **ANSI CSI 注入** | `\x1b[2J\x1b[H` (清屏覆盖攻击) | 正则剔除 `/\x1b\[[0-?]*[ -/]*[@-~]/g` |
| **OSC 剪贴板/标题劫持** | `\x1b]52;c;...\x07` (剪贴板注入) | 正则剔除 OSC（含 C1 `0x9D` 形式）至 BEL / ST(`\x1b\\`、`0x9C`) / 输入结尾 |
| **DCS/APC/PM/SOS 串式注入** | `\x1bP+q544e\x1b\\`、`\x1b_G...\x1b\\` | 整串吞至 ST 或未终止串结尾（含 C1 `0x90/0x98/0x9E/0x9F` 形式），payload 不残留 |
| **Unicode Bidi 伪装** | `\u202E` (从右向左覆盖伪装) | 剔除 `U+200B` ~ `U+200F`、`U+202A` ~ `U+202E`、`U+2028/U+2029`、`U+2060`、`U+2066` ~ `U+206F`、`U+061C` 等格式控制符 |
| **C0/C1 控制符污染** | `\x00-\x1F`, `\x7F-\x9F` | 剔除全部 C0/C1 控制符（含 NUL 与单字节 `0x9B` CSI / `0x9D` OSC 等，串式序列按上表整串处理） |
| **超长字符串溢出** | 50,000 字符的畸形 Git 分支名 | 按视口安全边界强制截断（默认上限 120 字符，调用点按场景收紧至 10~1024） |

---

## 7. 故障降级与容灾矩阵 (Failure Degradation Matrix)

| 故障场景 | 诱发原因 | 系统降级表现 | Exit Code |
| :--- | :--- | :--- | :---: |
| **空 Stdin / 异常数据** | 宿主提前触发（payload 未就绪）/ 超过 1MB / 非法 JSON | 不输出任何行（0 字节）并安全退出；向错误日志写入一行带原因诊断，不伪造遥测 | `0` |
| **Stdin 管道悬挂** | 宿主未按时发送 EOF 结束管道 | $800\text{ms}$ 定时器触发，强行切断 Stdin 并按已收数据渲染 | `0` |
| **EPIPE 错误** | 宿主提前关闭 Stdout 接收管道 | `process.stdout.on('error')` 静默捕获，安全退出 | `0` |
| **Transcript 缺失** | 首轮会话 / 远程无盘环境 | 隐藏工具活动，Token 回退使用 payload；Credits 隐藏（仅取 transcript 增量，无 payload 兜底） | `0` |
| **状态文件截断损坏** | 异常断电 / 进程被强杀 | 自动丢弃损坏 JSON，重置偏移量为 0 全量重建 | `0` |
| **只读文件系统** | 权限受限的容器环境 | 状态写入静默失败；未完成的 Credits 隐藏，后续调用可能从头重建 | `0` |
| **Git 超时 / 探测失败** | 庞大 Mono-repo / 非可用仓库目录 | 若能直接读出分支则保留分支并返回 `dirty: null`；仅无 HEAD 可回退时记录 60s 负缓存防重复派生 | `0` |

---

## 8. 跨平台与零依赖设计保障

1. **Windows 启动方式选择**
   - `--setup` 在兼容的本地路径上通过宿主同款 Shell 验证 Node 直启。探测失败则注册 `.cmd`，保留原来的编码处理。两种方式都生成 `.cmd`，只有安装和升级执行检测。详见 [模块参考 §17](module-reference.md#17-runtimestatusline-installerjs--状态栏注册与-windows-shim-烘焙器)。
   - `statusline-installer.js` 在 `--setup` 时将当前环境的 `process.execPath` 绝对路径固化写入 `.cmd`。
   - 自动将路径中的 `%` 批量转义为 `%%`，免疫 `cmd.exe` 变量误展开。
   - 当路径包含非 ASCII 字符时，通过 `resolveShortPath()` 解析 Windows 8.3 短路径并强制注入 `@chcp 65001 >nul`，彻底规避批处理对非 ASCII 路径解析崩溃。
   - shim 为 UTF-8，必要时先 `chcp 65001`；实测 cmd.exe 不支持 UTF-16LE 批处理文件。
   - Windows 宿主通过 `child_process.spawn(..., { shell: true })` 经 `cmd.exe /d /s /c` 解析启动命令，多重字面引号会受 `cmd.exe` 引号剥离规则影响；因此安全 ASCII shim 路径省略引号，需要引号（含空格或非 ASCII）的路径保留引号，仍受此兼容限制。
2. **终端编码自动探测与缓存**：Windows 下免壳直连 `chcp.com` 探测代码页，成功与失败采用不同缓存时长，避免偶发尖刺把 ASCII 降级锁死一小时；`CODEBUDDY_HUD_FORCE_ASCII`/`UNICODE` 优先。不支持 UTF-8 的终端自动回退纯 ASCII 字符集（`#`, `-`, `|`, `[A]`, `[Q]`, `[D]`, `[t]`, `[T]`）。TTL 与超时见 [module-reference.md §13](module-reference.md#13-runtimeencodingjs--终端字符集探测与编码缓存)。
3. **事件循环自然排空退出 (Natural Drain)**：渲染完成后主动释放 Stdin 句柄与定时器，依靠事件循环自然排空退出，杜绝 `process.exit()` 截断异步 stdout 缓冲区而输出半截 ANSI；stdout `EPIPE` 同理静默捕获（见 §7）。
4. **配置写入与卸载清理**：settings 写入保留字符串内容、权限与符号链接，拒绝多硬链接目标（[§16](module-reference.md#16-runtimesettings-filejs--jsonc-安全解析与配置原子写入)）；`--footer` 与 `--setup --footer` 经 `footer-mode.js` 局部维护宿主第 4 行底栏 `tui.statusLine`（v2.182.0+ 支持，[§28](module-reference.md#28-runtimefooter-modejs--官方第-4-行底栏模式控制器)）；卸载只还原非本 HUD 的 `statusLine` 与 HUD 托管的 `tui.statusLine`，并对称清理技能挂载、shim、缓存与系统 PATH 注册，测试沙箱（`CODEBUDDY_HOME` 已设）下跳过 PATH 清理（[§20](module-reference.md#20-runtimeuninstalljs--卸载还原与深度清理)）；`setup` 的技能挂载见 [§17](module-reference.md#17-runtimestatusline-installerjs--状态栏注册与-shim-烘焙器)。
5. **验证隔离**：安装卸载测试必须同时隔离 runtime、settings 和用户目录；仅设置 `CODEBUDDY_HOME` 不能保护真实 shim（见 [§25](module-reference.md#25-scriptsverify-installjs--隔离宿主生命周期验证)）。
