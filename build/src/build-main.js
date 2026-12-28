import * as cache from '@actions/cache';
import * as core from '@actions/core';
import { build, options } from './build.js';

try {
  const inputs = options(core);
  for (const name of inputs.names) {
    if (process.env[name]) core.setSecret(process.env[name]);
  }
  const result = await build(inputs, cache, core.info);
  core.setOutput('app-path', result.path);
  core.setOutput('reused', result.reused);
} catch (error) {
  core.setFailed(error.code ? 'Check the app directory and build artifact.' : error.message);
}
