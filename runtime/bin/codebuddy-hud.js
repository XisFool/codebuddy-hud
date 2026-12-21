#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { getErrorLogPath } = require('../paths');
const { sanitizeTerminalText } = require('../sanitize');

// Leave headroom for Node startup and the final stdout flush. Waiting the full
// 1500ms for a host that never closes stdin would violate the end-to-end time
// budget before rendering even begins.
const TIMEOUT_MS = 800;
const LOG_MAX_BYTES = 1024 * 1024;


// A stdout pipe that the host closed early (killed statusLine, `head -c 1`, …)
// raises an async 'error' on process.stdout. Unhandled, it crashes the process
// with exit 1 and dumps a stack onto stderr — breaking the "always exit 0,
// never emit a broken state" contract. Swallowing it is the correct
// degradation: the write is lost, but the process still exits cleanly.
// Same guard for stderr (a closed stderr would crash a --setup/--uninstall
// console.error the same way).
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
process.on('uncaughtException', (err) => {
  logError(err);
  process.exitCode = 0;
});

function logError(err) {
  try {
    const logPath = getErrorLogPath();
    const ts = new Date().toISOString();
    const msg = `[${ts}] ${err && err.message ? err.message : String(err)}\n`;
    // Rotate: a repeating error at the host's ~300ms cadence would otherwise
    // grow the log without bound (~288k lines/day). Over the cap, restart the
    // log with just the current entry (recent errors matter most).
    try {
      if (fs.statSync(logPath).size > LOG_MAX_BYTES) {
        fs.writeFileSync(logPath, msg, { mode: 0o600 });
        return;
      }
    } catch {
      // missing file — fall through to append
    }
    fs.appendFileSync(logPath, msg, { mode: 0o600 });
  } catch {
    // silently fail — never block exit
  }
}

function maybeScheduleBackgroundUpdateCheck() {
  try {
    const { readUpdateStatus, isUpdateCheckDue, stampUpdateCheck } = require('../update-checker');
    const status = readUpdateStatus();
    if (!isUpdateCheckDue(status)) return;
    if (!stampUpdateCheck()) return;
    const { spawn } = require('child_process');
    const checkerScript = path.join(__dirname, '..', 'update-checker.js');
    const child = spawn(process.execPath, [checkerScript], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    // silently fail — never block exit or break statusLine rendering
  }
}

// Render, then exit with code 0 WITHOUT calling process.exit(): stdout is a
// pipe in statusLine mode, and pipe writes are asynchronous on POSIX, so an
// immediate process.exit() can truncate the dashboard the host reads. Letting
// the event loop drain flushes pending writes first. The 1500ms fallback timer
// is unref'd and stdin is destroyed before rendering, so nothing keeps the
// loop alive past the final write and the <1500ms contract still holds.
function handleRender(rawStdin, unavailableReason, options = {}) {
  try {
    const cbData = require('../parser').parseCodeBuddyInput(rawStdin);
    if (!cbData) {
      // No payload means nothing renderable. Writing nothing keeps the "never
      // fabricate telemetry" contract, but the host cannot distinguish an empty
      // render from a healthy one — it just collapses the status bar with no
      // error of its own. Leave a trace in the error log (never on stdout) so a
      // vanished bar stays diagnosable from this side too.
      logError(new Error(`statusLine payload unavailable${unavailableReason ? ` (${unavailableReason})` : ''} — nothing rendered`));
      process.exitCode = 0;
      return;
    }
    const cwd = cbData && (cbData.cwd || (cbData.workspace && cbData.workspace.current_dir)) || process.cwd();
    const config = require('../config').loadConfig(cwd);
    let updateInfo = null;
    try {
      const { getAvailableUpdate } = require('../update-checker');
      updateInfo = getAvailableUpdate();
    } catch {
      // silently degrade — cached update state must never break rendering
    }
    const output = require('../renderer').renderHUD(cbData, config, { updateInfo });
    if (output) {
      process.stdout.write(output + '\n');
    }
    if (options && options.scheduleUpdateCheck === true && process.env.CODEBUDDY_HUD_NO_UPDATE_CHECK !== '1') {
      maybeScheduleBackgroundUpdateCheck();
    }
  } catch (err) {
    logError(err);
  }
  process.exitCode = 0;
}

// CLI subcommands. The statusLine contract is "always exit 0, never emit a
// broken state", so setup/uninstall failures are logged instead of crashing
// with a non-zero exit (a bare throw here used to escape as exit code 1).
const args = process.argv.slice(2);
const wantsHelp = args.includes('--help') || args.includes('-h');
// Information flags must win over commands with side effects. Theme/footer help
// keeps its preset-list behavior, except when --setup is present.
if (args.includes('--version') || args.includes('-v')) {
  try {
    const { getLocalVersion } = require('../update-checker');
    console.log(`codebuddy-hud v${getLocalVersion() || '0.0.0'}`);
  } catch (err) {
    logError(err);
    console.log('codebuddy-hud');
  }
  process.exitCode = 0;
} else if (wantsHelp && ((!args.includes('--theme') && !args.includes('--footer')) || args.includes('--setup'))) {
  try {
    const { getLocalVersion } = require('../update-checker');
    const ver = getLocalVersion() || '0.0.0';
    console.log(`codebuddy-hud v${ver} — Compact 3-line ANSI statusLine HUD for CodeBuddy Code\n\n` +
      `Usage:\n` +
      `  codebuddy-hud                                           Run as statusLine renderer (reads JSON from stdin)\n` +
      `  codebuddy-hud --status                                  Render HUD once from sample data and exit\n` +
      `  codebuddy-hud --theme [name|list]                       Interactive theme selector or direct preset switch\n` +
      `  codebuddy-hud --footer [mode|list]                      Configure official host 4th-line footer (full|clean|off)\n` +
      `  codebuddy-hud --setup [--theme <name>] [--footer <mode>]  Configure statusLine in settings.json and install skill\n` +
      `  codebuddy-hud --uninstall                               Restore statusLine, clean up skills, cache, shim and PATH\n` +
      `  codebuddy-hud --doctor, -d [--json]                     Run full environment and configuration diagnostics\n` +
      `  codebuddy-hud --update                                  Check for updates and bootstrap self-upgrade\n` +
      `  codebuddy-hud --version, -v                             Print version and exit\n` +
      `  codebuddy-hud --help, -h                                Print this help message and exit`);
  } catch (err) {
    logError(err);
  }
  process.exitCode = 0;
} else if (args.includes('--setup')) {
  (async () => {
    try {
      const { isPresetName, resolveTheme, loadConfig } = require('../config');
      const { isFooterModeName, selectFooterInteractive } = require('../footer-mode');

      const themeIdx = args.indexOf('--theme');
      const hasThemeArg = themeIdx !== -1 && args[themeIdx + 1] !== undefined && !args[themeIdx + 1].startsWith('--');
      const explicitTheme = hasThemeArg ? args[themeIdx + 1] : null;
      const footerIdx = args.indexOf('--footer');
      const hasFooterArg = footerIdx !== -1 && args[footerIdx + 1] !== undefined && !args[footerIdx + 1].startsWith('--');
      const explicitFooter = hasFooterArg ? args[footerIdx + 1] : null;

      if (themeIdx !== -1 && !hasThemeArg) {
        throw new Error('Missing theme name for --theme');
      }
      if (footerIdx !== -1 && !hasFooterArg) {
        throw new Error('Missing footer mode for --footer');
      }
      if (explicitTheme !== null && !isPresetName(explicitTheme)) {
        throw new Error(`Invalid theme name: "${sanitizeTerminalText(explicitTheme, 64)}"`);
      }
      if (explicitFooter !== null && !isFooterModeName(explicitFooter)) {
        throw new Error(`Invalid footer mode: "${sanitizeTerminalText(explicitFooter, 64)}"`);
      }

      const isTTY = process.stdin.isTTY && process.stdout.isTTY;
      let interrupted = false;
      const onInterrupt = () => { interrupted = true; };
      let selectedTheme = explicitTheme;
      if (selectedTheme === null && isTTY) {
        const { selectThemeInteractive } = require('../theme-selector');
        const config = loadConfig();
        selectedTheme = await selectThemeInteractive({ config, onInterrupt });
        if (interrupted) return;
        if (selectedTheme === config.theme.name) selectedTheme = null;
      }

      let selectedFooter = explicitFooter;
      if (selectedFooter === null && isTTY) {
        const previewConfig = loadConfig();
        if (selectedTheme) {
          previewConfig.theme = resolveTheme({ ...previewConfig, theme: selectedTheme });
        }
        selectedFooter = await selectFooterInteractive({ config: previewConfig, onInterrupt });
        if (interrupted) return;
      }

      const setupOpts = {};
      if (selectedTheme) setupOpts.theme = selectedTheme;
      if (selectedFooter) setupOpts.footer = selectedFooter;
      require('../statusline-installer').setup(Object.keys(setupOpts).length > 0 ? setupOpts : undefined);
    } catch (err) {
      logError(err);
      console.error('setup failed (see codebuddy-hud-error.log)');
    }
    process.exitCode = 0;
  })();
} else if (args.includes('--theme')) {
  (async () => {
    try {
      const { THEME_PRESETS, isPresetName, loadConfig } = require('../config');
      const { getI18n } = require('../lang');
      const { saveUserTheme, printThemesList, selectThemeInteractive } = require('../theme-selector');
      const config = loadConfig(process.cwd());
      const { t } = getI18n(config);
      const themeIdx = args.indexOf('--theme');
      const themeArg = (themeIdx !== -1 && args[themeIdx + 1] !== undefined && !args[themeIdx + 1].startsWith('--')) ? args[themeIdx + 1] : null;

      if (wantsHelp || themeArg === 'list') {
        printThemesList(config);
      } else if (themeArg !== null) {
        if (isPresetName(themeArg)) {
          const savedPath = saveUserTheme(themeArg);
          console.log(`\x1b[32m✔\x1b[0m ${t('themeSetSuccess')} '\x1b[1m${themeArg}\x1b[0m' (${t('themeSavedTo')} ${sanitizeTerminalText(savedPath, 512)})`);
        } else {
          console.error(`${t('unknownTheme')}: "${sanitizeTerminalText(themeArg, 64)}". ${t('availableThemes')}: ${Object.keys(THEME_PRESETS).join(', ')}`);
        }
      } else if (process.stdin.isTTY && process.stdout.isTTY) {
        const selected = await selectThemeInteractive({ config });
        if (selected && selected !== config.theme.name) {
          const savedPath = saveUserTheme(selected);
          console.log(`\x1b[32m✔\x1b[0m ${t('themeSetSuccess')} '\x1b[1m${selected}\x1b[0m' (${t('themeSavedTo')} ${sanitizeTerminalText(savedPath, 512)})\n`);
        }
      } else {
        printThemesList(config);
      }
    } catch (err) {
      logError(err);
      console.error('theme configuration failed (see codebuddy-hud-error.log)');
    }
    process.exitCode = 0;
  })();
} else if (args.includes('--footer')) {
  (async () => {
    try {
      const {
        FOOTER_MODES,
        isFooterModeName,
        saveFooterMode,
        printFooterModesList,
        selectFooterInteractive,
      } = require('../footer-mode');
      const { getI18n } = require('../lang');
      const config = require('../config').loadConfig();
      const { t } = getI18n(config);
      const footerIdx = args.indexOf('--footer');
      const footerArg = (footerIdx !== -1 && args[footerIdx + 1] !== undefined && !args[footerIdx + 1].startsWith('--')) ? args[footerIdx + 1] : null;

      if (wantsHelp || footerArg === 'list') {
        printFooterModesList(config);
      } else if (footerArg !== null) {
        if (isFooterModeName(footerArg)) {
          const savedPath = saveFooterMode(footerArg);
          console.log(`\x1b[32m✔\x1b[0m ${t('footerSetSuccess')} '\x1b[1m${footerArg}\x1b[0m' (${t('footerSavedTo')} ${sanitizeTerminalText(savedPath, 512)})`);
        } else {
          console.error(`${t('unknownFooterMode')}: "${sanitizeTerminalText(footerArg, 64)}". ${t('availableFooterModes')}: ${Object.keys(FOOTER_MODES).join(', ')}`);
        }
      } else if (process.stdin.isTTY && process.stdout.isTTY) {
        const selected = await selectFooterInteractive({ config });
        if (selected) {
          const savedPath = saveFooterMode(selected);
          console.log(`\x1b[32m✔\x1b[0m ${t('footerSetSuccess')} '\x1b[1m${selected}\x1b[0m' (${t('footerSavedTo')} ${sanitizeTerminalText(savedPath, 512)})\n`);
        }
      } else {
        printFooterModesList(config);
      }
    } catch (err) {
      logError(err);
      console.error('footer configuration failed (see codebuddy-hud-error.log)');
    }
    process.exitCode = 0;
  })();
} else if (args.includes('--uninstall')) {
  try {
    require('../uninstall').uninstall();
  } catch (err) {
    logError(err);
    console.error('uninstall failed (see codebuddy-hud-error.log)');
  }
  process.exitCode = 0;
} else if (args.includes('--doctor') || args.includes('-d')) {
  try {
    const isJson = args.includes('--json');
    const { runDoctor, printDoctorReport } = require('../doctor');
    const report = runDoctor({ cwd: process.cwd(), json: isJson });
    printDoctorReport(report, isJson);
  } catch (err) {
    logError(err);
    console.error('doctor check failed (see codebuddy-hud-error.log)');
  }
  process.exitCode = 0;
} else if (args.includes('--status')) {
  let statusCwd = '';
  try { statusCwd = process.cwd(); } catch { statusCwd = ''; }
  let demoVersion = '';
  try { demoVersion = require('../update-checker').getLocalVersion() || ''; } catch { demoVersion = ''; }
  const samplePayload = JSON.stringify({
    model: { id: 'deepseek-v4.1-flash', display_name: 'Deepseek-V4.1-Flash' },
    reasoning_effort: 'max',
    permission_mode: 'default',
    cwd: statusCwd,
    ...(demoVersion ? { version: demoVersion } : {}),
    cost: { credits: 82.04, total_cost_usd: 0, total_duration_ms: 10020000, total_api_duration_ms: 4980000, total_lines_added: 1700, total_lines_removed: 161 },
    context_window: { total_input_tokens: 249000, total_output_tokens: 1100, context_window_size: 1000000, used_percentage: 25, current_usage: { input_tokens: 249000, output_tokens: 1100, cache_read_input_tokens: 241032, cache_creation_input_tokens: 0 } },
  });
  handleRender(samplePayload, '', { scheduleUpdateCheck: false });
} else if (args.includes('--update')) {
  (async () => {
    try {
      const { runUpdate } = require('../update-checker');
      const result = await runUpdate();
      if (result.ok) {
        console.log(result.message);
      } else {
        console.error(result.message);
      }
    } catch (err) {
      logError(err);
      console.error('update failed (see codebuddy-hud-error.log)');
    }
    process.exitCode = 0;
  })();
} else {
  // Normal statusLine mode: read stdin
  const MAX_STDIN_SIZE = 1024 * 1024;
  let stdinChunks = [];
  let totalStdinSize = 0;
  let handled = false;

  const timer = setTimeout(() => {
    if (!handled) {
      handled = true;
      // stdin may never close (host keeps the pipe open) — it is the only
      // handle keeping the loop alive, so release it before rendering
      process.stdin.destroy();
      handleRender(Buffer.concat(stdinChunks).toString('utf8'), 'stdin pipeline timeout', { scheduleUpdateCheck: true });
    }
  }, TIMEOUT_MS);
  timer.unref();

  process.stdin.on('data', (chunk) => {
    if (handled) return;
    totalStdinSize += chunk.length;
    if (totalStdinSize > MAX_STDIN_SIZE) {
      handled = true;
      clearTimeout(timer);
      handleRender('', 'stdin payload exceeded 1MB', { scheduleUpdateCheck: true });
      process.stdin.destroy();
      return;
    }
    stdinChunks.push(chunk);
  });

  process.stdin.on('end', () => {
    if (!handled) {
      handled = true;
      clearTimeout(timer);
      const rawStdin = Buffer.concat(stdinChunks).toString('utf8');
      handleRender(
        rawStdin,
        rawStdin.trim() ? 'stdin payload was not valid JSON' : 'stdin closed with no data',
        { scheduleUpdateCheck: true }
      );
    }
  });

  process.stdin.on('error', () => {
    if (!handled) {
      handled = true;
      clearTimeout(timer);
      handleRender('', 'stdin read error', { scheduleUpdateCheck: true });
    }
    // Same release as the timeout/oversize paths: a broken stream must not be
    // the handle that keeps the loop alive.
    process.stdin.destroy();
  });

  process.stdin.resume();
}
