# agent-device for GitHub Actions

Run your mobile app on an iOS simulator or Android emulator in every pull request, from a regular Linux runner.

It's for mobile teams, and their coding agents, who want to see a change working in the app before they merge it. With this action, a GitHub Actions job can:

- **Use a device.** Open your app, tap through it and take screenshots with [agent-device](https://github.com/callstack/agent-device).
- **Build your iOS app** without a Mac runner.
- **Clean up after itself.** Cloud devices are released when the job ends, also when it fails or is cancelled.

Cloud devices and iOS builds come from [DeviceRouter](https://router.agent-device.dev). You can also use the action [without DeviceRouter](#use-it-without-devicerouter), with a simulator you start yourself.

## Quick start

This workflow builds an iOS app, opens it on a simulator and saves a screenshot.

You need a [DeviceRouter](https://router.agent-device.dev) key, saved as a repository secret named `DEVICE_ROUTER_KEY`. DeviceRouter provides the devices and build machines, and charges for the time you use. iOS builds work for accounts with builds enabled.

The example is for an app at the repository root that uses npm. If yours is different, change the `npm ci` step.

```yaml
name: Check the app
on: pull_request

jobs:
  ios:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with:
          node-version: 24
      - run: npm ci

      # Install agent-device
      - uses: callstack/agent-device-action@v1
        with:
          device-router-key: ${{ secrets.DEVICE_ROUTER_KEY }}

      # Build the app
      - uses: callstack/agent-device-action/build@v1
        id: app
        with:
          max-usd: '2.00'

      # Open it on a simulator and take a screenshot
      - run: |
          agent-device connect cloud --platform ios --max-minutes 10 --no-login > /dev/null
          agent-device install "${{ steps.app.outputs.app-path }}" --platform ios
          agent-device open com.example.shop
          agent-device screenshot home.png
      - uses: actions/upload-artifact@v6
        with:
          name: screenshot
          path: home.png
```

Replace `com.example.shop` with your app's bundle ID. See the [agent-device commands](https://agent-device.dev/docs/commands) for everything else you can do on the device.

`connect` prints a link that shows the live device. `> /dev/null` keeps it out of your logs.

## Use it without DeviceRouter

Leave out `device-router-key`, and the action installs agent-device for the devices your job provides, such as a simulator you start on a macOS runner:

```yaml
- uses: callstack/agent-device-action@v1
- run: agent-device --version
```

Start the simulator before you run agent-device commands. A simulator's first start on GitHub's macOS runners can take several minutes.

## What's included

There are two actions. Use the first one in every job, and add the second when you need an iOS build.

### `callstack/agent-device-action`

Installs agent-device and releases the job's devices at the end. Needs Node.js 22.12 or newer.

| Input | Required | What it does |
| --- | --- | --- |
| `device-router-key` | No | Your DeviceRouter key, for cloud devices and builds. Leave it out if your job provides its own device. |
| `version` | No | The agent-device version, such as `0.22.20`. Default: `latest`. |

| Output | What you get |
| --- | --- |
| `version` | The version that was installed. |

### `callstack/agent-device-action/build`

Sends your code to a cloud Mac and builds an iOS simulator app.

| Input | Required | What it does |
| --- | --- | --- |
| `max-usd` | Yes | The most one build may cost, in USD. |
| `xcode` | No | The Xcode version to build with. Use `'27'` for the newest 27 on the machine, or `'27.1'` for an exact version. |
| `configuration` | No | `debug` or `release`. React Native and Expo apps default to `release`, other apps to `debug`. |
| `scheme` | No | The Xcode scheme to build. Set it if your project has more than one, or to [skip builds](#skip-builds-you-dont-need). |
| `working-directory` | No | The folder of your app. Default: the repository root. |
| `env` | No | Names of [environment variables](#pass-secrets-to-a-build) your build needs, one per line. |

| Output | What you get |
| --- | --- |
| `app-path` | The path of the built app, ready for `agent-device install`. |
| `reused` | `true` if an earlier build was used, otherwise `false`. |

## Skip builds you don't need

Set `configuration: debug` and a `scheme`. If nothing native changed since an earlier build, you get that app back in seconds, at no cost:

```yaml
- uses: callstack/agent-device-action/build@v1
  with:
    max-usd: '2.00'
    configuration: debug
    scheme: Shop
```

- If you set `xcode`, reuse needs an exact version such as `'27.1'`.
- This works for React Native and Expo apps with `rock` or `@expo/fingerprint` installed.
- A debug React Native app loads its JavaScript from Metro, so Metro has to run in your job.
- Saved apps are kept in your repository's GitHub cache. Anyone who can open a pull request, also from a fork, can read them.

## Pass secrets to a build

List the names in the `env` input, and set the values on the step:

```yaml
- uses: callstack/agent-device-action/build@v1
  with:
    max-usd: '2.00'
    env: |
      SENTRY_AUTH_TOKEN
  env:
    SENTRY_AUTH_TOKEN: ${{ secrets.SENTRY_AUTH_TOKEN }}
```

The app is then built every time, because a changed value could change the app. Don't print secrets in your build scripts.

## Good to know

- **Always set `--max-minutes`.** If GitHub's runner dies, nothing can release the device, and you pay until that limit.
- **Build before you connect to a device.** The build step stops if one is already connected.
- **Pull requests from forks can't use your key.** GitHub doesn't share secrets with them, so the job fails there.
- **If your app closes as soon as it opens,** it may be too old for the newest Xcode. Update it or set `xcode: '26'`.
- **"Could not confirm that the session was released"** means a device may still be running. Check your [DeviceRouter dashboard](https://router.agent-device.dev).
