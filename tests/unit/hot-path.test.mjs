import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function runChild(script, env, input) {
  return spawnSync(process.execPath, ['-e', script], {
    input,
    cwd: REPO_ROOT,
    env: Object.assign({}, process.env, env || {}),
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
}

test('info flags and invalid stdin skip the renderer, settings and hashing modules', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cbhud-lazy-info-'));
  try {
    const env = { CODEBUDDY_HOME: home, CODEBUDDY_SETTINGS_PATH: path.join(home, 'settings.json') };
    for (const flag of ['--help', '--version', '']) {
      const script = `
        const Module = require('module');
        const load = Module._load;
        const loaded = [];
        Module._load = function (name) {
          if (['../renderer', '../config', 'crypto', 'node:crypto'].includes(name)) loaded.push(name);
          return load.apply(this, arguments);
        };
        process.argv = ['node', 'codebuddy-hud', ${JSON.stringify(flag)}];
        process.on('exit', () => process.stderr.write(JSON.stringify(loaded)));
        require('./runtime/bin/codebuddy-hud');
      `;
      const result = runChild(script, env, 'invalid json');
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stderr), [], flag);
      assert.equal(!!result.stdout, !!flag);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('light rendering skips Git processes and cache, and loads optional modules only on demand', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cbhud-branch-render-'));
  try {
    const gitDir = path.join(home, '.git');
    fs.mkdirSync(gitDir);
    fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/topic\n');
    const cache = path.join(home, 'codebuddy-hud-git-cache.json');
    fs.writeFileSync(cache, 'untouched');
    const result = runChild(`
      const Module = require('module');
      const fs = require('fs');
      const load = Module._load;
      const read = fs.readFileSync;
      const forbidden = [];
      Module._load = function (name) {
        if (['child_process', 'node:child_process', './transcript', './renderer/agents-render', './lang'].includes(name)) forbidden.push(name);
        return load.apply(this, arguments);
      };
      fs.readFileSync = function (file) {
        if (String(file).endsWith('codebuddy-hud-git-cache.json')) forbidden.push('cache');
        return read.apply(this, arguments);
      };
      const { renderHUD } = require('./runtime/renderer');
      const cwd = process.env.CODEBUDDY_HOME;
      const payload = { ...require('./tests/fixtures/payload-minimal.json'), cwd };
      const display = { unicode: false, showGitBranch: false, showGitDirty: false };
      const hidden = renderHUD(payload, { display });
      const skipped = !require.cache[require.resolve('./runtime/git')];
      display.showGitBranch = true;
      const light = renderHUD(payload, { display });
      process.stdout.write(JSON.stringify({ hidden, skipped, light, forbidden }));
    `, { CODEBUDDY_HOME: home, CODEBUDDY_SETTINGS_PATH: path.join(home, 'settings.json') });
    assert.equal(result.status, 0, result.stderr);
    const { hidden, skipped, light, forbidden } = JSON.parse(result.stdout);
    assert.ok(skipped);
    assert.doesNotMatch(hidden, /topic/);
    assert.match(light, /topic/);
    assert.doesNotMatch(light, /\*/);
    assert.deepEqual(forbidden, []);
    assert.equal(fs.readFileSync(cache, 'utf8'), 'untouched');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('loading the render hot path does not require child_process', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cbhud-hot-path-'));
  try {
    const script = `
      const Module = require('module');
      const originalLoad = Module._load;
      let loaded = false;
      Module._load = function (request) {
        if (request === 'child_process' || request === 'node:child_process') loaded = true;
        return originalLoad.apply(this, arguments);
      };
      require('./runtime/renderer');
      const { supportsUnicode } = require('./runtime/encoding');
      supportsUnicode();
      process.stdout.write(JSON.stringify({ loaded }));
    `;
    const res = runChild(script, {
      CODEBUDDY_HOME: home,
      CODEBUDDY_HUD_FORCE_UNICODE: '1',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), { loaded: false });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('loading renderer and update-checker status readers does not require child_process or network stacks', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cbhud-hot-path-update-'));
  try {
    const script = `
      const Module = require('module');
      const originalLoad = Module._load;
      const loaded = [];
      Module._load = function (request) {
        if (['child_process', 'node:child_process', 'http', 'node:http', 'https', 'node:https'].includes(request)) {
          loaded.push(request);
        }
        return originalLoad.apply(this, arguments);
      };
      require('./runtime/renderer');
      const { getAvailableUpdate, readUpdateStatus, isUpdateCheckDue } = require('./runtime/update-checker');
      const status = readUpdateStatus();
      isUpdateCheckDue(status);
      getAvailableUpdate();
      process.stdout.write(JSON.stringify({ loaded }));
    `;
    const res = runChild(script, {
      CODEBUDDY_HOME: home,
      CODEBUDDY_HUD_FORCE_UNICODE: '1',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), { loaded: [] });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('git status spawn bypasses the shell on win32', { skip: process.platform !== 'win32' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cbhud-hot-path-'));
  try {
    const script = `
      const { getGitStatus } = require('./runtime/git');
      process.stdout.write(JSON.stringify(getGitStatus(process.cwd(), 5000)));
    `;
    const res = runChild(script, {
      CODEBUDDY_HOME: home,
      CODEBUDDY_HUD_NO_GIT_CACHE: '1',
      // execSync resolves through ComSpec; execFileSync must not touch it.
      ComSpec: 'Z:/codebuddy-hud-no-such-shell.exe',
    });
    assert.equal(res.status, 0, res.stderr);
    const status = JSON.parse(res.stdout);
    assert.ok(status && typeof status.branch === 'string' && status.branch.length > 0, res.stdout);
    assert.equal(typeof status.dirty, 'boolean', 'git status must not fall back to directBranch-only');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
