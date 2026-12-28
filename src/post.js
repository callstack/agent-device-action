import * as core from '@actions/core';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

// A key is accepted only for the address it belongs to.
const keyAddress = [
  'AGENT_DEVICE_CLOUD_BASE_URL', 'AGENT_DEVICE_CLOUD_API_KEY_ORIGIN', 'AGENT_DEVICE_ALLOW_INSECURE_TRANSPORT',
];

function supportsDisconnectAll(version) {
  const [major, minor, patch] = version.split('-', 1)[0].split('.').map(Number);
  if (major !== 0) return major > 0;
  if (minor !== 22) return minor > 22;
  return patch > 20 || (patch === 20 && !version.includes('-'));
}

function cleanup() {
  const saved = core.getState('setup');
  if (!saved) return;
  const { root, node, home, installed } = JSON.parse(saved);
  // Use the original input again. Never persist the key in action state.
  // Without the input, a key the workflow set itself still has to release its session.
  const key = core.getInput('device-router-key') || process.env.AGENT_DEVICE_CLOUD_API_KEY;
  if (key) core.setSecret(key);
  const all = supportsDisconnectAll(installed);
  const session = process.env.AGENT_DEVICE_SESSION || 'default';
  const env = { ...process.env };
  delete env['INPUT_DEVICE-ROUTER-KEY'];
  for (const name of Object.keys(env)) {
    if (name.startsWith('AGENT_DEVICE_') && !keyAddress.includes(name)) delete env[name];
  }
  env.AGENT_DEVICE_STATE_DIR = join(root, 'state');
  if (home) env.AGENT_DEVICE_HOME = home;
  if (key) env.AGENT_DEVICE_CLOUD_API_KEY = key;

  // GitHub ends a cancelled job after about five minutes, so both tries have to fit.
  function run(timeout, args, stdout = 'ignore') {
    return execFileSync(node, [join(root, 'node_modules/.bin/agent-device'), ...args], {
      env, cwd: root, stdio: ['ignore', stdout, 'ignore'], timeout, killSignal: 'SIGKILL',
    });
  }

  function release() {
    if (all) {
      // Only the exit code reports whether any releases are still pending or failed.
      run(120_000, ['disconnect', '--all', '--json']);
      return true;
    }
    const { data } = JSON.parse(run(120_000, ['disconnect', '--session', session, '--json'], 'pipe'));
    if (data.leaseReleaseError || data.releaseError) core.warning('Could not release the session lease.');
    return data.released === true || (data.connected === false && data.released === undefined);
  }

  let released = false;
  for (let attempt = 0; attempt < 2 && !released; attempt++) {
    try {
      released = release();
    } catch {
      // Try once more: a short network error must not leave a device billing.
    }
  }
  if (!released) core.warning('Could not confirm that the session was released. Billing may continue until its time limit.');

  try {
    run(30_000, ['daemon', 'stop', '--clean']);
  } catch {
    core.warning('Could not stop the job’s agent-device daemon.');
  }
}

try {
  cleanup();
} catch {
  core.warning('Could not restore agent-device setup for cleanup.');
}
