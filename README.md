# t3code-dio

**t3code-dio** adds **Dio Mode** and **Persian typography** for [T3 Code](https://github.com/pingdotgg/t3code), the desktop app for coding agents. Dio Mode hides intermediate tool steps, collapses long replies you have read, and tracks unread replies per thread. Persian typography uses Vazirmatn for mixed Persian and English text. Both run through T3 Code Desktop's **Custom Frontend** setting.

![Stock T3 Code and t3code-dio showing the same bilingual thread](docs/media/before-after.png)

![Dio Mode menu open from the T3 Code thread header](docs/media/settings-popover.png)

Screenshots of T3 Code Nightly `0.1.16-nightly.20261209.5954` with a made-up sample thread. Top: stock T3 Code. Bottom and menu: t3code-dio.

## Features

- **Dio Mode** keeps approval requests visible while hiding intermediate work in the main timeline. It preserves T3 Code's built-in long-prompt folding. Open **Dio Mode** in the thread header to choose what to hide, dim or collapse. Choose **Unread** to jump to the next unread reply or **Mark all read** to clear the count. Press <kbd>Alt</kbd>+<kbd>W</kbd> to show or hide work rows.
- **Persian Typography** uses Vazirmatn for Persian characters and keeps your selected font for Latin text. It sets direction for paragraphs, lists and the composer and keeps code and terminal content left to right. Toggle it in **Dio Mode** without reloading.
- **Chrome and Edge** can use Dio Mode on the local T3 Code web client via the optional extension.

## Install on Windows

Use a version of T3 Code Desktop that supports custom frontends. The build was checked with T3 Code Nightly `0.1.16-nightly.20261209.5954`.

1. Quit T3 Code Desktop so the installer can save your settings.
2. Open PowerShell in this repository and run the installer to trust and use Dio's local files.

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\windows\install.ps1
   ```

3. Reopen T3 Code, open a thread and look for **Dio Mode** in the header.

Keep this folder in place so the Windows watcher can rebuild Dio when T3 Code updates. Use `-NoAutoSync` for a one-time build or `-SkipDesktopConfig` to build without turning Dio on.

t3code-dio replaces the deprecated `t3code-persian-typography` and `t3code-focus-extension` projects. The Windows installer turns off the old Persian typography task that edited T3 Code's files and saves a backup of the task.

When an update rebuilds an active frontend, the T3 Code window reloads once. Running threads keep working.

## Install on macOS and Linux

Use Node.js 22 or newer. Point the builder at the `server.asar` in your T3 Code app and choose a separate folder for Dio's files.

```sh
node tools/build-frontend.mjs build \
  --asar "/path/to/T3 Code/resources/server.asar" \
  --state-dir "$HOME/t3code-dio-frontend"
```

On macOS, the archive is typically at `/Applications/T3 Code.app/Contents/Resources/server.asar`.

In T3 Code, choose **View > Use Custom Frontend…**, select the `frontend` folder inside the state folder, and choose **Trust and Use**. To uninstall, choose **View > Restore Bundled Frontend**, then run `node tools/build-frontend.mjs uninstall --state-dir <state-dir> --purge` with the same state folder. The command removes Dio's files and keeps unrelated files in that folder.

## Install the browser extension

If you already use `t3code-focus-extension`, disable or remove the old unpacked extension before loading `dist/chrome`. This prevents duplicate **Dio Mode** buttons and conflicting rail cards.

1. Run `npm run build:chrome`.
2. Open `chrome://extensions` or `edge://extensions` and turn on **Developer mode**.
3. Select **Load unpacked** and choose `dist/chrome`. Open the T3 Code web client on `localhost:3773` or `127.0.0.1:3773`.

The extension includes Dio Mode and its Persian interface font. Full Persian message typography is part of the desktop overlay.

## Check or uninstall on Windows

Run `powershell -ExecutionPolicy Bypass -File .\windows\doctor.ps1` to check the source archive, built frontend, watcher and desktop activation.

To uninstall on Windows, quit T3 Code Desktop and run `powershell -ExecutionPolicy Bypass -File .\windows\uninstall.ps1`. Reopen T3 Code to use its standard interface. The uninstaller keeps logs and backups by default. Add `-Purge` to remove them too.

If another custom frontend is configured, the installer prints the settings file path. To use Dio instead, quit T3 Code, remove the `customFrontend` entry from that file, then run `install.ps1` again.

## How it works

The builder opens `server.asar` read-only, extracts the web client and adds the Dio Mode and typography assets in a staging directory. It validates the staged frontend and promotes it by directory rename, with the previous build available for rollback. T3 Code runs the overlay through its own Custom Frontend setting. The installed archive, desktop executable and server code stay intact.

The runtimes live in `runtime/`, the extractor and builder in `tools/`, the extension in `browser/`, and Windows installation and update scripts in `windows/`. The desktop build stores feature switches in `config.json` in the state folder. The running renderer keeps Dio Mode options and per-thread read state in local browser storage. The extension uses Chrome extension storage. The added code sends no telemetry.

## Licenses

The project uses the [MIT License](LICENSE). The included Vazirmatn font uses the [SIL Open Font License 1.1](runtime/fonts/OFL.txt).
