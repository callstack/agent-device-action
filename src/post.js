import * as core from '@actions/core';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

function cleanup() {
  const saved = core.getState('setup');
  if (!saved) return;
  const { root, node, home } = JSON.parse(saved);
  // Use the original input again. Never persist the key in action state.
  // Without the input, a key the workflow set itself still has to release its session.
  const key = core.getInput('device-router-key') || process.env.AGENT_DEVICE_CLOUD_API_KEY;
  if (key) core.setSecret(key);
  const env = { ...process.env };
  delete env['INPUT_DEVICE-ROUTER-KEY'];
  for (const name of Object.keys(env)) {
    if (name.startsWith('AGENT_DEVICE_')) delete env[name];
  }
  env.AGENT_DEVICE_STATE_DIR = join(root, 'state');
  if (home) env.AGENT_DEVICE_HOME = home;
  if (key) env.AGENT_DEVICE_CLOUD_API_KEY = key;

  function run(...args) {
    return execFileSync(node, [join(root, 'node_modules/.bin/agent-device'), ...args], {
      env, cwd: root, stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000,
    });
  }

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data } = JSON.parse(run('disconnect', '--session', 'default', '--json'));
      if (data.leaseReleaseError || data.releaseError) core.warning('Could not release the session lease.');
      if (data.released === true || (data.connected === false && data.released === undefined)) return;
      if (data.released !== false) break;
    }
    core.warning('Default session release unconfirmed after disconnect. Billing may continue until the time limit.');
  } catch {
    core.warning('Could not disconnect the default session. Billing may continue until the time limit.');
  } finally {
    try {
      run('daemon', 'stop', '--clean');
    } catch {
      core.warning('Could not stop the job’s agent-device daemon.');
    }
  }
}

try {
  cleanup();
} catch {
  core.warning('Could not restore agent-device setup for cleanup.');
}
