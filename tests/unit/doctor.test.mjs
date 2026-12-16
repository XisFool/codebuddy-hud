import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function withIsolatedSettings(fn) {
  const original = process.env.CODEBUDDY_SETTINGS_PATH;
  const originalHome = process.env.CODEBUDDY_HOME;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbhud-doctor-'));
  const settingsPath = path.join(tmpDir, 'settings.json');
  process.env.CODEBUDDY_SETTINGS_PATH = settingsPath;
  process.env.CODEBUDDY_HOME = tmpDir;
  try {
    return fn({
      tmpDir,
      settingsPath,
      writeSettings: (content) => fs.writeFileSync(settingsPath, content),
    });
  } finally {
    if (original === undefined) delete process.env.CODEBUDDY_SETTINGS_PATH;
    else process.env.CODEBUDDY_SETTINGS_PATH = original;
    if (originalHome === undefined) delete process.env.CODEBUDDY_HOME;
    else process.env.CODEBUDDY_HOME = originalHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function getStatusLineCheck(report) {
  return report.checks.find(c => c.category === 'codebuddy' && c.name.includes('statusLine'));
}

const require = createRequire(import.meta.url);
const { runDoctor, printDoctorReport } = require('../../runtime/doctor.js');
const { buildStatusLineCommand } = require('../../runtime/statusline-installer.js');

describe('doctor diagnosis tool', () => {
  test('diagnoses branch-only and disabled displays without checking the Git CLI', () => {
    withIsolatedSettings(({ tmpDir }) => {
      const config = path.join(tmpDir, 'codebuddy-hud.config.json');
      fs.mkdirSync(path.join(tmpDir, '.git'));
      fs.writeFileSync(path.join(tmpDir, '.git', 'HEAD'), 'ref: refs/heads/topic\n');
      const check = () => runDoctor({ cwd: tmpDir }).checks.find(c => c.category === 'git');
      fs.writeFileSync(config, '{"display":{"showGitDirty":false}}');
      assert.equal(check().detail, 'HEAD only | topic');
      fs.writeFileSync(config, '{"display":{"showGitBranch":false}}');
      assert.equal(check().detail, 'Git display disabled');
      assert.ok(!fs.existsSync(path.join(tmpDir, 'codebuddy-hud-git-cache.json')));
    });
  });

  test('runDoctor returns structured check report without throwing', () => {
    const report = runDoctor({ cwd: process.cwd() });
    assert.equal(typeof report, 'object');
    assert.equal(typeof report.ok, 'boolean');
    assert.ok(['ok', 'warn', 'fail'].includes(report.status));
    assert.ok(Array.isArray(report.checks));
    assert.ok(report.checks.length >= 5);

    const categories = report.checks.map(c => c.category);
    assert.ok(categories.includes('node'));
    assert.ok(categories.includes('codebuddy'));
    assert.ok(categories.includes('terminal'));
    assert.ok(categories.includes('git'));
    assert.ok(categories.includes('transcript'));
  });

  test('printDoctorReport supports both ANSI and JSON mode without crashing', () => {
    const report = runDoctor({ cwd: process.cwd() });
    assert.doesNotThrow(() => {
      printDoctorReport(report, false);
    });
    assert.doesNotThrow(() => {
      printDoctorReport(report, true);
    });
  });

  test('runDoctor flags non-existent statusLine command executable as warn/invalid', () => {
    const originalSettings = process.env.CODEBUDDY_SETTINGS_PATH;
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbhud-doctor-test-'));
    const fakeSettings = path.join(tmpDir, 'settings.json');

    try {
      fs.writeFileSync(fakeSettings, JSON.stringify({
        statusLine: { command: '"D:\\non\\existent\\path\\hud.cmd"' }
      }));
      process.env.CODEBUDDY_SETTINGS_PATH = fakeSettings;

      const report = runDoctor({ cwd: process.cwd() });
      const statusLineCheck = report.checks.find(c => c.category === 'codebuddy' && c.name.includes('statusLine'));
      assert.ok(statusLineCheck);
      assert.equal(statusLineCheck.status, 'warn');
    } finally {
      if (originalSettings === undefined) delete process.env.CODEBUDDY_SETTINGS_PATH;
      else process.env.CODEBUDDY_SETTINGS_PATH = originalSettings;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('accepts a JSONC settings.json without reporting a parse error', () => {
    withIsolatedSettings(({ writeSettings }) => {
      writeSettings([
        '{',
        '  // keep comments',
        `  "statusLine": { "command": ${JSON.stringify(`"${process.execPath}"`)} },`,
        '}',
      ].join('\n'));
      const check = getStatusLineCheck(runDoctor({ cwd: process.cwd() }));
      assert.ok(check);
      assert.equal(check.status, 'ok');
      assert.ok(!String(check.message || '').includes('JSON parse error'));
    });
  });

  test('flags a missing HUD script inside a POSIX-style statusLine command', () => {
    withIsolatedSettings(({ tmpDir, writeSettings }) => {
      const hudScript = path.join(tmpDir, 'runtime', 'bin', 'codebuddy-hud.js');
      writeSettings(JSON.stringify({ statusLine: { command: `"${process.execPath}" "${hudScript}"` } }));
      assert.equal(getStatusLineCheck(runDoctor({ cwd: process.cwd() })).status, 'warn');

      fs.mkdirSync(path.dirname(hudScript), { recursive: true });
      fs.writeFileSync(hudScript, '#!/usr/bin/env node\n');
      assert.equal(getStatusLineCheck(runDoctor({ cwd: process.cwd() })).status, 'ok');
    });
  });

  test('accepts installer-quoted paths containing shell metacharacters', () => {
    withIsolatedSettings(({ tmpDir, writeSettings }) => {
      // The installer keeps Windows paths literal and escapes POSIX shell words.
      const binDir = path.join(tmpDir, 'node-$18');
      const hudScript = path.join(binDir, 'codebuddy-hud.js');
      fs.mkdirSync(binDir, { recursive: true });
      fs.writeFileSync(hudScript, '#!/usr/bin/env node\n');
      if (process.platform === 'win32') fs.writeFileSync(hudScript.replace(/\.js$/, '.cmd'), '');
      writeSettings(JSON.stringify({
        statusLine: { command: buildStatusLineCommand(process.platform, hudScript, process.execPath) },
      }));
      assert.equal(getStatusLineCheck(runDoctor({ cwd: process.cwd() })).status, 'ok');
    });
  });

  test('does not accept a different unescaped path for a missing Windows shim', { skip: process.platform !== 'win32' }, () => {
    withIsolatedSettings(({ tmpDir, writeSettings }) => {
      const missingScript = path.join(tmpDir, 'missing', '$bin', 'codebuddy-hud.js');
      const lookalikeDir = path.join(tmpDir, 'missing$bin');
      fs.mkdirSync(lookalikeDir);
      fs.writeFileSync(path.join(lookalikeDir, 'codebuddy-hud.cmd'), '');
      fs.writeFileSync(path.join(lookalikeDir, 'codebuddy-hud.js'), '');
      writeSettings(JSON.stringify({
        statusLine: { command: buildStatusLineCommand('win32', missingScript, process.execPath) },
      }));

      assert.equal(fs.existsSync(missingScript.replace(/\.js$/, '.cmd')), false);
      assert.equal(getStatusLineCheck(runDoctor({ cwd: tmpDir })).status, 'warn');
    });
  });

  test('accepts a quoted Windows path ending in a backslash', { skip: process.platform !== 'win32' }, () => {
    withIsolatedSettings(({ tmpDir, writeSettings }) => {
      // The closing quote after a trailing backslash ("C:\dir\") is ambiguous
      // with an escaped quote; the legacy tokenizer is the fallback.
      const binDir = path.join(tmpDir, 'hud-dir');
      const hudScript = path.join(binDir, 'codebuddy-hud.js');
      fs.mkdirSync(binDir, { recursive: true });
      fs.writeFileSync(hudScript, '#!/usr/bin/env node\n');
      const BS = String.fromCharCode(92);
      writeSettings(JSON.stringify({
        statusLine: { command: `"${binDir}${BS}" "${hudScript}"` },
      }));
      assert.equal(getStatusLineCheck(runDoctor({ cwd: process.cwd() })).status, 'ok');
      // The fallback must only rescue the ambiguous trailing backslash, not
      // hide a genuinely missing HUD entrypoint.
      fs.rmSync(hudScript);
      assert.equal(getStatusLineCheck(runDoctor({ cwd: process.cwd() })).status, 'warn');
    });
  });

  test('reports ok when no retained settings backups exist', () => {
    withIsolatedSettings(({ tmpDir }) => {
      fs.writeFileSync(path.join(tmpDir, 'settings.json.bak.codebuddy-hud'), '{}');
      const check = runDoctor({ cwd: process.cwd() }).checks
        .find(c => c.category === 'codebuddy' && (c.name.includes('Retained') || c.name.includes('残留')));
      assert.ok(check);
      assert.equal(check.status, 'ok');
    });
  });

  test('flags retained settings backups for manual review without auto-deleting', () => {
    withIsolatedSettings(({ tmpDir }) => {
      const names = [1, 2].map(n => `settings.json.bak.codebuddy-hud.retained-100${n}-9${n}`);
      for (const name of names) fs.writeFileSync(path.join(tmpDir, name), '{}');
      fs.writeFileSync(path.join(tmpDir, 'settings.json.bak.codebuddy-hud'), '{}');
      const check = runDoctor({ cwd: process.cwd() }).checks
        .find(c => c.category === 'codebuddy' && (c.name.includes('Retained') || c.name.includes('残留')));
      assert.ok(check);
      assert.equal(check.status, 'warn');
      for (const name of names) assert.ok(check.detail.includes(name));
      assert.ok(check.message && check.message.length > 0);
      for (const name of names) assert.ok(fs.existsSync(path.join(tmpDir, name)), 'doctor must not delete retained copies');
    });
  });

  test('caps the retained-backup listing instead of dumping every file', () => {
    withIsolatedSettings(({ tmpDir }) => {
      for (let n = 0; n < 7; n++) {
        fs.writeFileSync(path.join(tmpDir, `settings.json.bak.codebuddy-hud.retained-200${n}-7${n}`), '{}');
      }
      const check = runDoctor({ cwd: process.cwd() }).checks
        .find(c => c.category === 'codebuddy' && (c.name.includes('Retained') || c.name.includes('残留')));
      assert.ok(check);
      assert.equal(check.status, 'warn');
      assert.ok(check.detail.includes('and 2 more'));
    });
  });

  test('flags a Windows shim whose forwarded script is missing', () => {
    withIsolatedSettings(({ tmpDir, writeSettings }) => {
      const shim = path.join(tmpDir, 'bin', 'codebuddy-hud.cmd');
      fs.mkdirSync(path.dirname(shim), { recursive: true });
      fs.writeFileSync(shim, '@echo off\r\n');
      writeSettings(JSON.stringify({ statusLine: { command: `"${shim}"` } }));
      assert.equal(getStatusLineCheck(runDoctor({ cwd: process.cwd() })).status, 'warn');

      fs.writeFileSync(path.join(path.dirname(shim), 'codebuddy-hud.js'), '#!/usr/bin/env node\n');
      assert.equal(getStatusLineCheck(runDoctor({ cwd: process.cwd() })).status, 'ok');
    });
  });

  test('reports Host Footer Mode check after statusLine without breaking statusLine lookup', () => {
    withIsolatedSettings(({ writeSettings }) => {
      const getFooterCheck = (report) => report.checks.find(c =>
        c.category === 'codebuddy' && (c.name === 'Host Footer Mode' || c.name === '宿主底栏模式'));

      writeSettings(JSON.stringify({ statusLine: { command: `"${process.execPath}"` } }));
      let report = runDoctor({ cwd: process.cwd() });
      let slIdx = report.checks.findIndex(c => c.category === 'codebuddy' && c.name.includes('statusLine'));
      let footerIdx = report.checks.findIndex(c => c === getFooterCheck(report));
      assert.ok(slIdx >= 0 && footerIdx === slIdx + 1);
      assert.ok(!report.checks[footerIdx].name.includes('statusLine'));
      assert.equal(report.checks[footerIdx].status, 'ok');
      assert.match(report.checks[footerIdx].detail, /^full /);
      assert.match(report.checks[footerIdx].detail, /tui\.statusLine/);

      writeSettings(JSON.stringify({
        statusLine: { command: `"${process.execPath}"` },
        tui: { statusLine: ['agents', 'shortcuts', 'permission', 'thinking', 'shells', 'context-remaining', 'tokens'] },
      }));
      let check = getFooterCheck(runDoctor({ cwd: process.cwd() }));
      assert.equal(check.status, 'ok');
      assert.match(check.detail, /^clean /);

      writeSettings(JSON.stringify({
        statusLine: { command: `"${process.execPath}"` },
        tui: { statusLine: [] },
      }));
      check = getFooterCheck(runDoctor({ cwd: process.cwd() }));
      assert.equal(check.status, 'ok');
      assert.match(check.detail, /^off /);

      writeSettings(JSON.stringify({
        statusLine: { command: `"${process.execPath}"` },
        tui: { statusLine: ['agents', 'tokens'] },
      }));
      check = getFooterCheck(runDoctor({ cwd: process.cwd() }));
      assert.equal(check.status, 'ok');
      assert.match(check.detail, /^custom /);

      writeSettings(JSON.stringify({
        statusLine: { command: `"${process.execPath}"` },
        tui: 'not-an-object',
      }));
      check = getFooterCheck(runDoctor({ cwd: process.cwd() }));
      assert.equal(check.status, 'warn');

      writeSettings(JSON.stringify({
        statusLine: { command: `"${process.execPath}"` },
        tui: { statusLine: 'not-an-array' },
      }));
      check = getFooterCheck(runDoctor({ cwd: process.cwd() }));
      assert.equal(check.status, 'warn');

      writeSettings(JSON.stringify({
        statusLine: { command: `"${process.execPath}"` },
        tui: { statusLine: ['agents', 123] },
      }));
      check = getFooterCheck(runDoctor({ cwd: process.cwd() }));
      assert.equal(check.status, 'warn');
    });
  });
});
