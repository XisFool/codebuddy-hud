# CodeBuddy HUD System Architecture

> **Target Version:** `v0.4.0+`  
> **Host verification baseline:** [CodeBuddy Code CLI v2.188.0](https://www.npmjs.com/package/@tencent-ai/codebuddy-code/v/2.188.0) on Windows, 2026-12-01. The refresh behavior in §4 was rechecked on v2.191.3 on 2026-12-16 and statically rechecked against the [v2.191.9](https://www.npmjs.com/package/@tencent-ai/codebuddy-code/v/2.191.9) release bundle on 2026-12-25 (no signed-in session replay).
> **Engine Baseline:** Pure Node.js Standard Library (`>= 18.0.0`, Zero npm dependencies)

---

## 1. Overview & Core Philosophy

`codebuddy-hud` is a high-performance terminal statusline HUD plugin designed for the **CodeBuddy Code** AI pair-programming assistant. It renders telemetry at startup and after a debounced update from one of six host event streams.

### Core Architectural Invariants:
1. **Zero External Dependencies**: Implemented strictly using Node.js built-in standard libraries (`fs`, `path`, `os`, `crypto`, `child_process`, `readline`, `https`, `http`). No `node_modules` installation is required.
2. **Statusline Host Contract**:
   - **Execution Budget**: $\le 1500\text{ms}$ total, with an internal stdin read timeout of $800\text{ms}$. Timers cannot preempt synchronous filesystem calls or JSON parsing.
   - **Constant Zero Exit Code**: The process must **always** terminate with `process.exitCode = 0`. Uncaught runtime exceptions are redirected to `~/.codebuddy/codebuddy-hud-error.log` (mode `0o600`, capped at 1MB with auto-rotation) to prevent host terminal disruption.
   - **Output Height Boundary**: Strictly $\le 3$ ANSI-formatted terminal lines, aligned with the host's 3-line truncation limit. Unused or empty lines are dynamically pruned.
3. **Telemetry sources**: The HUD derives recent cache hits and session Credits from transcript records. Missing prompt counts render as `cache --`. A positive prompt count with missing hit details can render as `0%`. The HUD hides Credits while scanning. Section 5.4 describes which charges the completed scan counts.

---

## 2. Two-Layer Physical Design

`codebuddy-hud` separates plugin metadata from the runtime execution engine:

```
┌──────────────────────────────────────────────────────────────────────────┐
│  PLUGIN LAYER  CodeBuddy / Agent Discovery Entrypoint (root & skills/)    │
│   .codebuddy-plugin/plugin.json · skills/hud-config/SKILL.md             │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     │  bootstrap.js atomic install & overwrite
┌────────────────────────────────────▼─────────────────────────────────────┐
│  RUNTIME LAYER  ~/.codebuddy/codebuddy-hud-runtime/ or local source      │
│   runtime/bin/codebuddy-hud.js    ← registered to settings.json statusLine│
│   runtime/bin/codebuddy-hud.cmd   ← Windows absolute-path node shim       │
│   codebuddy-hud.config.json (built-in config template; presets in config.js)│
│   parser.js · config.js · paths.js · encoding.js · git.js · sanitize.js  │
│   lang.js · model-info.js · settings-file.js · statusline-installer.js   │
│   theme-selector.js · footer-mode.js · doctor.js · session-stats.js      │
│   transcript.js (sliding-window telemetry & SHA-256 checkpoint) · uninstall.js│
│   update-checker.js (24h background version cache & --update self-upgrade) │
│   renderer.js (3-line layout engine) ──> renderer/ (format, diff, agents) │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Plugin Layer**: Defines `.codebuddy-plugin/` metadata and `skills/hud-config/` capabilities for automated AI Agent configuration.
- **Runtime Layer**: Implements full telemetry parsing, rendering, state management, and platform shims.

---

## 3. Module Dependency Topology

> **Note**: This diagram illustrates the primary end-to-end execution flows. Module signatures, constants, and persisted-state contracts are detailed in [docs/module-reference.md](module-reference.md).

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

## 4. Execution Lifecycle & Timing

The status line manager schedules a refresh at startup and on **session / result / permission / settings / cost / runtimeModelChanged** events. Model changes trigger a refresh for the current session only. Each trigger restarts a 300 ms timer. Idle sessions have no periodic refresh, and a failed command clears the HUD until another update succeeds.

The host appends a whole stdout chunk whenever the text collected so far is shorter than 10240 UTF-16 code units. A single write of 16000 ASCII characters was retained in full. On success the host trims each line and keeps the first three non-empty lines.

Controlled tests reran the status line service and manager methods on Windows. Both issues had also been reproduced on v2.188.0; static inspection of the v2.191.9 bundle confirmed that scheduling, timeout, lack of cancellation/sequence checks, the 10240/3-line caps, clearing on failure, and Windows `shell: true` spawning are unchanged. [CodeBuddy Code CLI v2.191.3 release](https://www.npmjs.com/package/@tencent-ai/codebuddy-code/v/2.191.3)

| Symptom | Controlled test and result |
| --- | --- |
| A command exits early but the host reports a timeout | Start a command that prints and exits immediately, then block the host event loop for over 5 seconds. A separate process confirmed the command had exited within 466 ms. On resuming, the host returned empty text with `Command execution timeout and failed to terminate the process`. The test harness then observed exit code `0` in the `close` callback (in the v2.191.9 bundle, `close` returns silently once the timeout latches settlement). Successful and nonzero exits in the controls returned valid text and an error with the actual exit code, respectively. |
| An older frame replaces a newer frame | Let the first command wait about 1.2 seconds before it prints, then schedule a second refresh using a fast command. The manager published frame 2 followed by frame 1, which remained visible. Debouncing only affects refreshes that have yet to start. The manager applies each result without checking whether a newer refresh has superseded it. |

A separate test ran `/clear` in an isolated interactive terminal. The first status line invocation read its `session_id` and waited about 2.85 seconds before printing. We ran `/clear` after the first read, and the next invocation printed immediately. The two stdin payloads had different `session_id` values. The terminal showed frame 2 for the new session followed by frame 1 for the old session.

The blocking test establishes when a false timeout can occur. For an individual session, compare the error details in `Status line command failed` with when the process actually finished. A timeout entry alone cannot distinguish a slow command from delayed `close` handling in the host.

In another isolated 2.191.3 session, the previous frame stayed visible after `/compact` succeeded. Changing permission mode triggered a refresh, and the host omitted `context_window.current_usage`. Given that frame and the transcript, the HUD displayed `--` with a message that it was waiting for post-compaction usage.

```mermaid
sequenceDiagram
    autonumber
    actor Host as CodeBuddy Host (Event Trigger)
    participant Entry as codebuddy-hud.js
    participant Stdin as Stdin Pipe
    participant Engine as Parsing & State Engines
    participant Renderer as renderer.js

    Host->>Entry: Spawns node codebuddy-hud.js with piped stdin JSON
    activate Entry
    
    par Read & Timeout Race
        Entry->>Stdin: 800ms safety timeout timer started (TIMEOUT_MS)
        Entry->>Stdin: Buffers incoming stdin chunks (1MB limit)
    end

    alt Stdin EOF
        Entry->>Engine: parseCodeBuddyInput(rawStdin)
    else 800ms timeout / >1MB / read error
        Entry->>Stdin: process.stdin.destroy() (releases libuv handle)
        Entry->>Engine: parseCodeBuddyInput(collected data or empty string)
    end
    Entry->>Engine: loadConfig(cwd) & getAvailableUpdate() (local cache only)
    Entry->>Renderer: renderHUD(cbData, config, { updateInfo })
    Renderer->>Engine: getGitStatus() & getLogicalSessionCostData()
    Renderer->>Engine: getSessionUsageMetrics() & getTurnMetricsAndActivity()
    Renderer-->>Entry: Assembles ≤3 lines of ANSI text
    Entry->>Host: stdout.write(renderedOutput) (EPIPE safely suppressed)
    opt normal statusLine && !NO_UPDATE_CHECK && check due (≥24h)
        Entry->>Engine: stampUpdateCheck() pre-writes lastCheck
        Entry-)Engine: detached + unref + windowsHide spawn update-checker.js
    end

    Entry->>Host: process.exitCode = 0 (libuv event loop natural drain)
    deactivate Entry
```

---

## 5. Core Subsystems & Algorithms

> This section explains only why each subsystem is designed the way it is; signatures, constants, predicates and state-file schemas live solely in the matching [module-reference.md](module-reference.md) sections.

### 5.1 Sliding-Window Telemetry Scanner (`transcript.js`)
The HUD scans the transcript tail for recent API usage and tool activity. The cache badge aggregates `sum(hitTokens) / sum(promptTokens)` within the scan window. Session Credits use a separate forward scan (§5.4). In the v2.188.0 source, the host skips compact-agent usage when selecting the latest snapshot. After `/compact` it can therefore return the previous API call’s usage. The HUD checks transcript history and hides input when it identifies a stale snapshot. This finding and the `/clear` behavior below were checked in the release code. The audit did not replay either command in a signed-in session. Field selection and scan limits are documented in [module-reference.md §10](module-reference.md#10-runtimetranscriptjs--逆向滑窗遥测与-checkpoint-状态机).

### 5.2 Git Branch & Status Non-Blocking Probing (`git.js`)
Set `display.showGitBranch` to `false` to skip Git detection. With only `display.showGitDirty` disabled, the HUD reads HEAD directly and skips the Git cache and subprocesses. By default the HUD runs `git status` without a shell on cache misses and caches both successful and failed lookups. See [module-reference.md §12](module-reference.md#12-runtimegitjs--git-分支与状态探测器) for timeouts and cache rules.

### 5.3 Session Baseline Tracking & `/clear` Detection (`session-stats.js`)
CLI `/clear` creates a session, makes it current and selects its transcript by session ID (static review of v2.191.9 also shows an ACP in-place `/clear` path that appends `isSessionSeparator: true` on the same session ID; v2.191.4 `#215830` only fixes separator-bounded context usage accounting, not the statusLine race), but cumulative lines, duration and tokens in the payload can drop non-monotonically or retain stale history. The HUD therefore persists a session baseline and rebuilds it when a reset signal appears (context cliff / return to initial / cumulative counters regressing / transcript or session switch / explicit clear signal), so Δ and ⏱ reflect only the current session. An identity miss is simply a new session: the current payload cumulative becomes the new baseline with no cross-identity shared state (the legacy handoff mechanism is retired). Predicates, thresholds and the state schema are in [module-reference.md §11](module-reference.md#11-runtimesession-statsjs--会话基线与-clear-重置状态机) and [§15](module-reference.md#15-runtimepathsjs--跨平台路径解析与目录管理).

### 5.4 Incremental SHA-256 Checkpointing for Credits (`transcript.js`)
Re-scanning a long JSONL on every event would re-parse existing spend records, so state is isolated by SHA-256 of the transcript absolute path and only appended records are parsed from `offset`; size, mtime/ctime and content hash detect truncation, rotation and in-place rewrites, which trigger a full rebuild. The scan has a 100ms budget: an incomplete scan saves progress and returns `complete: false`, and the renderer **hides** Credits rather than falling back to payload values; Credits come only from transcript increments (truthful telemetry, §1); a partially written trailing line waits for the next run. A completed scan sums `providerData.rawUsage.credit` per record. It can miss separate `credit-usage` entries and count repeated message charges twice (since v2.189.0, host aggregators also support `stage:team:` global deduplication, `billingUsage`, and `providerData.credit`). Budget, invalidation predicates and the version 5 schema are in [module-reference.md §10](module-reference.md#10-runtimetranscriptjs--逆向滑窗遥测与-checkpoint-状态机) and [§15](module-reference.md#15-runtimepathsjs--跨平台路径解析与目录管理).

### 5.5 Multi-Layer Configuration & Theme Engine (`config.js`)
Configuration is merged with `deepMerge` over four layers (built-in defaults → bundled → global user → project local) and then `resolveTheme` post-processes it (post-processing, not a merge layer; `--theme <name>` is a persistent write to user config, not a runtime overlay). Project configs are untrusted, so merging skips `__proto__` and caps recursion depth, theme overrides must be strict SGR sequences or short constrained strings, and unknown color names degrade to unstyled text, blocking terminal injection. The transcript effort signal is persisted per transcript hash so long tasks can adjudicate from a tail scan and have a cold-start fallback. The five presets, validation rules and the effort resolution chain are in [module-reference.md §3](module-reference.md#3-runtimeconfigjs--多层配置合并与主题引擎) and [§8](module-reference.md#8-runtimemodel-infojs--推理强度归一化与-credits-解析).

### 5.6 3-Line Adaptive Layout (`renderer.js`)
The host (verified as a hard constant) retains only the first three non-empty stdout lines, and the HUD's three-line contract is strictly aligned with it: Line 1 identity & status, Line 2 tokens & context, Line 3 diff / cost / duration with tool activity **merged in**, so every key segment survives truncation; rows with no data are hidden whole and missing fields render as `--`. Line 2 uses three states (`fresh` / `stale` / `unknown`) to express how trustworthy the context data is, so stale numbers are not shown after `/compact`. Per-line fields, layout and tri-state rendering are in [module-reference.md §4](module-reference.md#4-runtimerendererjs--3-行看板装配与布局编排).

---

## 6. Security Threat Model & Terminal Defense

`codebuddy-hud` implements defensive sanitization on **every** dynamic string before output:

| Threat Vector | Attack Payload Example | Defense Mechanism (`runtime/sanitize.js`) |
| :--- | :--- | :--- |
| **ANSI CSI Escape Injection** | `\x1b[2J\x1b[H` (Clear screen exploit) | Strips all CSI sequences matching `/\x1b\[[0-?]*[ -/]*[@-~]/g`. |
| **OSC Escape Payloads** | `\x1b]52;c;...\x07` (Clipboard hijack) | Strips OSC sequences (including the C1 `0x9D` form) through BEL / ST (`\x1b\\`, `0x9C`) / end of input. |
| **DCS/APC/PM/SOS String Injection** | `\x1bP+q544e\x1b\\`, `\x1b_G...\x1b\\` | Swallows the whole string sequence through ST or end of input (including C1 `0x90/0x98/0x9E/0x9F` forms); the payload cannot surface as text. |
| **Bidi Text Disguise** | `\u202E` (Right-to-Left Override) | Removes bidirectional/format Trojan characters (`U+200B`-`U+200F`, `U+202A`-`U+202E`, `U+2028`/`U+2029`, `U+2060`, `U+2066`-`U+206F`, `U+061C`). |
| **Terminal Control Chars** | `\x00-\x1F`, `\x7F-\x9F` | Strips all C0/C1 control codes (including NUL and the single-byte `0x9B` CSI / `0x9D` OSC forms; string sequences are swallowed whole as above). |
| **Oversized String Floods** | 50,000 char git branch name | Hard truncation to safe viewport boundaries (default cap 120 chars; call sites tighten to 10-1024). |

---

## 7. System Failure Modes & Degradation Matrix

| Failure Event | Root Cause | System Degradation Behavior | Exit Code |
| :--- | :--- | :--- | :---: |
| **Empty Stdin / Malformed** | Early hook trigger (payload not ready) / payload >1MB / invalid JSON | Exits safely with no output (0 bytes); writes diagnostic reason to error log; no invented telemetry. | `0` |
| **Stdin Hang** | Host pipe remains open without sending EOF | $800\text{ms}$ timeout timer fires, forcibly closes stdin and renders collected input. | `0` |
| **EPIPE Error** | Host kills statusline process while stdout writing | `process.stdout.on('error', () => {})` swallows error cleanly. | `0` |
| **Missing Transcript** | First turn / remote headless session | Omits tool activity, falls back to payload-supplied token counts, and hides Credits (transcript-only; no payload fallback). | `0` |
| **Corrupt JSONL / State** | Process killed mid-write | Checkpoint discarded; resets byte offset to 0 and rebuilds from start. | `0` |
| **Readonly Filesystem** | Permission restricted container | State writes fail silently; incomplete Credits scans remain hidden and may restart on later invocations. | `0` |
| **Git Timeout / Non-repo** | Huge mono-repo / unusable repository | Falls back to a directly readable branch (`dirty: null`); only records a 60s negative cache when no HEAD is available, preventing repeated spawns. | `0` |

---

## 8. Cross-Platform & Zero-Dependency Guarantees

1. **Windows launcher selection**
   - On compatible local paths, `--setup` tests direct Node launch through the same shell mechanism as the host. Failed probes select the `.cmd` shim and its code page handling. Setup always creates the shim. Only installation and upgrades run the probe. See [module reference §17](module-reference.md#17-runtimestatusline-installerjs--状态栏注册与-windows-shim-烘焙器).
   - `statusline-installer.js` bakes the exact `process.execPath` into `codebuddy-hud.cmd` during `--setup`.
   - Batch percent characters (`%`) in paths are automatically escaped as `%%` to avoid `cmd.exe` variable substitution corruption.
   - When paths contain non-ASCII characters, `resolveShortPath()` resolves Windows 8.3 short paths and prepends `@chcp 65001 >nul` to prevent `cmd.exe` parse crashes.
   - The shim is UTF-8, with `chcp 65001` when needed; UTF-16LE batch files are not supported by the tested cmd.exe invocation.
   - On Windows, the host launches commands via `child_process.spawn(..., { shell: true })` through `cmd.exe /d /s /c`, whose outer-quote stripping breaks commands with multiple literal quotes. Safe ASCII shim paths are left unquoted; paths requiring quotes (spaces or non-ASCII) retain them and remain subject to this `cmd.exe` quoting constraint.
2. **Terminal UTF-8 Auto-Detection**: On Windows the code page is probed by spawning `chcp.com` directly without a shell; success and failure use different cache lifetimes so a transient spike cannot pin ASCII degradation for an hour. `CODEBUDDY_HUD_FORCE_ASCII`/`UNICODE` takes precedence. Terminals without UTF-8 fall back to ASCII glyphs (`#`, `-`, `|`, `[A]`, `[Q]`, `[D]`, `[t]`, `[T]`). TTLs and timeouts are in [module-reference.md §13](module-reference.md#13-runtimeencodingjs--终端字符集探测与编码缓存).
3. **Natural Event Loop Drain**: The rendering path never calls `process.exit()`; it releases stdin and timer handles and lets libuv drain, so stdout buffers are not truncated into half an ANSI sequence. Stdout `EPIPE` is likewise swallowed silently (see §7).
4. **Settings Writes & Uninstall Cleanup**: Settings writes preserve string content, permissions and symlinks and reject multi-hardlink targets ([§16](module-reference.md#16-runtimesettings-filejs--jsonc-安全解析与配置原子写入)); `--footer` and `--setup --footer` manage the host's 4th-line `tui.statusLine` surgically via `footer-mode.js` (supported since v2.182.0, [§28](module-reference.md#28-runtimefooter-modejs--官方第-4-行底栏模式控制器)); uninstall restores only a non-HUD `statusLine` and HUD-managed `tui.statusLine`, and symmetrically cleans the skill deployment, shim, caches and system PATH registration, skipping PATH cleanup in sandbox testing (`CODEBUDDY_HOME` set) ([§20](module-reference.md#20-runtimeuninstalljs--卸载还原与深度清理)); `setup` skill deployment is in [§17](module-reference.md#17-runtimestatusline-installerjs--状态栏注册与-shim-烘焙器).
5. **Verification Isolation**: Setup/uninstall tests must isolate runtime, settings and user state together; `CODEBUDDY_HOME` alone cannot protect the checkout's generated shim (see [§25](module-reference.md#25-scriptsverify-installjs--隔离宿主生命周期验证)).
