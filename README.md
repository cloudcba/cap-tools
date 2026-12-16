# Cap Tools

**English** · [简体中文](README.zh-CN.md)

Cap Tools is a local desktop workbench for turning scripts into tools people can use and agents can call. It runs on Windows and macOS, and each plugin can ship its own interface, runtime code, and input and output contracts without changing the host app.

- **Use tools from a desktop interface.** Built-in examples include spreadsheet cleanup, batch file renaming, a commerce dashboard, and a product artwork studio.
- **Call eligible tools from a local CLI.** Codex and other agents can discover commands, inspect their input schemas, validate requests, and read results. Routine plugin runs do not require a model.
- **Build and share plugins.** Start from a UI-only or UI + CLI template. Preview and test changes in the workshop, then export a plugin ZIP or publish it locally after review.
- **Run repeatable work on a schedule.** Run a reviewed script or plugin command on demand or schedule it using five-field cron. Task proposals are reviewed in the desktop app.

## Run from source

Requires **Node.js 22.13+** and npm. Python-based plugins such as the Excel cleaner require **Python 3.10+**.

```sh
git clone https://github.com/cloudcba/cap-tools.git
cd cap-tools
npm ci
npm start
```

This repository currently publishes source code. To build an installer on the target platform, run `npm run pack:mac` or `npm run pack:win`. See the [installer guide](docs/installers.md) for platform-specific details.

## Try a plugin

In **Plugin Management**, import the [JSON Formatter](examples/json-formatter/README.md) from the `examples/json-formatter` directory. It runs locally and gives you a small example of a plugin with its own page.

To scaffold your own UI + CLI plugin:

```sh
npm run scaffold:plugin -- ./my-tool local.my-tool "My Tool" --template cli
```

Open the new folder in the desktop app or follow the [plugin quickstart](docs/plugin-quickstart.md), which covers validation, ZIP packaging, and fixture tests.

## Documentation

Most detailed guides are currently written in Simplified Chinese.

| Topic | Guide |
| --- | --- |
| Build your first plugin | [Plugin quickstart](docs/plugin-quickstart.md) |
| Integrate a plugin page with the host | [Plugin SDK v1](docs/plugin-sdk-v1.md) |
| Connect Codex or another local agent | [Agent CLI](docs/agent-tools.md) |
| Run scripts and schedule tasks | [Script tasks](docs/script-schedules.md) |
| Understand the host and runtime | [Architecture](docs/architecture.md) |
| Read the full project overview and version notes | [简体中文 README](README.zh-CN.md) |

## Safety and license

Only install plugins from sources you trust. Plugin scripts can run with your local account's permissions; they are not a security sandbox for untrusted code. The CLI connects locally and does not expose a network port.

Original project code is licensed under [MIT](LICENSE). Bundled dependencies retain their own licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).
