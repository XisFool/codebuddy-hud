---
name: hud-config
description: 当用户想要配置、美化或自定义 codebuddy-hud 状态栏的显示设置（主题、图标、显示项开关、字符集、官方第 4 行底栏模式等）时触发。
---

# 交互式配置 codebuddy-hud 状态栏

当用户要求修改、设置、美化或配置 codebuddy-hud 状态栏时，请遵循以下流程：

1. **发起交互选择**：
   通过向用户发起交互提问或提供选项（若当前环境支持特定交互提问工具则调用相应机制，否则在回复中清晰列出选项），引导用户确认需求：
   - **官方第 4 行底栏模式（写入 `~/.codebuddy/settings.json` 的 `tui.statusLine`，支持 CodeBuddy Code v2.182.0+）**：
     - `full`（默认，4 行）：3 行 HUD + 完整官方第 4 行（移除 `tui.statusLine`；若 `tui` 变为空对象 `{}` 则一并移除）
     - `clean`（推荐去重，4 行）：隐藏重复的 `model` 与 `reasoning`，保留 `["agents", "shortcuts", "permission", "thinking", "shells", "context-remaining", "tokens"]`
     - `off`（纯 3 行 HUD）：设置 `"tui": { "statusLine": [] }`，隐藏全部可配置官方底栏片段
   - **保存范围**：局部项目配置 (`./codebuddy-hud.config.json`) 还是 全局默认配置 (`~/.codebuddy/codebuddy-hud.config.json`)（注：上述官方底栏模式 `tui.statusLine` 仅存于 `~/.codebuddy/settings.json`，不可写入 `codebuddy-hud.config.json`）
   - **颜色主题**：深海青蓝 (`ocean`，默认科技风)、翡翠绿 (`emerald`，清新护眼薄荷绿)、赛博朋克 (`cyberpunk`，统一粉紫色)、琥珀金 (`amber`，耀眼高亮金黄)、黑白极简 (`monochrome`，经典终端灰白)
   - **外观模式 (`themeMode`)**：`auto`（跟随终端背景自动感知，默认）、`dark`（强制暗色）、`light`（强制亮色）
   - **界面语言 (`language`)**：`zh`（中文）或 `en`（英文，默认）
   - **告警阈值**（置于根对象下，可选）：
     - `thresholds`: 上下文 Token 进度条告警阈值，默认 `{"warning": 0.7, "critical": 0.9}`（70% 黄色告警，90% 红色告警）
     - `cacheHitThresholds`: 缓存命中率分级阈值，默认 `{"excellent": 80, "partial": 50}`（80% 绿色优良，50% 黄色一般）
     - `defaultEffortLevel` 默认为 `null`，未知档位显示 `--`。用户可显式指定显示兜底值 `"low"`、`"medium"`、`"high"`、`"xhigh"`、`"max"` 或 `"ultracode"`。
   - **显示项控制**（所有显示开关必须置于 `display` 对象内）：
     - `showTokenBar`（上下文 Token 与用量进度条，默认 true）
     - `showCacheHitRate`（缓存命中率，默认 true）
     - `showDiffStats`（Git 代码变更增删行，默认 true）
     - `showCost`（Credits 实际消费，默认 true）
     - `showDuration`（会话耗时，默认 true）
     - `showToolActivity`（最近工具调用活动，默认 true）
     - `showGitBranch`（显示 Git 分支，默认 true，关闭时跳过全部 Git 检测）
     - `showGitDirty`（检查未提交改动并显示 `*`，默认 true。设为 false 时只读 HEAD，不运行 `git status`，保留分支名和增删行数）
     - `showCurrentDir`（当前工作区目录名，默认 true）
     - `showVersion`（Line 1 客户端版本号，默认 false）
     - `showPermissionMode`（权限模式指示器，默认 true）
     - `maxLines`（看板最大输出行数，默认 3；宿主只取 stdout 前 3 行，设为 >3 不会增加可见行数，建议保持默认）
     - `progressBarWidth`（进度条字符宽度，默认 10，范围 4–40）
     - `toolActivityTailBytes`（工具活动尾扫字节数，默认 16384；低于 64 会被重置为默认值，高于 262144 会被钳制为 262144）
   - **图标字体**（同样置于 `display` 对象内）：
     - Nerd Fonts 精美图标：`"useNerdFonts": true, "unicode": "auto"`
     - 标准 Unicode 符号（默认）：`"useNerdFonts": false, "unicode": "auto"`
     - 纯 ASCII 字符（兼容低端终端）：`"useNerdFonts": false, "unicode": false`

2. **写入配置文件**：
   读取目标路径现有配置（若存在），与用户修改项合并，确保字段层级正确（显示项与字体选项必须置于 `display` 下，阈值置于根层级），写入目标 JSON。常用配置结构示例：

   ```json
   {
     "theme": "cyberpunk",
     "themeMode": "auto",
     "language": "zh",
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

   > **提示**：
   > - 快速切换主题：在终端运行 `codebuddy-hud --theme <名称>`。
   > - 快速切换官方第 4 行底栏模式：在终端运行 `codebuddy-hud --footer <full|clean|off>`（建议通过 CLI 修改 `~/.codebuddy/settings.json`，自动保留 JSONC 注释与原有配置；卸载时也会安全还原 HUD 管理的 `tui.statusLine`）。
