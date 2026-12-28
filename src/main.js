import * as core from '@actions/core';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function setup() {
  const key = core.getInput('device-router-key');
  if (key) core.setSecret(key);
  // Keep the action input out of child processes, including npm.
  delete process.env['INPUT_DEVICE-ROUTER-KEY'];
  delete process.env.AGENT_DEVICE_CLOUD_API_KEY;

  const version = core.getInput('version') || 'latest';
  if (version !== 'latest' && !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) {
    throw new Error('Use latest or an exact agent-device version.');
  }

  // The runner action runtime is separate from the Node on PATH.
  let node;
  try {
    const result = execFileSync('node', [
      '-p', 'JSON.stringify({ path: process.execPath, version: process.versions.node })',
    ]);
    node = JSON.parse(result);
    const [major, minor] = node.version.split('.').map(Number);
    if (!(major > 22 || (major === 22 && minor >= 12))) throw new Error();
  } catch {
    throw new Error('agent-device needs Node.js 22.12 or newer on PATH. Run actions/setup-node before this action.');
  }

  const root = mkdtempSync(join(process.env.RUNNER_TEMP, 'agent-device-'));
  const state = join(root, 'state');
  mkdirSync(state, { mode: 0o700 });
  const home = version === 'latest' ? process.env.AGENT_DEVICE_HOME : join(root, 'home');
  if (version !== 'latest') mkdirSync(home, { mode: 0o700 });

  execFileSync('npm', [
    'install', '--prefix', root, '--ignore-scripts', '--no-audit', '--no-fund',
    '--no-save', '--no-package-lock', 'agent-device@' + version,
  ], { cwd: root, stdio: 'inherit' });

  const modules = join(root, 'node_modules');
  const installed = JSON.parse(readFileSync(join(modules, 'agent-device/package.json'), 'utf8')).version;
  if (!installed || (version !== 'latest' && installed !== version)) {
    throw new Error('Could not verify the installed agent-device version.');
  }

  core.saveState('setup', JSON.stringify({ root, node: node.path, home, installed }));
  core.addPath(join(modules, '.bin'));
  core.exportVariable('AGENT_DEVICE_STATE_DIR', state);
  if (version !== 'latest') core.exportVariable('AGENT_DEVICE_HOME', home);
  if (key) core.exportVariable('AGENT_DEVICE_CLOUD_API_KEY', key);
  core.info('Installed agent-device ' + installed);
  core.setOutput('version', installed);
}

try {
  setup();
} catch (error) {
  core.setFailed(error.message);
}
