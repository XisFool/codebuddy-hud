#!/usr/bin/env node
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseSettingsJson } = require('../runtime/settings-file');

const SOURCE_RUNTIME = path.join(__dirname, '..', 'runtime');
const SOURCE_SKILLS = path.join(__dirname, '..', 'skills');
const isWin = process.platform === 'win32';

function runProcess(exe, args = [], options = {}, stdinData = null) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(exe, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      ...options,
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.stdin.on('error', () => {});

    child.on('close', (code) => {
      resolve({ code, stdout, stderr, elapsed: Date.now() - started });
    });

    if (stdinData !== null) {
      child.stdin.write(stdinData);
    }
    child.stdin.end();
  });
}

function runShellCommand(commandStr, stdinData = null, env = process.env) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(commandStr, {
      shell: isWin ? (process.env.ComSpec || 'cmd.exe') : true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.stdin.on('error', () => {});

    child.on('close', (code) => {
      resolve({ code, stdout, stderr, elapsed: Date.now() - started });
    });

    if (stdinData !== null) {
      child.stdin.write(stdinData);
    }
    child.stdin.end();
  });
}

async function main() {
  console.log('=== codebuddy-hud Isolated Installation Verification ===\n');

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cbhud-verify-install-'));
  const installDir = path.join(tmpHome, isWin ? '中文 HUD' : 'codebuddy-hud-runtime');
  const runtimeDir = path.join(installDir, 'runtime');
  const skillsDir = path.join(installDir, 'skills');
  const HUD_BIN = path.join(runtimeDir, 'bin', 'codebuddy-hud.js');
  const cmdShim = HUD_BIN.replace(/\.js$/, '.cmd');
  const settingsPath = path.join(tmpHome, 'settings.json');
  const isolatedEnv = {
    ...process.env,
    CODEBUDDY_HOME: tmpHome,
    CODEBUDDY_SETTINGS_PATH: settingsPath,
    CODEBUDDY_HUD_FORCE_ASCII: '1',
    CODEBUDDY_HUD_NO_UPDATE_CHECK: '1',
  };

  let passed = 0;
  let failed = 0;

  function record(label, ok, errDetail) {
    if (ok) {
      console.log(`  PASS  ${label}`);
      passed++;
    } else {
      console.log(`  FAIL  ${label}: ${errDetail}`);
      failed++;
    }
  }

  try {
    // CODEBUDDY_HOME isolates state; a runtime copy also isolates shim removal.
    fs.cpSync(SOURCE_RUNTIME, runtimeDir, {
      recursive: true,
      filter: (source) => source !== path.join(SOURCE_RUNTIME, 'bin', 'codebuddy-hud.cmd'),
    });
    fs.cpSync(SOURCE_SKILLS, skillsDir, { recursive: true });
    fs.copyFileSync(path.join(__dirname, '../package.json'), path.join(installDir, 'package.json'));
    // 0. Seed JSONC settings to verify exact preservation through the real CLI.
    const originalSettings = '\ufeff{\r\n  // User comment\r\n  "userCustomSetting": "preserved",\r\n'
      + '  "statusLine": {"type":"command","command":"original-statusline","padding":7,"extra":true},\r\n}\r\n';
    fs.writeFileSync(settingsPath, originalSettings);

    // 1. Run --setup in isolated environment
    const setupRes = await runProcess(process.execPath, [HUD_BIN, '--setup'], { env: isolatedEnv });
    record('setup-exit-0', setupRes.code === 0, `code ${setupRes.code} (stderr: ${setupRes.stderr})`);

    // 2. Verify settings.json configuration
    let settings = null;
    try {
      settings = parseSettingsJson(fs.readFileSync(settingsPath, 'utf8'));
    } catch (e) {
      settings = null;
    }
    const settingsValid = settings
      && settings.userCustomSetting === 'preserved'
      && settings.statusLine
      && settings.statusLine.type === 'command'
      && settings.statusLine.padding === 7
      && settings.statusLine.extra === true
      && typeof settings.statusLine.command === 'string'
      && settings.statusLine.command.length > 0;
    record('settings-written-and-preserved', !!settingsValid, 'statusLine missing or settings not preserved');

    // 3. Platform artifact validation
    if (isWin) {
      const shimCreated = fs.existsSync(cmdShim);
      const shimContent = shimCreated ? fs.readFileSync(cmdShim, 'utf8') : '';
      const shimValid = shimCreated && shimContent.includes('codebuddy-hud.js');
      record('win-cmd-shim-created', shimValid, 'shim file not created or does not reference codebuddy-hud.js');
      const direct = setupRes.stdout.includes('Windows statusLine: direct Node.js');
      const target = direct ? HUD_BIN : cmdShim;
      record('win-launch-selection', settingsValid && settings.statusLine.command.includes(target)
        && (direct ? settings.statusLine.command.startsWith(process.execPath + ' ')
          : setupRes.stdout.includes('Windows statusLine: .cmd shim')), 'setup reported an inconsistent launch command');
      console.log('  Windows launch: ' + (direct ? 'direct Node.js' : '.cmd shim'));
    } else {
      let isExecutable = false;
      try {
        const stat = fs.statSync(HUD_BIN);
        isExecutable = (stat.mode & 0o111) !== 0;
      } catch {}
      record('posix-script-executable', isExecutable, 'hud bin chmod 0755 failed');
    }

    // 3b. Verify skill deployment
    const targetSkillMd = path.join(tmpHome, 'skills', 'hud-config', 'SKILL.md');
    let skillReadable = false;
    try {
      skillReadable = fs.existsSync(targetSkillMd) && fs.readFileSync(targetSkillMd, 'utf8').includes('hud-config');
    } catch {}
    record('skill-installed-and-readable', skillReadable, 'target SKILL.md missing or unreadable');

    // 4. Directly execute the configured statusLine command with a sample payload
    if (settings && settings.statusLine && settings.statusLine.command) {
      const samplePayload = JSON.stringify({
        model: { id: 'deepseek-v4.1-flash', display_name: 'Deepseek-V4.1-Flash' },
        reasoning_effort: 'medium',
        permission_mode: 'default',
        cwd: process.cwd(),
        version: '0.1.0',
        context_window: {
          total_input_tokens: 1500,
          total_output_tokens: 200,
          context_window_size: 128000,
          used_percentage: 1,
          current_usage: { input_tokens: 1500, output_tokens: 200 },
        },
      });

      const execRes = await runShellCommand(settings.statusLine.command, samplePayload, isolatedEnv);
      const cleanOut = execRes.stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
      const lines = cleanOut ? cleanOut.split('\n') : [];
      const execOk = execRes.code === 0 && cleanOut.includes('Deepseek-V4.1-Flash') && lines.length <= 3 && !execRes.stderr;
      record('configured-command-direct-execution', execOk, `code ${execRes.code}, ${lines.length} lines, stderr: ${execRes.stderr.slice(0, 100)}`);

      if (isWin) {
        const shimRes = await runShellCommand('"' + cmdShim + '"', samplePayload, isolatedEnv);
        record('win-shim-still-usable', shimRes.code === 0 && shimRes.stdout.includes('Deepseek-V4.1-Flash')
          && !shimRes.stderr, 'standalone shim failed on a non-ASCII path with spaces');
      } else {
        const directRes = await runProcess(HUD_BIN, [], { env: isolatedEnv }, samplePayload);
        const directClean = directRes.stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
        const directOk = directRes.code === 0 && directClean.split('\n').length <= 4 && !/\n\s*at \S+ \(/.test(directRes.stderr);
        record('posix-direct-script-invocation', directOk, `code ${directRes.code}, stderr: ${directRes.stderr.slice(0, 100)}`);
      }
    }

    // 5. Seed state files and run --uninstall to verify full cleanup
    fs.writeFileSync(path.join(tmpHome, 'codebuddy-hud-update-status.json'), '{}');
    const uninstRes = await runProcess(process.execPath, [HUD_BIN, '--uninstall'], { env: isolatedEnv });
    record('uninstall-exit-0', uninstRes.code === 0, `code ${uninstRes.code} (stderr: ${uninstRes.stderr})`);

    // 6. Verify the original statusLine and all JSONC text are restored.
    let afterSettings = null;
    try {
      afterSettings = parseSettingsJson(fs.readFileSync(settingsPath, 'utf8'));
    } catch {}
    const uninstallSettingsOk = afterSettings
      && afterSettings.statusLine.command === 'original-statusline'
      && fs.readFileSync(settingsPath, 'utf8') === originalSettings;
    record('settings-restored-cleanly', !!uninstallSettingsOk, 'original JSONC settings not restored exactly');

    // 7. Verify Windows .cmd shim deleted on win32
    if (isWin) {
      const shimDeleted = !fs.existsSync(cmdShim);
      record('win-cmd-shim-removed', shimDeleted, 'cmd shim was not deleted by uninstall');
    }

    // 7b. Verify skill removed cleanly
    const targetSkillDir = path.join(tmpHome, 'skills', 'hud-config');
    let skillRemoved = false;
    try {
      fs.lstatSync(targetSkillDir);
      skillRemoved = false;
    } catch (e) {
      skillRemoved = (e && e.code === 'ENOENT');
    }
    record('skill-uninstalled-cleanly', skillRemoved, 'target skill directory was not removed by uninstall');

    // 8. Verify state and cache files in isolated CODEBUDDY_HOME cleaned up
    const potentialStateFiles = [
      'codebuddy-hud-usage-state',
      'codebuddy-hud-session-state',
      'codebuddy-hud-cache-state.json',
      'codebuddy-hud-git-cache.json',
      'codebuddy-hud-credit-state.json',
      'codebuddy-hud-update-status.json',
      'codebuddy-hud.config.json',
    ];
    let remainingStateFiles = [];
    for (const f of potentialStateFiles) {
      if (fs.existsSync(path.join(tmpHome, f))) {
        remainingStateFiles.push(f);
      }
    }
    record('isolated-state-files-cleaned', remainingStateFiles.length === 0, `lingering files: ${remainingStateFiles.join(', ')}`);

    // 9. Existing user skills must survive both setup and uninstall.
    fs.mkdirSync(targetSkillDir, { recursive: true });
    const notePath = path.join(targetSkillDir, 'MY-NOTES.md');
    fs.writeFileSync(notePath, 'user-owned note');
    await runProcess(process.execPath, [HUD_BIN, '--setup'], { env: isolatedEnv });
    record('setup-preserves-user-skill', fs.existsSync(notePath) && fs.readFileSync(notePath, 'utf8') === 'user-owned note',
      'setup changed an unowned skill directory');
    await runProcess(process.execPath, [HUD_BIN, '--uninstall'], { env: isolatedEnv });
    record('uninstall-preserves-user-skill', fs.existsSync(notePath) && fs.readFileSync(notePath, 'utf8') === 'user-owned note',
      'uninstall changed an unowned skill directory');

    // Failures still exit 0 by contract; assert the error and unchanged bytes.
    const configPath = path.join(tmpHome, 'codebuddy-hud.config.json');
    const invalidConfig = '{"display":{"showCost":false},}';
    fs.writeFileSync(configPath, invalidConfig);
    const themeRes = await runProcess(process.execPath, [HUD_BIN, '--theme', 'amber'], { env: isolatedEnv });
    record('theme-failure-preserves-config', themeRes.code === 0 && themeRes.stderr.includes('theme configuration failed')
      && fs.readFileSync(configPath, 'utf8') === invalidConfig, 'invalid theme config was overwritten or failure was hidden');
    const settingsBeforeFailure = fs.readFileSync(settingsPath, 'utf8');
    const setupThemeRes = await runProcess(process.execPath, [HUD_BIN, '--setup', '--theme', 'amber'], { env: isolatedEnv });
    record('setup-theme-failure-preserves-settings', setupThemeRes.code === 0 && setupThemeRes.stderr.includes('setup failed')
      && fs.readFileSync(settingsPath, 'utf8') === settingsBeforeFailure
      && fs.readFileSync(configPath, 'utf8') === invalidConfig, 'setup ignored a theme failure or modified user settings');

    // End-to-end --setup --footer clean -> --footer off -> --footer invalid -> --uninstall cycle
    fs.rmSync(configPath, { force: true });
    fs.writeFileSync(settingsPath, originalSettings);
    const setupFooterRes = await runProcess(process.execPath, [HUD_BIN, '--setup', '--footer', 'clean'], { env: isolatedEnv });
    const afterSetupClean = parseSettingsJson(fs.readFileSync(settingsPath, 'utf8'));
    record('setup-footer-clean', setupFooterRes.code === 0
      && afterSetupClean.userCustomSetting === 'preserved'
      && Array.isArray(afterSetupClean.tui && afterSetupClean.tui.statusLine)
      && afterSetupClean.tui.statusLine.includes('agents')
      && !afterSetupClean.tui.statusLine.includes('model'), 'setup --footer clean did not write deduplicated tui.statusLine');

    const footerOffRes = await runProcess(process.execPath, [HUD_BIN, '--footer', 'off'], { env: isolatedEnv });
    const afterFooterOffRaw = fs.readFileSync(settingsPath, 'utf8');
    const afterFooterOff = parseSettingsJson(afterFooterOffRaw);
    record('footer-switch-off', footerOffRes.code === 0
      && Array.isArray(afterFooterOff.tui && afterFooterOff.tui.statusLine)
      && afterFooterOff.tui.statusLine.length === 0, '--footer off did not set tui.statusLine to []');

    const footerInvalidRes = await runProcess(process.execPath, [HUD_BIN, '--footer', 'nonexistent_mode'], { env: isolatedEnv });
    record('footer-invalid-preserves-settings', footerInvalidRes.code === 0
      && footerInvalidRes.stderr.includes('Unknown footer mode')
      && fs.readFileSync(settingsPath, 'utf8') === afterFooterOffRaw, 'invalid --footer modified settings');

    const uninstFooterRes = await runProcess(process.execPath, [HUD_BIN, '--uninstall'], { env: isolatedEnv });
    record('uninstall-restores-after-footer', uninstFooterRes.code === 0
      && fs.readFileSync(settingsPath, 'utf8') === originalSettings
      && !fs.existsSync(settingsPath + '.bak.codebuddy-hud'), 'uninstall did not restore original JSONC after --footer');

  } finally {
    try {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
