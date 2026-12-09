# Working on t3code-dio

- Put shared reading controls in `runtime/focus/` and desktop typography in `runtime/typography/`. Keep the shared font declaration in `runtime/fonts/vazirmatn.css`. The Chrome build rewrites its font URL for the extension.
- Stamp the desktop typography script with `data-t3dio-typography-only="true"` when building with `--no-focus` so stored Dio Mode settings cannot disable standalone typography.
- Keep the extractor and frontend builder in `tools/`, Manifest V3 packaging in `browser/`, and install, update, health check and uninstall scripts in `windows/`.
- Open upstream archives read-only. Validate the extracted client and stage the entire overlay before promoting it. Keep the prior frontend available for rollback.
- Check `.t3dio-owner.json` before rotating or removing Dio frontend directories. Use `.t3dio-stage-*` for staging.
- Preserve the main timeline boundary and visible approval controls. Keep both Dio UI markers on injected controls so typography leaves them alone. Keep the desktop runtime asset paths under `/t3dio/` and the extension manifest limited to the supported loopback hosts.
- Run `npm test` and `npm run build:chrome`. On Windows, also run `powershell -NoProfile -ExecutionPolicy Bypass -File tests/windows/windows.e2e.ps1` with an isolated temp directory.
- Keep generated outputs in `dist/` or `.agent-work/`. Use synthetic content for screenshots and fixtures, and keep personal paths, private network addresses and credentials out of tracked files and packages.
