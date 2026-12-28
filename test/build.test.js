import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import * as core from '@actions/core';
import { build, options } from '../build/src/build.js';

function setup(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'build-test-'));
  const original = process.env;
  t.after(() => {
    process.env = original;
    rmSync(root, { recursive: true, force: true });
  });
  const app = join(root, 'mobile');
  mkdirSync(app);
  const env = process.env = {
    PATH: root + ':' + original.PATH, HOME: root, AGENT_DEVICE_STATE_DIR: join(root, 'state'),
    RUNNER_TEMP: root, GITHUB_WORKSPACE: root, GITHUB_EVENT_NAME: 'push',
    GITHUB_EVENT_PATH: join(root, 'event'), GITHUB_REPOSITORY: 'owner/app',
    'INPUT_MAX-USD': '0', 'INPUT_WORKING-DIRECTORY': 'mobile',
    INPUT_CONFIGURATION: 'debug', INPUT_SCHEME: 'Demo',
    HASH: 'a'.repeat(40), PRIVATE_VALUE: 'never-echo-123',
  };
  writeFileSync(join(app, 'package.json'), '{}');
  writeFileSync(join(root, 'agent-device'), `#!/bin/sh
if [ "$1" = --version ]; then echo 0.22.20; exit 0; fi
echo "$@" >> calls
echo "$PRIVATE_VALUE" >&2
if [ "$FAIL" ]; then echo "$PRIVATE_VALUE"; exit 1; fi
printf '{"success":true,"data":{"stage":"built","artifactPath":"%s/app.tar.gz"}}' "$PWD"
`, { mode: 0o755 });
  function install(tool) {
    const dir = join(root, 'node_modules', tool);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ bin: 'cli.js', version: '1.0.0' }));
    writeFileSync(join(dir, 'cli.js'), `
      const rock = ${tool === 'rock'};
      if (process.argv.slice(2).join(' ') !== (rock ? 'fingerprint --raw' : 'fingerprint:generate') + ' --platform ios') process.exit(1);
      console.log(rock ? process.env.HASH : JSON.stringify({hash: process.env.HASH, sources: process.env.EMPTY ? [] : [{}]}));
    `);
  }
  install('@expo/fingerprint');
  const path = join(app, 'app.tar.gz');
  function bundle(platform = 'iPhoneSimulator') {
    execFileSync('python3', ['-c', `
import io, plistlib, sys, tarfile
with tarfile.open(sys.argv[1], 'w:gz') as tar:
    info = dict(CFBundlePackageType='APPL', CFBundleSupportedPlatforms=[sys.argv[2]],
                CFBundleExecutable='Demo', CFBundleIdentifier='dev.demo')
    for name, content in [('Info.plist', plistlib.dumps(info, fmt=plistlib.FMT_BINARY)), ('Demo', b'binary')]:
        member = tarfile.TarInfo('Demo.app/' + name)
        member.size = len(content)
        member.mode = 0o755
        tar.addfile(member, io.BytesIO(content))
`, path, platform]);
    return readFileSync(path);
  }
  bundle();
  const saved = new Map(), keys = [], logs = [];
  const cache = {
    async restoreCache([file], key, ...extra) {
      assert.deepEqual(extra, []);
      keys.push(key);
      if (saved.has(key)) {
        writeFileSync(file, saved.get(key));
        return key;
      }
    },
    async saveCache([file], key) { saved.set(key, readFileSync(file)); },
  };
  const run = () => build(options(core), cache, msg => logs.push(msg));
  const calls = () => readFileSync(join(app, 'calls'), 'utf8').trim().split('\n');
  return { env, run, calls, saved, keys, logs, app, root, cache, install, bundle };
}

test('miss builds once, exact hit skips build, native changes invalidate', async t => {
  const { run, calls, saved, env, keys } = setup(t);
  assert.equal((await run()).reused, false);
  assert.equal(saved.size, 1);
  const hit = await run();
  assert.equal(hit.reused, true);
  assert.deepEqual(readFileSync(hit.path), saved.get(keys[0]));
  assert.deepEqual(calls(), ['build --platform ios --send-source --max-usd 0 --json --scheme Demo --configuration debug']);
  env.HASH = 'b'.repeat(40);
  assert.equal((await run()).reused, false);
  env.INPUT_SCHEME = 'Other';
  assert.equal((await run()).reused, false);
  assert.equal(saved.size, 3);
});

test('a fingerprint with no native sources cannot identify a build', async t => {
  const { run, env, keys } = setup(t);
  env.EMPTY = '1';
  await run();
  assert.equal(keys.length, 0);
});

test('Rock takes precedence and a missing Rock CLI never falls back to Expo', async t => {
  const { run, install, app, keys, logs } = setup(t);
  writeFileSync(join(app, 'rock.config.js'), '');
  await run();
  assert.equal(keys.length, 0);
  assert.match(logs[0], /fingerprint/);
  install('rock');
  await run();
  assert.equal((await run()).reused, true);
});

test('Release, CLI defaults, unknown scheme and missing fingerprint all bypass cache', async t => {
  const { run, env, root, keys, calls } = setup(t);
  env.INPUT_CONFIGURATION = 'Release';
  await run();
  env.INPUT_CONFIGURATION = '';
  await run();
  assert.doesNotMatch(calls()[1], /configuration/);
  env.INPUT_CONFIGURATION = 'debug';
  env.INPUT_SCHEME = '';
  await run();
  env.INPUT_SCHEME = 'Demo';
  rmSync(join(root, 'node_modules'), { recursive: true });
  await run();
  assert.equal(keys.length, 0);
});

test('names only, no reuse or value in logs, keys, arguments or outputs', async t => {
  const { env, run, keys, calls, logs } = setup(t);
  env.INPUT_ENV = 'PRIVATE_VALUE\nSECOND';
  env.SECOND = 'second-secret';
  await run();
  assert.match(calls()[0], /--env PRIVATE_VALUE --env SECOND$/);
  assert.deepEqual(keys, []);
  for (const FAIL of ['', '1']) {
    const result = spawnSync(process.execPath, [resolve('build/dist/index.js')], {
      env: { ...env, FAIL }, encoding: 'utf8',
    });
    assert.equal(result.status, FAIL ? 1 : 0);
    assert.doesNotMatch([result.stdout, result.stderr, ...calls(), ...logs].join(' '), /never-echo|second-secret/);
    if (!FAIL) assert.match(result.stdout, /app-path.*app.tar.gz[\s\S]*reused::false/);
  }
  env.INPUT_ENV = 'PRIVATE_VALUE=value';
  assert.throws(run, /names only/);
});

test('no save for a fork, privileged events or unknown PR origin', async t => {
  const { env, saved, run } = setup(t);
  for (const name of ['pull_request_target', 'workflow_run', 'pull_request']) {
    env.GITHUB_EVENT_NAME = name;
    await run();
  }
  const event = repo => writeFileSync(env.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { head: { repo } } }));
  event({ fork: true, full_name: 'fork/app' });
  await run();
  assert.equal(saved.size, 0);
  event({ fork: false, full_name: env.GITHUB_REPOSITORY });
  await run();
  assert.equal(saved.size, 1);
});

test('corrupt archives, device apps and partial matches rebuild', async t => {
  const { run, keys, saved, bundle, cache, calls } = setup(t);
  await run();
  saved.set(keys[0], Buffer.from('broken'));
  assert.equal((await run()).reused, false);
  saved.set(keys[0], bundle('iPhoneOS'));
  bundle();
  assert.equal((await run()).reused, false);
  const restore = cache.restoreCache;
  cache.restoreCache = async (...args) => (await restore(...args)) + '-other';
  assert.equal((await run()).reused, false);
  assert.equal(calls().length, 4);
});

test('cap required, failed builds never retry or save', async t => {
  const { env, run, calls, saved } = setup(t);
  env['INPUT_MAX-USD'] = '';
  assert.throws(run, /max-usd/);
  env['INPUT_MAX-USD'] = '0.50';
  env.FAIL = '1';
  await assert.rejects(run, /check the build status/i);
  assert.equal(calls().length, 1);
  assert.equal(saved.size, 0);
});
