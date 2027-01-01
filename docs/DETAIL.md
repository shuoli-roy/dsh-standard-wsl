# Standard mode (WSL native) — 2.4.0

Author: shuoli-roy · Repository: https://github.com/shuoli-roy/dsh-standard-wsl

Standard mode (WSL native) is an opt-in `standard-wsl` agent preset for DSH on Windows with WSL2. Model-facing Bash, files, search, Python and Node run inside Linux; Windows keeps the UI, model connections, credentials, sessions and the manual terminal. No fallback to Windows tools is provided, and the bundle installs no credentials, distro images or runtimes.

## Installation

1. Open the left sidebar **Plugins → Add plugin**.
2. Recommended: install the Git address pinned to a full 40-character commit:
   `git+https://github.com/shuoli-roy/dsh-standard-wsl.git#<完整40位提交>`
   The repository's Releases pages provide the address with the actual full commit SHA.
3. Or download the `.tgz` from **Releases** and add it through the same entry. Git copies support one-click updates from the plugin page; `.tgz` and Release copies must be updated manually.

Requires Windows with WSL2 and an installed Linux distribution with a non-root default user. After installing, start a **new** session and explicitly select **Standard mode (WSL native)**; the bundle neither selects it globally nor changes the standard Windows preset. Choose an existing Linux workspace through `\\wsl.localhost\<distro>\<Linux path>` in the workspace picker. Windows projects remain usable through `/mnt/<drive>/...`, with a drvfs/9p warning and lower performance; ext4 is recommended.

Before removing the old `dsh-standard-wsl-roy` (2.3.1) package, finish active work and back up your profile and previous archive. Do not mount both packages at once. Row ids, the preset id `standard-wsl` and config keys stay the same, but module names changed from `dsh-standard-wsl-roy/...` to `dsh-standard-wsl/...`. Existing profile overrides that spell the old module path must update the `name:` prefix; overrides keyed by row id remain valid. For hand-edited profile patches, this is not a verified automatic migration.

## Settings and policy

Open **Plugins → Standard mode (WSL native)** in the left sidebar and open its Settings page. The plugin page provides **WSL policy settings** and the update panel. The policy editor changes the `wsl-policy-settings` row:

- **defaultMode** — `workspace-write` (default), `read-only`, `danger-full-access`, or the unset "Use preset default" value. It has the lowest precedence: a per-call approved escalation outranks the session's explicit `sandbox/mode`, which outranks `defaultMode`.
- **windowsWritableRoots** — additional writable directories, one absolute path per line, such as a reviewed Windows profile `node_modules` directory or a Linux `/home/...` directory. Empty means none. Paths are validated inside the distro; symlink aliases, missing paths, malformed entries and protected system or temporary roots are rejected. Writes outside the workspace, `/tmp` and granted roots are denied and are not retried with wider permissions.

The Settings page shows effective values and whether they come from a user override or the preset default; it reports read-only deployments, rejected writes and revision conflicts. A session that explicitly selects `danger-full-access` is unconfined and is not narrowed by the preset; the startup report warns instead. `DSH_WSL_DEFAULT_MODE` and `DSH_WSL_WRITABLE_ROOTS` are launch-environment fallbacks when the row leaves the fields unset. Editing a profile patch replaces the whole config object, so keep both fields if you choose that route.

## Features and boundaries

- Bash, filesystem tools, WSL-native search, Python, Node and dependency probes execute inside the selected WSL2 distribution. The stock `dsh-tool-bash` runs over the WSL shell seam; search stays WSL-native because the stock search row launches Windows `rg.exe`.
- Windows retains the UI, model connections, credentials, sessions and the **manual GUI terminal**. The sidebar terminal is still the stock Windows terminal; use `wsl.exe` yourself for an interactive Linux shell. `document_render`, `document_convert` and `document_recalculate` are intentionally unavailable because the host Office tool runs Windows LibreOffice; `load_workspace_dependencies` returns the distro's Python and Office packages.
- Commands: `/wsl-environment` reports the startup environment, `/wsl-path <path>` converts Linux and Windows/UNC spellings, and `/wsl-doctor` gives read-only diagnostics. `--probe` is an explicit one-shot disposable write test that cleans up and reports failures. Toolchain setup is manual: the bundle never runs sudo, installs system packages or downloads runtimes. Missing `bubblewrap` fails closed in confined modes.
- Safety: selected directories are never silently repointed; the original workspace remains the permission root after `cd`; file writes keep realpath, version and atomic-publication checks; confined Bash masks Windows interop. No unrelated host services, model routes or credentials are modified.
- For file links opened on Windows: WSL sessions can use the **WSL file links** switch in DSH UI Enhancement (Windows Desktop only, on by default, Ubuntu default). It maps only file-link preview/open in WSL sessions and is not a security sandbox; reopen old failed preview tabs.

## Updates

The plugin page reads this repository's GitHub tags and shows the current version and latest release. **Check again** refreshes the check. When a newer release exists and DSH reports that this copy came from the expected Git repository, **Update to vX** appears. DSH's native plugin manager briefly disables the plugin, removes the old copy, installs the commit-pinned Git spec and restores the previous version if installation fails. A replacement package may require a full DSH restart; follow the manager's restart prompt. New sessions receive the new preset revision while existing in-memory sessions keep their prior revision until restart.

Check results are cached for about an hour. Network or GitHub API rate-limit errors appear in the panel without affecting the WSL Host rows or policy settings. For `.tgz` and Release copies, download the new archive from **Releases** and replace the bundle through DSH's plugin manager. Do not hand-edit the profile, delete installed modules or infer success from a saved package version alone; after upgrading, run `/wsl-environment` and `/wsl-doctor` in a new session and confirm the intended policy.

## Attribution

Author: shuoli-roy. The WSL Standard preset, WSL-native providers and this documentation are maintained by the author. DSH and its client/host packages belong to their respective upstream projects under their own licenses. Update-state classification and version comparison are adapted from DS Harness Remote 0.7.0 (MIT, Copyright (c) liguobao); the helper delegates removal, installation and restoration to DSH's plugin manager.
