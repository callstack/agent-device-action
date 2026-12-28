import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import test from 'node:test';

const all = 'disconnect --all --json\n';
const disconnect = 'disconnect --session default --json\n';
const stop = 'daemon stop --clean\n';

function runner(t, version = 'latest', key = '', latest = '0.22.20') {
  const temp = mkdtempSync(join(realpathSync(tmpdir()), 'setup-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  symlinkSync(process.execPath, join(temp, 'node'));
  const env = {
    HOME: temp, PATH: resolve('fixtures') + ':' + temp, FAKE_LATEST: latest,
    RUNNER_TEMP: temp, FAKE_CLI: resolve('fixtures/cli'),
    INPUT_VERSION: version, 'INPUT_DEVICE-ROUTER-KEY': key,
    AGENT_DEVICE_HOME: temp,
  };
  for (const name of ['ENV', 'STATE', 'OUTPUT', 'PATH']) {
    env['GITHUB_' + name] = join(temp, name);
    writeFileSync(join(temp, name), '');
  }
  const file = name => readFileSync(join(temp, name), 'utf8');
  function run(step) {
    const result = spawnSync(process.execPath, ['dist/' + step + '.js'], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout + result.stderr;
  }
  const log = run('main');
  env.STATE_setup = file('STATE').split('\n')[1];
  const root = dirname(dirname(file('PATH').trim()));
  assert.equal(statSync(join(root, 'state')).mode & 0o777, 0o700);
  assert.ok(file('ENV').includes(join(root, 'state')));
  function post(result, workflowKey = 'changed', job = {}) {
    Object.assign(env, {
      RESULT: result, EXPECT_HOME: version === 'latest' ? temp : join(root, 'home'),
      AGENT_DEVICE_STATE_DIR: '/wrong', AGENT_DEVICE_HOME: '/wrong',
      AGENT_DEVICE_CLOUD_API_KEY: workflowKey, EXPECT_KEY: key || workflowKey, PATH: '/wrong',
      AGENT_DEVICE_PLATFORM: 'ios', ...job,
    });
    const output = run('post');
    return { output, calls: readFileSync(join(root, 'calls'), 'utf8') };
  }
  return { log, file, post };
}

test('latest resolves to the installed version and leaves home and key unset', t => {
  const { log, file, post } = runner(t);
  assert.match(log, /Installed agent-device 0\.22\.20/);
  assert.match(file('OUTPUT'), /^version<<.*\n0\.22\.20\n/);
  assert.doesNotMatch(file('ENV'), /AGENT_DEVICE_HOME|CLOUD_API_KEY/);
  assert.doesNotMatch(log, /add-mask/);
  assert.deepEqual(post('empty', ''), { output: '', calls: all + stop });
});

test('latest still uses single-session cleanup when npm installs 0.22.19', t => {
  const result = runner(t, 'latest', '', '0.22.19').post('empty', '', { FAKE_REFUSE_ALL: '1' });
  assert.deepEqual(result, { output: '', calls: disconnect + stop });
});

test('pin isolates plugins, masks and exports key, restores setup and retries pending stop', t => {
  const key = 'fake%secret';
  const { log, file, post } = runner(t, '0.22.18', key);
  assert.match(log, /^::add-mask::fake%25secret/);
  assert.match(file('ENV'), /AGENT_DEVICE_CLOUD_API_KEY<<.*\nfake%secret\n/);
  assert.match(file('ENV'), /AGENT_DEVICE_HOME<<.*\n.*\/home\n/);
  assert.match(file('OUTPUT'), /0\.22\.18/);
  assert.ok(![log, file('OUTPUT'), file('STATE'), file('PATH')].join('').includes(key));
  const { calls, output } = post('retry', '', { FAKE_REFUSE_ALL: '1' });
  assert.equal(calls, disconnect + disconnect + stop);
  assert.doesNotMatch(output, /warning|fake%secret/);
});

test('a key set by the workflow instead of the input still releases the session', t => {
  const { calls, output } = runner(t).post('retry', 'workflow%key');
  assert.equal(calls, all + all + stop);
  assert.match(output, /^::add-mask::workflow%25key\n$/);
});

test('a pin that refuses --all releases the job session and keeps the address the job set', t => {
  const url = 'https://cloud.example.test';
  const { calls } = runner(t, '0.22.19').post('empty', '', {
    FAKE_REFUSE_ALL: '1',
    AGENT_DEVICE_SESSION: 'smoke', AGENT_DEVICE_CLOUD_BASE_URL: url, EXPECT_URL: url,
  });
  assert.equal(calls, 'disconnect --session smoke --json\n' + stop);
});

test('exit zero releases named sessions even when one has no active lease', t => {
  const result = runner(t, '0.22.20').post('no-lease', '', { AGENT_DEVICE_SESSION: 'smoke' });
  assert.deepEqual(result, { output: '', calls: all + stop });
});

test('one failed disconnect is retried without a warning', t => {
  const { calls, output } = runner(t).post('flaky', '');
  assert.equal(calls, all + all + stop);
  assert.equal(output, '');
});

test('a second pending stop warns without failing', t => {
  const { calls, output } = runner(t).post('pending');
  assert.equal(calls, all + all + stop);
  assert.match(output, /::warning::.*Billing/);
});

test('cleanup failures warn independently and suppress child diagnostics', t => {
  const { calls, output } = runner(t, 'latest', 'fake%secret').post('error');
  assert.equal(calls, all + all + stop);
  assert.match(output, /::warning::.*released/);
  assert.match(output, /::warning::.*daemon/);
  assert.doesNotMatch(output, /fake%secret/);
});

test('missing runner Node points to setup-node and has no post work', () => {
  const env = { PATH: '' };
  const main = spawnSync(process.execPath, ['dist/main.js'], { env, encoding: 'utf8' });
  assert.equal(main.status, 1);
  assert.match(main.stdout, /22\.12.*actions\/setup-node/);
  const post = spawnSync(process.execPath, ['dist/post.js'], { env, encoding: 'utf8' });
  assert.equal(post.status, 0);
  assert.equal(post.stdout, '');
});
