# Setup agent-device

Install the [agent-device CLI](https://github.com/callstack/agent-device) for the rest of a GitHub Actions job. The runner needs Node.js 22.12 or newer and npm on PATH. Use `actions/setup-node` first if needed.

### Without a key

Use simulators available on the runner.

```yaml
steps:
  - uses: callstack/agent-device-action@v1
  - run: agent-device --version
```

### With [DeviceRouter](https://router.agent-device.dev)

```yaml
steps:
  - uses: callstack/agent-device-action@v1
    with:
      device-router-key: ${{ secrets.DEVICE_ROUTER_KEY }}
  - run: agent-device connect cloud --platform ios --max-minutes 10 --no-login > /dev/null
```

`connect` can print a link to the live device. The example discards that output because logs of public repositories are public.

### Inputs and output

| Input | Description |
| --- | --- |
| `version` | `latest` (default) or an exact CLI version such as `0.22.19`. |
| `device-router-key` | Optional API key. The action masks it and exports `AGENT_DEVICE_CLOUD_API_KEY` to subsequent steps. |

The `version` output is the exact installed CLI version. To pin both the action and CLI, replace `@v1` with a full commit SHA and set `version`. The CLI manages its own plugins.

### Cleanup

Each job gets a private `AGENT_DEVICE_STATE_DIR`. After the job, including failure or cancellation, the action releases every session in that directory, including named sessions, and stops its daemon. Versions before 0.22.20 release only the job’s own session (job-level `AGENT_DEVICE_SESSION` or `default`). Cleanup retries once if release fails or is still pending. Cleanup errors produce warnings and leave the job result unchanged.

Keep `--max-minutes` on every booking. If the runner dies or release fails, billing can continue until that limit.
