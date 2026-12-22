<p align="center">
  <img src="ui/icon.svg" alt="3P" width="72" height="72">
</p>

<h1 align="center">3P Claude Desktop for Magpie</h1>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="https://usemagpie.ai/p/github/khiqwq/magpie-claude-3p">View in Magpie</a> ·
  <a href="https://github.com/khiqwq/magpie-claude-3p/releases/latest">Download source</a> ·
  <a href="LICENSE">MIT</a>
</p>

Build a separate desktop app from your existing Claude Desktop installation. Use Magpie’s **3P Claude Desktop** agent to choose models for the local build. **3P** means [third-party inference](https://claude.com/docs/third-party/claude-desktop/configuration).

> This is an independent, source-only project. It does not provide a desktop binary, accounts, models, subscriptions, credentials or service entitlements. The new launcher and the official app’s 3P mode share a data directory. They are not separate user profiles.

## Requirements

- Magpie, Node.js 24+ and npm on the PATH available to Magpie. Allow at least 2 GiB of free space for the build.
- An official Claude Desktop installation with a local, unmanaged 3P configuration. To use the plugin’s model list, point the official 3P configuration at the same local Magpie HTTP loopback gateway.
- **Windows 11 x64**: the registered MSIX, Windows PowerShell, .NET Framework and system curl. A clean build and local startup were verified with Claude Desktop `19.39161.4`.
- **Windows ARM64**: archive checks only. **macOS Intel / Apple Silicon**: simulated build tests only. Neither has been verified end to end on hardware. Linux, managed deployments, remote bootstrap profiles and self-hosted session hosts are unsupported.

## Install and launch

1. Open [the plugin page](https://usemagpie.ai/p/github/khiqwq/magpie-claude-3p) in Magpie. If Discover does not list it, paste the identifier below into the **install field at the bottom of Plugins → Discover**, not the search box. Check the repository before installing.

   ```text
   github:khiqwq/magpie-claude-3p
   ```

   Prefer a pinned version? Download the `-source.zip` asset from [Releases](https://github.com/khiqwq/magpie-claude-3p/releases/latest), extract it to a private writable folder and add the folder containing `package.json` to Magpie. Use only one installation method. Back up your settings before an update that replaces the plugin directory.

2. Enable the plugin. Select the **3P Claude Desktop** agent in Magpie, not the built-in **Claude Desktop** agent. Choose the models you want to use and connect it.
3. Open the plugin page and select **从原版构建 → 开始本机构建**. Installing the plugin does not build the app. The build downloads locked npm dependencies and, on Windows, a verified Electron release.
4. Save your work and quit the official app and any previous builds using **File → Exit** or **⌘Q**. Select **打开 3P Claude Desktop**. On Windows, the launcher is `Claude-3P.exe` in the plugin root, not the executable inside a versioned directory.

The agent row reports saved configuration, not live traffic. Check the **3P Claude Desktop** route in Magpie after actual use. If models change, quit and reopen the local app. If the official app changes, **rebuild** first.

## What changes

- **Code** reads back the effective context window from the local engine on startup, resume and model changes. User settings, project limits, policies and native model ceilings still apply.
- **Usage** appears only on a fresh local Code welcome page. The card uses native aggregate stats, not a new transcript index. Choose a date range or view the model breakdown. The heatmap shows daily message counts.
- **Language**: choose Simplified or Traditional Chinese in **Language → Choose your language**. Coverage varies by installation. Optional model translation sends selected UI strings through your gateway and may incur charges.
- **Privacy**: the management service listens on loopback only. Windows dictation uses local speech recognition. Desktop tools still require permission. Sharing local Code entries with a signed-in profile is optional and off by default; pairing inspects local session history to verify ownership.

## Help and licensing

The [user guide](docs/guide.md), [troubleshooting guide](docs/troubleshooting.md), [changelog](CHANGELOG.md) and [contributing guide](CONTRIBUTING.md) are in Chinese. [Report an issue](https://github.com/khiqwq/magpie-claude-3p/issues) with redacted steps and version numbers. Do not upload credentials, profiles, transcripts or generated applications.

The [MIT License](LICENSE) applies to the project’s own code and documentation. It does not license Claude Desktop, Claude Code, trademarks or third-party assets. See [third-party notices](NOTICE.md). Only build where permitted, do not redistribute generated applications, and do not bypass OS protections. Not affiliated with Anthropic or Magpie.
