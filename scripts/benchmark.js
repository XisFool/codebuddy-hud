'use strict';

// Time complete, fresh CLI processes, including shell startup and stdout drain.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { buildCmdShimContent, buildStatusLineCommand, probeWindowsDirectCommand } = require('../runtime/statusline-installer');
const full = require('../tests/fixtures/payload-full.json');
const minimal = require('../tests/fixtures/payload-minimal.json');
const win = process.platform === 'win32';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cbhud-bench-'));
const warmups = 3;
const samples = 30;

function run() {
  const install = path.join(root, 'HUD 测速');
  const home = path.join(root, 'home');
  const repo = path.join(root, 'repo');
  const plain = path.join(root, 'plain');
  for (const dir of [home, repo, plain]) fs.mkdirSync(dir);
  const runtime = path.join(install, 'runtime');
  fs.cpSync(path.join(__dirname, '../runtime'), runtime, {
    recursive: true, filter: file => !file.endsWith('.cmd'),
  });
  fs.copyFileSync(path.join(__dirname, '../package.json'), path.join(install, 'package.json'));
  const entry = path.join(runtime, 'bin', 'codebuddy-hud.js');
  const settings = path.join(home, 'settings.json');
  fs.writeFileSync(settings, '{}');
  const env = {
    ...process.env, CODEBUDDY_HOME: home, CODEBUDDY_SETTINGS_PATH: settings,
    CODEBUDDY_HUD_NO_UPDATE_CHECK: '1', CODEBUDDY_HUD_NO_GIT_CACHE: '0',
  };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  const init = spawnSync('git', ['init', '-q', '-b', 'bench'], { env, cwd: repo, windowsHide: true });
  if (init.status !== 0) throw new Error('Benchmark requires git init -b support');
  fs.writeFileSync(path.join(repo, 'dirty.txt'), 'untracked');
  const record = JSON.stringify({
    type: 'message', role: 'assistant', content: 'x'.repeat(800),
    providerData: { rawUsage: { prompt_tokens: 800, prompt_cache_hit_tokens: 400 } },
  }) + '\n';
  const normal = path.join(root, 'normal.jsonl');
  const large = path.join(root, 'large.jsonl');
  fs.writeFileSync(normal, record.repeat(32));
  fs.writeFileSync(large, record.repeat(Math.ceil(2400000 / record.length)));

  const cases = [];
  function add(name, { cwd = plain, payload = full, transcript = normal, command, flag, uncached, light } = {}) {
    const input = JSON.stringify({
      ...payload, cwd, workspace: { current_dir: cwd, project_dir: cwd },
      // Switching IDs on the same transcript simulates /clear on every sample.
      session_id: transcript ? path.basename(transcript) : name, transcript_path: transcript,
    });
    const configHome = light ? path.join(root, 'light') : home;
    if (light) {
      fs.mkdirSync(configHome);
      fs.writeFileSync(path.join(configHome, 'settings.json'), '{}');
      fs.writeFileSync(path.join(configHome, 'codebuddy-hud.config.json'), '{"display":{"showGitDirty":false}}');
    }
    const options = {
      cwd, encoding: 'utf8', windowsHide: true, timeout: 5000, shell: !!command,
      input: flag ? '' : input, env: {
        ...env, CODEBUDDY_HOME: configHome, CODEBUDDY_SETTINGS_PATH: path.join(configHome, 'settings.json'),
        CODEBUDDY_HUD_NO_GIT_CACHE: uncached ? '1' : '0',
      },
    };
    const args = command ? [] : flag ? [entry, flag] : [entry];
    const scenario = { name, times: [], failures: 0 };
    scenario.measure = () => {
      if (cwd === repo && !uncached && !light) {
        // Keep a hit reproducible even when the other cases take longer than the 10 s TTL.
        fs.writeFileSync(path.join(home, 'codebuddy-hud-git-cache.json'), JSON.stringify({
          [repo]: { timestamp: Date.now(), branch: 'bench', dirty: true,
            headMtime: fs.statSync(path.join(repo, '.git', 'HEAD')).mtimeMs, indexMtime: 0 },
        }));
      }
      const start = performance.now();
      const r = spawnSync(command || process.execPath, args, options);
      const elapsed = performance.now() - start;
      const out = (r.stdout || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
      const valid = flag ? out.startsWith('codebuddy-hud v') :
        out.includes(payload.model.display_name) && out.split('\n').length <= 3 &&
        (cwd !== repo || (out.includes('bench') && out.includes('bench*') === !light));
      if (r.status !== 0 || r.stderr || !valid) {
        if (scenario.failures === 0) console.error(name, r.error || r.stderr || 'Unexpected output: ' + out.slice(0, 140));
        scenario.failures++;
      } else scenario.times.push(elapsed);
    };
    cases.push(scenario);
  }

  if (win) {
    fs.writeFileSync(entry.replace(/\.js$/, '.cmd'), buildCmdShimContent(process.execPath, entry));
    add('Windows shim', { command: buildStatusLineCommand('win32', entry, process.execPath) });
    const direct = probeWindowsDirectCommand(entry, process.execPath,
      (cmd, args, options) => spawnSync(cmd, args, { ...options, env }));
    if (direct) add('Windows direct', { command: direct });
    else console.log('Skipping direct launch: Windows compatibility probe selected the shim');
  }
  add('Minimal', { payload: minimal, transcript: null });
  add('Full / non-Git');
  add('Full / 2.4 MB', { transcript: large });
  add('Git cached', { cwd: repo });
  add('Git uncached', { cwd: repo, uncached: true });
  add('Git branch only', { cwd: repo, light: true });
  add('--version', { flag: '--version' });
  add('--help', { flag: '--help' });
  console.log(process.platform, process.version, warmups, 'warmups,', samples, 'samples per case (ms)');
  for (let round = -warmups; round < samples; round++) {
    if (round === 0) for (const c of cases) c.times.length = 0;
    for (const c of round % 2 ? [...cases].reverse() : cases) c.measure();
  }
  console.table(cases.map(({ name, times, failures }) => {
    times.sort((a, b) => a - b);
    const pct = p => times.length ? Math.round(times[Math.ceil(times.length * p) - 1]) : null;
    if (failures) process.exitCode = 1;
    return { name, n: times.length, p50: pct(0.5), p95: pct(0.95), max: pct(1), failures };
  }));
}

try { run(); } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
