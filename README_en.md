# CodeBuddy HUD

[![CI](https://github.com/XisFool/codebuddy-hud/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/XisFool/codebuddy-hud/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/XisFool/codebuddy-hud)](https://github.com/XisFool/codebuddy-hud/releases/latest)
[![Node.js >=18](https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![npm dependencies](https://img.shields.io/badge/npm%20dependencies-0-2ea44f)](#install)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> A compact statusLine HUD and plugin for **CodeBuddy Code**, delivering an event-driven terminal dashboard experience inspired by Claude Code's `cc-hud`.
>
> The HUD refreshes at startup and on host events. Up to three lines show model and reasoning effort, Git branch, context tokens, recent prompt cache hit rate, diff stats, session credit totals, and tool activity.
>
> Built entirely on Node.js built-in modules (zero npm dependencies). Pushes to master/main, pull requests, and the daily schedule are verified by a **macOS / Linux / Windows × Node 18/20/22** matrix running unit tests and install verification.

[简体中文](./README.md)

---

## Preview

![CodeBuddy HUD preview](./assets/codebuddy-hud-preview.svg)

**UTF-8 terminal**:

```text
Deepseek-V4.1-Flash ● max  │  main*  │  my-project  │  default
Context Token 249k/1M [███░░░░░░░] 25%  │  out 1.1k  │  cache 96.8%
Δ +1.7k -161  │  82.04 credits  │  ⏱ 2h47m  │  ◐ Edit: parser.js  ✓ Read ×3  ✓ Grep ×2
```

**GBK terminal** (Windows default code page 936 and other environments with poor Unicode support) automatically degrades to plain ASCII glyphs — same data, same layout:

```text
Deepseek-V4.1-Flash max  |  main*  |  my-project  |  default
Context Token 249k/1M [###-------] 25%  |  out 1.1k  |  cache 96.8%
[D] +1.7k -161  |  82.04 credits  |  [t] 2h47m  |  [A] Edit: parser.js  [T] Read ×3  [T] Grep ×2
```

> Force either form with `CODEBUDDY_HUD_FORCE_ASCII=1` / `CODEBUDDY_HUD_FORCE_UNICODE=1`; see "Diagnose" for garbled-output troubleshooting.

### Layout breakdown

- **Line 1 (identity)**: model name, reasoning effort (e.g. `● max`), Git branch (`*` means uncommitted changes), workspace directory name, current permission mode.
- **Line 2 (resources)** shows context input, window usage, output tokens and recent prompt cache hit rate. The HUD uses `used_percentage` to decide whether to add cached tokens back. If the sum exceeds the known window size, it keeps the raw input count, which can differ from the percentage. The host may leave the last frame visible when `/compact` completes. On a later refresh, if the HUD uses the transcript to identify missing or stale post-compaction usage, it shows `--` for input and waits for fresh data.
- **Line 3 (session activity)** shows `Δ +N -M` (`[D]` in ASCII), credits, duration, the active tool and completed call counts for up to three tools this turn. Diff stats and duration use a session baseline. Credits and tool activity come from the transcript.

CodeBuddy Code 2.191.3 keeps the first three non-empty HUD lines. The HUD omits lines without data and uses `--` for some missing values, such as `cache --`.

---

## Install

Requires Node.js >= 18 (validated by the install script first). Run one command in a normal terminal — no repo clone, no environment setup.

**Windows (PowerShell)**

```powershell
irm https://raw.githubusercontent.com/XisFool/codebuddy-hud/master/scripts/install.ps1 | iex
```

**Windows (CMD)**

```cmd
powershell -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/XisFool/codebuddy-hud/master/scripts/install.ps1 | iex"
```

**macOS / Linux (Bash)**

```bash
curl -fsSL https://raw.githubusercontent.com/XisFool/codebuddy-hud/master/scripts/install.sh | bash
```

> **Why run the installer?** This project's plugin manifest (`.codebuddy-plugin/plugin.json`) contains only metadata. The host manifest schema has no top-level `statusLine` field. The installer downloads the runtime and writes `statusLine.command` to `settings.json`.

The installer:

1. Resolves the latest release `tag_name` and pins the runtime to that release (downloads retry up to 3 times with 1s, 2s backoff; `bootstrap.js` itself is still fetched from master).
2. Deploys the runtime to `~/.codebuddy/codebuddy-hud-runtime/` (core code in the `runtime/` subdirectory).
3. Backs up and writes `statusLine.command` in `~/.codebuddy/settings.json`. On Windows, setup tests direct launch with the absolute Node path and falls back to the `.cmd` shim if the check fails. Both work independently of PATH.
4. Registers PATH: on Windows, appends to the user-level registry PATH; on macOS/Linux, symlinks into `~/.local/bin` if it is in PATH. Skip with `CODEBUDDY_HUD_NO_PATH=1`.
5. Mounts the `hud-config` skill at `~/.codebuddy/skills/hud-config/` (Junction on Windows, symlink on POSIX, falling back to a copy), so you can switch themes and customize the display in natural language inside a session.

**Idempotent** — re-run the same command anytime to repair drift, upgrade, or clean stale files left by older versions.

**To upgrade**, run `codebuddy-hud --update` or rerun the installer. After writing normal statusLine output, the HUD can check for releases online in the background at 24-hour intervals. This check never installs an update.

**Restart CodeBuddy Code after installation.** The statusLine manager schedules a refresh on startup, even before you send a message.

**Restricted network, offline, or self-hosted release source**: see [docs/install-advanced.md](docs/install-advanced.md) for mirror acceleration, git-clone local install, and fork installs.

---

## Verify

```bash
# 1. settings.json should contain a statusLine.command pointing at the runtime
grep -A2 '"statusLine"' ~/.codebuddy/settings.json

# 2. Direct invocation should render 3 status lines from demo data and exit
node ~/.codebuddy/codebuddy-hud-runtime/runtime/bin/codebuddy-hud.js --status
```

Windows PowerShell:

```powershell
Get-Content "$env:USERPROFILE\.codebuddy\settings.json"
& "$env:USERPROFILE\.codebuddy\codebuddy-hud-runtime\runtime\bin\codebuddy-hud.cmd" --status
```

> Below, `codebuddy-hud` is shorthand for the entry point: the one-command install registers PATH automatically; if that did not take effect, make sure `~/.local/bin` is in PATH or use the full paths above.

**What to expect**

- `--status` uses sample data. Check the interactive session to confirm the host actually invokes the HUD. There is no idle polling. If the HUD stays blank, see the diagnostics below.
- `cache --` means the recent hit rate is unavailable. Credits stay hidden while scanning or when records are missing. In CodeBuddy Code 2.191.0, `cost` omits `credits` and sets `total_cost_usd` to 0. Transcript totals may miss or double-count charges. Use provider records for billing.

---

## Diagnose

```bash
codebuddy-hud --doctor   # checks Node, settings.json and statusLine target, terminal encoding, Git, transcript access
```

| Symptom | Fix |
| :--- | :--- |
| HUD stays blank | Run `codebuddy-hud --doctor` to check the command path. Search host logs for `Status line command failed` and check the exit code, stdin errors or timeouts. |
| ⏱ Duration or tool activity doesn't tick in real time | Normal behavior — see "Host Refresh Mechanism & Constraints" |
| Garbled or box characters | Run `chcp 65001` to switch to UTF-8; if still incompatible set `CODEBUDDY_HUD_FORCE_ASCII=1`, or `CODEBUDDY_HUD_FORCE_UNICODE=1` to force Unicode |
| `cache --` / no spend data | Normal degradation when telemetry fields are unavailable — see "Verify" |
| Δ and duration after `/clear` | The host switches sessions and transcripts. The HUD establishes a new baseline on the first refresh of that session and hides zero values. |
| Inspecting low-level errors | Check `~/.codebuddy/codebuddy-hud-error.log` (auto-rotates past 1MB) |

---

## Uninstall

```bash
codebuddy-hud --uninstall
```

The uninstaller:

- Restores the `statusLine` from the backup taken at install time, only while the current `statusLine` still points at this HUD; if the command in the backup itself points to codebuddy-hud, the `statusLine` entry is removed instead. Replacements or removals you made after installation are preserved. HUD-managed `tui.statusLine` (`clean` / `off`) is also restored or cleaned from backup while preserving sibling `tui` keys and custom arrays.
- Removes the Windows `.cmd` shim and HUD-owned cache and state files. Skills are removed only when the link points to this HUD's source directory or the copied directory has its ownership marker; unknown directories with the same name are preserved.
- Cleans up PATH registration: removes the runtime bin directory from the Windows user registry PATH, and unlinks `~/.local/bin/codebuddy-hud` on macOS/Linux (skipped automatically when `CODEBUDDY_HOME` is set).

Your theme config (`codebuddy-hud.config.json`) and the installed runtime directory (`~/.codebuddy/codebuddy-hud-runtime/`) are preserved — delete them manually if desired. Nothing else in `settings.json` is touched outside `statusLine` and HUD-managed `tui.statusLine`.

Setup and uninstall preserve untouched comments, BOM and formatting in `settings.json`. If the restored file differs from the original backup, uninstall retains the original beside it as `.bak.codebuddy-hud.retained-<time>-<pid>` and prints its path. Run `codebuddy-hud --doctor` to list retained copies (listed only, never auto-deleted).

---

## Themes

5 built-in themes, each with dark and light palettes:

| Theme | Description |
| :--- | :--- |
| `ocean` (default) | Deep-sea cyan-blue |
| `emerald` | Emerald green |
| `cyberpunk` | Pink-purple; matching model, branch, project and out token colors |
| `amber` | Amber gold |
| `monochrome` | Black-and-white minimal |

```bash
codebuddy-hud --theme           # Interactive: ↑/↓ live preview, 1-5 to jump, Enter to confirm, Esc to cancel
codebuddy-hud --theme cyberpunk # Set directly
codebuddy-hud --theme list      # List all themes
```

You can also describe the change inside a CodeBuddy Code session (the bundled `hud-config` Skill writes the config), e.g. "switch the HUD theme to cyberpunk".

`themeMode` defaults to `auto`, combining terminal background signals (e.g. `COLORFGBG`) to pick dark/light; it can be forced to `dark` or `light`.

---

## Official 4th-Line Footer Mode (`--footer`)

CodeBuddy Code renders its native footer separately below the HUD. The actual line count depends on HUD content and terminal layout. All three modes were tested in interactive sessions on 2.191.0.

| Mode | Effect | `tui.statusLine` in `settings.json` |
| :--- | :--- | :--- |
| `full` (default) | Show the host's default footer | Removes `tui.statusLine` and removes `tui` if it becomes `{}` |
| `clean` (recommended) | Hide the native model and effort, keep shortcuts, permission hints and other selected segments | `["agents", "shortcuts", "permission", "thinking", "shells", "context-remaining", "tokens"]` |
| `off` | Hide all configurable native footer segments and keep the HUD | `[]` |

```bash
codebuddy-hud --footer          # Interactive: ↑/↓ live preview of 4th-line state, 1-3 to jump, Enter to confirm, Esc to cancel
codebuddy-hud --footer clean    # Switch directly to recommended clean mode
codebuddy-hud --footer list     # List all modes and the active state
```

You can also pass `--setup --footer clean` during installation (on a TTY, `--setup` prompts for footer mode after theme selection; non-TTY keeps the `full` default).

---

## Configuration

Optional. Create `codebuddy-hud.config.json` at the project root to affect only that project, or in `~/.codebuddy/` to apply to all projects. Priority: project > user > built-in defaults. The block below lists every field with its default:

HUD configs use strict JSON (no comments or trailing commas). A file larger than 256 KiB is ignored for that layer. Changing themes reports an invalid config and leaves the original file intact.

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

- `language`: UI language, `zh` or `en` (default `en`; any other value auto-detects from the system locale).
- `defaultEffortLevel` defaults to `null`. When effort is unknown, the HUD shows `--` without guessing from the model name. You can explicitly set `low`, `medium`, `high`, `xhigh`, `max`, or `ultracode` as a display fallback. This does not change model requests. An existing explicit `"medium"` still applies until you remove the key or set it to `null`.
- `thresholds`: warning/critical thresholds for the context bar; `cacheHitThresholds`: color-grading thresholds for cache hit rate.
- `display.*`: per-segment switches and display parameters. The host hard-truncates output at 3 lines, so a `maxLines` above 3 shows nothing extra — keep the default; `toolActivityTailBytes` is the reverse-scan byte budget for tool activity (values below `64` reset to `16384`, capped at `262144`); `unicode` accepts `auto` / `true` / `false`.

**Show only the Git branch** by setting `"showGitDirty": false` under `display`. The HUD reads HEAD directly and skips `git status` and the Git cache. This hides the `*` marker for uncommitted changes and keeps the line 3 edit counts. The default is `true`. Setting `showGitBranch` to `false` skips all Git checks.

### Environment variables

| Variable | Purpose |
| :--- | :--- |
| `CODEBUDDY_HOME` | Override the `~/.codebuddy` directory used by the HUD for installation, state, skills and cache |
| `CODEBUDDY_SETTINGS_PATH` | Select the `settings.json` file the HUD reads and writes. Check that the host uses the same file. |
| `CODEBUDDY_HUD_DIR` | Sets a dedicated HUD directory. Use a new or empty directory or an existing HUD installation. Upgrades replace the entire directory, so the installer rejects the CodeBuddy home and settings directories. |
| `CODEBUDDY_HUD_VERSION` | Sets the release tag for bootstrap installation; `--update` resolves the latest release |
| `CODEBUDDY_HUD_MIRROR` | Prefixes install, update, and tag-lookup URLs with a mirror |
| `CODEBUDDY_HUD_BOOTSTRAP_URL` | Overrides the bootstrap.js download source (install and `--update`) |
| `CODEBUDDY_HUD_LATEST_RELEASE_URL` | Overrides the Latest Release lookup URL (legacy alias `CODEBUDDY_HUD_REMOTE_PKG_URL`) |
| `CODEBUDDY_HUD_RAW_BASE` | Directly sets the runtime download source and skips tag lookup |
| `CODEBUDDY_HUD_NO_PATH` | Set to `1` to skip automatic PATH registration during install |
| `CODEBUDDY_HUD_NO_UPDATE_CHECK` | Set to `1` to disable background version checks |
| `CODEBUDDY_HUD_FORCE_ASCII` / `CODEBUDDY_HUD_FORCE_UNICODE` | Forces ASCII / Unicode glyphs |
| `CODEBUDDY_HUD_NO_GIT_CACHE` | Set to `1` to bypass the persistent Git cache |

Usage of the mirror and fork variables is covered in [docs/install-advanced.md](docs/install-advanced.md).

---

## CLI reference

| Command | Description |
| :--- | :--- |
| `--setup [--theme <name>] [--footer <mode>]` | Write `statusLine` into `settings.json`, generate the Windows `.cmd` shim, and deploy the `hud-config` skill (interactive theme and footer pickers open in TTY, or pass `--theme` / `--footer` directly; for source checkouts — PATH registration is handled by the one-command install scripts) |
| `--status` | Render the HUD once from demo data and exit |
| `--theme [name\|list]` | Interactive theme picker; `list` prints themes; a name switches directly |
| `--footer [mode\|list]` | Interactive official 4th-line footer picker; `list` prints modes; `full\|clean\|off` switches directly |
| `--doctor` / `-d` `[--json]` | Print the environment diagnostic report (`--json` for machine consumption) |
| `--update` | Check the latest release and, when outdated, download bootstrap to self-upgrade (user-invoked only) |
| `--uninstall` | Uninstall and restore `statusLine` and HUD-managed `tui.statusLine` from backup while `statusLine` still points at this HUD, removing deployed skills and PATH registration |
| `--version` / `-v` | Print current version and exit |
| `--help` / `-h` | Print CLI command options and exit |

`--version`/`-v` and `--help`/`-h` take precedence over setup, uninstall and other operations without reading stdin. `--theme --help` / `--footer --help` (or `-h`) only list options, including on a TTY; combining with `--setup` shows global help.

---

## Cross-platform notes

- **Windows** setup and upgrades report `direct Node.js` or `.cmd shim`. A Node path with spaces, unsupported path characters or a failed startup check selects the shim. Setup always keeps the shim for manual use. Rerun `--setup` to repeat the check after changing your Node path or terminal encoding.
- **ASCII fallback**: when the terminal does not support Unicode, the HUD switches to plain ASCII symbols with no loss of functionality.
- **macOS / Linux**: invoke the entry directly with `node`; no shim is needed.

---

## Host Refresh Mechanism & Constraints

**Why don't duration and tool activity update every second?** The CodeBuddy Code status line manager refreshes on events and does not poll while idle. The behavior below was verified against the **2.191.3** release on Windows and statically rechecked against **2.191.9** with no change (no signed-in replay).

- **Scheduling.** Startup schedules a refresh. The manager then listens for `session`, `result`, `permission`, `settings`, `cost` and `runtimeModelChanged`. Each trigger resets a **300 ms** timer. Model changes trigger a refresh only for the current session.
- **Output.** The host starts a child process for each invocation and sends JSON on stdin. If the text collected so far is shorter than **10,240 UTF-16 code units**, the host appends the entire next stdout chunk. The total can exceed that threshold. On success, the host trims each line and keeps the first three non-empty lines.
- **Intermittently blank HUD.** The host waits for the child's `close` callback. In a controlled test, the command exited within **5 seconds** while the host event loop was blocked. The timeout callback ran first and the host cleared the HUD. A later successful refresh restores it. For a blank HUD, check the specific error in the `Status line command failed` log entry.
- **Older content replaces newer content.** The 300 ms debounce only combines refreshes that have yet to start. When commands overlap, the host applies results in completion order. In an isolated test, we delayed the original session's command and ran `/clear`. The terminal displayed the new session's frame and then replaced it with the original session's frame.

See the [host execution flow](docs/architecture.md#4-execution-lifecycle--timing) for the test conditions and results.

### Why does reasoning effort differ from the model picker or native footer?

In an isolated Windows test with CodeBuddy Code **2.191.3**, we started with a global setting of `max` and used `/model` to select a custom model supporting `low / medium / high`. The picker showed `Low`. Pressing Enter left the native footer at `max`, and the main request to the local mock endpoint used `reasoning_effort: "high"`. The host can adjust effort to the model's capabilities (static review of **2.191.9** confirmed this logic and that same-model `setOverrideThinking` still emits no refresh event).

| Symptom | What to check |
| --- | --- |
| Enter skips the remembered level | Adjust the level with the arrow keys before confirming. The picker can remember an adjustment even after Esc. |
| Changing only the Session level on the same model leaves the HUD unchanged | The host may skip the immediate refresh. In the 2.191.3 test, the next main request used the new level. The `/model` confirmation and later statusLine input omitted it. |
| The model rejects `/effort max` | Check the command result. If the last accepted level was `low`, the HUD keeps `low` once a refresh reads the rejection. |
| The HUD shows an old level or another session's choice | A previous `/effort` in this session can take priority over a later `/model` selection. Another session can also overwrite global settings. Check the latest `/effort` result before setting a supported level again. Standard `/effort` levels update global settings. |

---

## Development

```bash
git clone https://github.com/XisFool/codebuddy-hud.git
cd codebuddy-hud

node runtime/bin/codebuddy-hud.js --setup   # Register with the local CodeBuddy
npm link                                    # Optional: global codebuddy-hud command

npm test && npm run verify && npm run verify:install   # Full verification
npm run benchmark                            # Optional, requires Git with init -b
```

CI runs the 3 OS × Node 18/20/22 matrix on pushes to master/main, pull requests, and the daily schedule: `npm test` (unit tests), `npm run verify` (E2E: payload rendering, CLI command shapes, edge cases), and `npm run verify:install` (real install/uninstall in an isolated host; CI invokes `node scripts/verify-install.js` directly).

The benchmark uses a temporary repository, synthetic transcripts and an isolated runtime. It warms up each case three times, then alternates cases for 30 samples each. It reports P50, P95 and maximum process duration in milliseconds, plus failures. The Windows launcher comparison includes the host shell. Other cases run Node directly. All timings exclude the host’s roughly 300 ms debounce.

References:

- [AGENTS.md](AGENTS.md) — development constraints, pitfalls, and the commit verification loop (includes the source layout).
- [docs/architecture.md](docs/architecture.md) — system architecture and data flow (Chinese: [architecture_zh.md](docs/architecture_zh.md)).
- [docs/module-reference.md](docs/module-reference.md) — module interfaces and persisted state.
- [docs/install-advanced.md](docs/install-advanced.md) — mirror, local, and fork installs.
- [CHANGELOG.md](CHANGELOG.md) — release history.

---

## License

Released under the [MIT License](LICENSE).
