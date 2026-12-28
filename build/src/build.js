import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const readJson = path => JSON.parse(readFileSync(path, 'utf8'));

function run(cwd, command, args, env = process.env) {
  return execFileSync(command, args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024,
  }).trim();
}

function fingerprint(cwd, workspace) {
  const pkg = readJson(join(cwd, 'package.json'));
  const rock = pkg.dependencies?.rock || pkg.devDependencies?.rock ||
    readdirSync(cwd).some(name => name.startsWith('rock.config.'));
  const tool = rock ? 'rock' : '@expo/fingerprint';
  // Only use packages installed in this checkout, including hoisted dependencies.
  for (let dir = cwd; ; dir = dirname(dir)) {
    const manifest = join(dir, 'node_modules', tool, 'package.json');
    if (existsSync(manifest)) {
      const { bin, version } = readJson(manifest);
      const script = join(dirname(manifest), typeof bin === 'string' ? bin : bin[rock ? 'rock' : 'fingerprint']);
      const env = { ...process.env, EXPO_NO_DOTENV: '1' };
      delete env.AGENT_DEVICE_CLOUD_API_KEY;
      env.PATH = join(dir, 'node_modules/.bin') + ':' + env.PATH;
      const result = run(cwd, process.execPath, [
        script, ...(rock ? ['fingerprint', '--raw'] : ['fingerprint:generate']), '--platform', 'ios',
      ], env);
      const expo = !rock && JSON.parse(result);
      if (!rock && !expo.sources?.length) throw new Error();
      const hash = rock ? result : expo.hash;
      if (!version || typeof hash !== 'string' || !/^[a-f0-9]{16,128}$/i.test(hash)) throw new Error();
      return { tool, version, hash };
    }
    if (dir === workspace) throw new Error();
  }
}

function cacheKey(cwd, workspace, scheme) {
  const version = run(cwd, 'agent-device', ['--version']);
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error();
  const inputs = [scheme, relative(workspace, cwd) || '.', version, fingerprint(cwd, workspace)];
  return 'agent-device-v1-ios-debug-' + createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
}

function canSave() {
  const event = process.env.GITHUB_EVENT_NAME;
  if (event === 'pull_request') {
    const head = readJson(process.env.GITHUB_EVENT_PATH).pull_request?.head?.repo;
    return head?.fork === false && head.full_name === process.env.GITHUB_REPOSITORY;
  }
  return ['push', 'workflow_dispatch', 'schedule'].includes(event);
}

function validArchive(path) {
  try {
    if (!lstatSync(path).isFile()) return false;
    run(dirname(path), 'python3', ['-I', fileURLToPath(new URL('../verify.py', import.meta.url)), path]);
    return true;
  } catch {
    return false;
  }
}

export function options(core) {
  const cap = core.getInput('max-usd');
  const configuration = core.getInput('configuration').toLowerCase();
  const scheme = core.getInput('scheme');
  const names = core.getMultilineInput('env');
  if (!/^(0|[1-9]\d{0,12})(\.\d{1,6})?$/.test(cap)) throw new Error('Set max-usd to a nonnegative USD amount.');
  if (!['', 'debug', 'release'].includes(configuration)) throw new Error('Choose debug or release.');
  if (/^-|[\r\n]/.test(scheme)) throw new Error('Invalid scheme.');
  if (names.some(name => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) throw new Error('Provide variable names only.');
  const workspace = realpathSync(process.env.GITHUB_WORKSPACE);
  const cwd = realpathSync(resolve(workspace, core.getInput('working-directory')));
  if (relative(workspace, cwd).split('/')[0] === '..') throw new Error('Choose a directory in the checkout.');
  return { cap, configuration, scheme, names, workspace, cwd };
}

export async function build({ cap, configuration, scheme, names, workspace, cwd }, cache, info) {
  let key;
  if (names.length) info('Build variables disable reuse.');
  else if (configuration === 'debug') {
    if (!scheme) info('Set a scheme to reuse Debug builds.');
    else {
      try {
        key = cacheKey(cwd, workspace, scheme);
      } catch {
        info('No usable local Rock or Expo fingerprint or CLI version. Building without reuse.');
      }
    }
  }

  const archive = key && join(process.env.RUNNER_TEMP, key + '.tar.gz');
  if (key) {
    try {
      rmSync(archive, { force: true });
      const match = await cache.restoreCache([archive], key);
      if (match === key && validArchive(archive)) return { path: archive, reused: true };
      if (match) info('Cached app did not match or failed validation. Building again.');
    } catch {
      info('Cache unavailable. Building without reuse.');
    }
  }

  const args = ['build', '--platform', 'ios', '--send-source', '--max-usd', cap, '--json'];
  if (scheme) args.push('--scheme', scheme);
  if (configuration) args.push('--configuration', configuration);
  for (const name of names) args.push('--env', name);
  let data;
  try {
    ({ data } = JSON.parse(run(cwd, 'agent-device', args)));
  } catch {
    throw new Error('agent-device build failed. Check the build status before retrying.');
  }
  if (data?.stage !== 'built' || !data.artifactPath || !lstatSync(data.artifactPath).isFile()) {
    throw new Error('Expected a saved app. Build before connecting to a simulator.');
  }
  if (key) {
    try {
      if (canSave() && validArchive(data.artifactPath)) {
        rmSync(archive, { force: true });
        copyFileSync(data.artifactPath, archive);
        await cache.saveCache([archive], key);
      }
    } catch {
      info('Could not cache the app. The build is still available.');
    }
  }
  return { path: data.artifactPath, reused: false };
}
