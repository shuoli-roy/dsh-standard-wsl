# Standard mode (WSL native) — 2.4.0

An opt-in `standard-wsl` preset for **DSH `^0.4.0-rc.1` (verified on 0.4.0-rc.2) on Windows with WSL2**.
Model-facing bash, filesystem, search, Python, Node and dependency probes execute inside
Linux; Windows retains the UI, model connections, credentials, sessions and the manual GUI
terminal. No fallback to Windows tools is provided.

No credentials, profiles, distro images, Python/Node binaries or machine settings are
included, and no install scripts run.

## 2.4.0 — DSH 0.4.0-rc.2 client, Plugins settings and native GitHub updates

This release moves the package identity to **`dsh-standard-wsl`** (author `shuoli-roy`,
repository `https://github.com/shuoli-roy/dsh-standard-wsl.git`). It keeps the declared
compatibility range **DSH `^0.4.0-rc.1`** and is verified against **0.4.0-rc.2**. Every Host
row, the WSL providers and the `standard-wsl` preset are unchanged.

- **Package identity and names.** `package.json` is now `dsh-standard-wsl` at version
  `2.4.0`; every `cordis.patch.yml` row that named `dsh-standard-wsl-roy/...` now names
  `dsh-standard-wsl/...` (for example `dsh-standard-wsl/host-transport`,
  `dsh-standard-wsl/native/settings`). The top-level row ids `wsl-host-transport`,
  `wsl-policy-settings` and `preset-wsl-standard`, the `wsl-native-*` row ids, the preset
  id `standard-wsl`, the display name **Standard mode (WSL native)** and all row configs
  are unchanged. Existing profile overrides that still spell the old module path must
  update only the `name:` prefix; overrides keyed by row id remain valid. The new package
  does not mount both copies at once.
- **Browser client (`./client`).** The package now exports `./client` → `client.js` and
  declares `dsh.client` with `platform: "web"` and the rc.2 client packages
  `@deepseek-ai/dsh-api-remotes`, `@deepseek-ai/dsh-client-ui-plugin-manager`,
  `@deepseek-ai/dsh-client-ui-settings`, `@deepseek-ai/dsh-client-locale` and
  `@deepseek-ai/dsh-client-ui-slots` in `dsh.client.inject`. The module registers itself
  as `dsh-standard-wsl` through `window.__ModuleLoader__.load`, requires only `react` from
  the browser module table, and exports `inject = ['slots', 'locale']` at the top level.
  `remote`, `remote:pluginManager` and `configForms` are not top-level dependencies;
  optional UI services are reached through scoped `ctx.inject`, so a deployment missing
  one of them still loads the WSL preset and its Host rows.
- **Root package row for client discovery.** DSH's `client-modules` service discovers a
  bundle's browser half only from an active Loader row whose module name is the exact
  package name. The top-level row `wsl-standard` (`name: dsh-standard-wsl`) provides that
  root entry and runs this package's empty `apply()`; it keeps the existing subpath rows
  (`wsl-host-transport`, `wsl-policy-settings`) and all preset rows unchanged. The row id
  does not appear in any persisted WSL config or preset id.
- **Plugins settings page.** The existing Host row `wsl-policy-settings`
  (`WslPolicySettings`) keeps its schema, storage format, row id and config keys. The
  new client registers the **same React component** for:
  - `plugins.bundle.config` with key `dsh-standard-wsl`, and
  - `plugins.row.config` with key `dsh-standard-wsl#wsl-policy-settings` (the row's
    **Configure** page).

  The page obtains `form = scope.configForms.get('wsl-policy-settings')` inside
  `ctx.inject(['configForms', 'slots', 'locale'], ...)` and reads it with
  `useSyncExternalStore`. It edits:
  - `defaultMode`: a select with *Use preset default (unset)*, `workspace-write`,
    `read-only` and `danger-full-access`. Choosing the unset entry calls
    `form.unset('defaultMode')`; every other choice calls `form.set('defaultMode', value)`.
  - `windowsWritableRoots`: a textarea with one absolute path per line. Save parses the
    non-empty trimmed lines, validates that each is absolute, calls
    `form.unset('windowsWritableRoots')` for an empty list and otherwise
    `form.set('windowsWritableRoots', roots)`.

  Both sections show the current effective value and whether it comes from a user override
  or the preset/deployment default. The page shows dedicated loading and unavailable
  messages, disables controls while saving or when the Host is read-only (with the reason),
  reports Host refusals and transport errors as readable text, and compares the draft's
  revision with the live form snapshot: if another editor advances the revision while a
  root draft is dirty, Save is blocked until **Reset draft to effective values** loads the
  latest values. The controls also disable while a save is in flight. Text is available in
  English and Chinese; other locales fall back to English through the locale service.
  Styles use only theme CSS variables (`--dsw-alias-*`) and plain elements, with no
  external component packages.
- **Native GitHub update controls.** The client embeds the shared
  `github-updater.js` helper verbatim (minus its final ESM `export` line) and calls
  `createGithubUpdaterToolkit(React).installGithubUpdater(ctx, React, { packageName:
  'dsh-standard-wsl', repo: 'dsh-standard-wsl', repos: ['dsh-standard-wsl-roy'] })` inside
  a `try/catch`. The helper registers its action and panel through its own scoped
  `ctx.inject(['slots', 'locale', 'remote', 'remote:pluginManager'])`; they appear only
  for this package's bundle page. The old repository name is kept only as a
  source-recognition alias for copies originally installed from it. A failure in updater
  installation is logged and never blocks the settings page or the WSL Host rows; no
  GitHub request runs during plugin activation.
- **Checks.** `test/check.cjs` now asserts the 0.4.0-rc.2 target, 2.4.0 metadata, the new
  module prefix, the client manifest and static client expectations, and that the embedded
  helper equals `github-updater.js`. The new `test/client-check.cjs` loads the browser
  module, verifies its registration and React settings form against a fake form, and
  exercises the **real rc.2 `ConfigForms` implementation** from the installed client bundle
  with the real `WslPolicySettings` schema. `test/full-composition.cjs` now composes every
  Host row from an isolated temporary profile copy of this package, so it reads and writes
  no user profile. `test/runtime-check.cjs` still mounts the WSL providers and stock 0.4.0
  tools and loads the browser wrapper statically. See [Checks](#checks).
- **Historical 2.3.x notes.** The sections below for 2.3.1, 2.3.0 and earlier are retained
  as history. They document the rc.1 migration and earlier packages; the row ids, config
  keys and policy semantics they describe remain those of 2.4.0, while the package name
  and archive names are superseded by this section.

## 2.3.1 — Desktop package discovery

Desktop now resolves its own bundled SDK before searching ancestors of a profile script.
This keeps an older global DSH installation from shadowing the Desktop SDK when testing
the installed package. An explicit `DSH_WSL_HARNESS_ROOT` still takes precedence.

## 2.3.0 — DSH 0.4.0-rc.1 migration

- **Preset patch migrated to the 0.4.0 standard rows.** Removed
  `@deepseek-ai/dsh-workflow-ptc`, `@deepseek-ai/dsh-tool-workflow`, the disabled
  `@deepseek-ai/dsh-tool-ralph` and the `workflowEngine` isolate; DSH 0.3.0-rc.3 removed
  workflow, Ralph and their engine. Added `progress-updates` and `tool-cordis`;
  `skill-filesystem` now exposes the installation's bundled DSH skills (`dsh-doc`,
  `dsh-upgrade-plugin`); `subagent` enables `modelDiscovery`; `tool-subagent-control` is the
  stock package with `interrupt: false`. The plan-mode text and compaction rows follow the
  0.4.0 standard preset. The old `delegation` group and the disabled Codex/Claude Code rows
  are gone; their tool ids are flat like the stock preset.
- **The `bash` row is now the stock `@deepseek-ai/dsh-tool-bash`.** DSH 0.4.0's bash tool is
  a pure `ctx.shell` consumer; the WSL executor remains the isolated `shell` provider, so
  commands still run in the distro. This restores 0.4.0 foreground-job promotion
  (`JobRegistry.detach`), the current schema, and current sandbox-escalation wiring. The old
  fork (`wsl-native-bash-tool.js`, export `./native/bash-tool`) is kept only for existing
  row overrides and is no longer mounted.
- **The search row remains WSL-native.** The stock 0.4.0 `@deepseek-ai/dsh-tool-fs-search`
  resolves the packaged Windows `rg.exe` through `dsh-util-ripgrep` and compares host
  workdirs against Linux output. It cannot run through the WSL subprocess seam, so
  `wsl-native-search.js` (which resolves `rg` inside the distro through
  `ctx.subprocess.resolveExecutable`) remains the mounted `tool-fs-search` row.
- **`tool-document` is intentionally not mounted.** It runs the host's `office-kit`
  (Windows bundled LibreOffice), while this preset promises Linux-native Python/Node for
  project and Office code. `load_workspace_dependencies` returns the distro's verified
  Python with the Office packages; the `office` skill's Python guidance works, but
  `document_render`, `document_convert` and `document_recalculate` are not offered in this
  preset. See [Known limits](#known-limits).
- **Sandbox policy contract updated for 0.4.0.** `WslNativePolicy` now delegates
  `registerExecutionMode(token, mode)` and `registerWritableRoot(session, directory)` to
  the host policy, and honors an enclosing execution token's approved escalation before
  the preset default. Explicit `sandbox_permissions` retries for bash and for file tools
  go through `ctx.approval`; a rejected request stays denied and never widens.
- **0.4.0 shell environment paths are translated.** `dsh-shell-env` now publishes
  `DSH_PROFILE_DIR`, `DSH_INSTALL_DIR` and `DSH_NODE_EXECUTABLE` alongside `DSH_HOME`; the
  WSL launcher maps all of them to `/mnt/<drive>/...` before the Linux command runs.
- **Checks added.** `test/check.cjs` validates the YAML, every row's installed package and
  `Config` schema, 0.4.0 standard-preset parity, removed-package references and these docs.
  `test/runtime-check.cjs` mounts the real WSL policy/shell/fs/subprocess providers with
  the stock 0.4.0 `dsh-tool-bash`, `dsh-tool-fs` and the WSL search row in a Cordis
  harness, and executes a bash call, a file write with denial and approved escalation,
  glob/grep against a stub ripgrep, and the env translation. `test/full-composition.cjs`
  boots the real Cordis `Loader`, the real profile package resolution and the real
  agent-preset registry to mount **every** row of the installed bundle: all 37 rows active
  (two intentionally disabled), 29 tools including `cordis_inspect`, the `!!js`
  `customSkillDirs` resolved and both bundled skills discovered, six commands, and no
  leaked services. Only the Windows→WSL process spawn, the in-distro Python helper and
  non-focus host services are stubbed. See [Checks](#checks).

## 2.2.3 — file-tool policy fix

- **Fixed `write`/`edit`/`apply_patch` failing with
  `Cannot read properties of undefined (reading 'mode')`.** Root cause: the
  WSL filesystem did not declare a Cordis dependency on the preset's
  `sandboxPolicy`. `@deepseek-ai/dsh-tool-fs` samples `ctx.fs.sandboxMode` once
  when it builds its escalation controller, so the filesystem could activate
  before the policy service. The sample was then `undefined`, the controller
  passed no policy to mutations, the filesystem fell back to the deployment
  default workspace and denied the operation, and the tool layer's denial
  mapper dereferenced the missing policy as `.mode`. `WslFileSystem` now
  explicitly injects `sandboxPolicy`, so the policy is already active when the
  tool layer samples the capability.
- **Verified through the real tool pipeline (2.2.3 era).** The original Windows
  integration script was not part of the installed 2.2.3 archive and is not in this
  package. The 2.3.0 successor harness is `test/runtime-check.cjs`; a live end-to-end
  run against a real distro is still a manual local check (see [Checks](#checks)).

## 2.2.2 — skipped-probe wording and example version

- **A skipped probe no longer claims it created files.** `/wsl-doctor --probe` under
  `danger-full-access` or `read-only` prints
  `Write probe not run: no files were created or changed.` The previous shared
  "disposable files were created" sentence is now used only for an actual probe run, and
  it says "may have been created" so a failure before the first write cannot be
  overstated.
- **The packaged example header names 2.2.2.** The writable-root example remains in
  `package.json#files`, the source checkout and the final archive.

## 2.2.1 — probe truthfulness, report sections and settings dependency

- **`--probe` no longer claims the run was read-only.** Probe output now states that disposable
  files were created, and only claims "temporary files were removed" when a recorded cleanup
  check succeeded. A cleanup failure is shown in both the text (`cleanup FAILED`; temporary
  files may remain) and the JSON `writeProbe.cleanup`/checks result, and makes the probe fail.
  Plain `/wsl-doctor` and `/wsl-doctor --check` still print the true read-only statement.
- **Startup report sections are unique.** Additional writable roots and their effective-bind
  verification now live in a distinct `Grants` section after `Confinement`; the renderer also
  guards against a future out-of-order duplicate heading. No check information is removed.
- **`/wsl-doctor` advertises `--probe`.** The registered hint is
  `[--json] [--check] [--probe]`, and the description says it is an explicit one-shot write
  probe that cleans up its temporary files.
- **Policy settings are read lazily.** `WslNativePolicy` re-reads the live
  `wslPolicySettings` service on every `resolve()`/`defaultMode` access, so a service that
  appears or changes after activation is not silently ignored. The nested
  `wsl-native-policy` config remains the fallback when the host row is absent.

## 2.2.0 — boundary, examples and acceptance fixes

- **Corrected writable-root examples.** The documented profile grant now names the real
  Windows DSH profile (`C:\Users\<windows-user>\.dsh\profiles\desktop\node_modules`) or
  its equivalent `/mnt/c/...` spelling. A `\\wsl.localhost\<distro>\home\...` path is
  documented as a Linux-HOME directory only; it is not the Windows profile. The example is
  also a first-class file of the source and of the package (`examples/*.yml`).
- **System roots cannot be workspaces under `workspace-write`.** `/etc`, `/usr`, `/bin`,
  `/sbin`, `/lib*`, `/boot`, `/var/lib`, `/opt`, `/run` and the pseudo-filesystems are
  refused by the profile builder, by the in-distro workspace preflight (realpath, so a
  symlink to `/etc` cannot bypass it) and by the in-namespace verifier; the file tools apply
  the same rule. `/home/...`, `/mnt/c/...` and `/tmp/...` projects remain valid. Read-only
  sessions do not bind a workspace, so those system paths stay readable there by decision.
- **Capability and active confinement are reported separately.** `Sandbox capability` is the
  bubblewrap availability/probe; `Confinement` reports the mode actually in force for the
  session (`none` under `danger-full-access`, otherwise `read-only` or `workspace-write`).
  A passing capability probe is never presented as proof that the session is confined.
- **New `/wsl-path` command.** Converts an absolute Linux path to Windows/UNC
  (`/mnt/c/...` ↔ `C:\...`, Linux HOME ↔ `\\wsl.localhost\<distro>\...`) and back;
  ambiguous or unrepresentable paths fail instead of guessing. It never changes the session
  header or working directory.
- **New `/wsl-doctor` command.** Read-only diagnostics with `--json` and `--check`: distro,
  user, HOME, cwd, native tools and versions, Office package imports, resolved policy,
  additional writable roots, active confinement and bidirectional path mapping. It reuses
  the `/wsl-environment` report logic and prints manual install commands only; it never runs
  sudo, installs or downloads.
- **Native WSL GUI terminal entry: blocked on the host API, not faked.** See
  [Native WSL GUI terminal entry](#native-wsl-gui-terminal-entry-blocked-on-host-api).

## 2.1.0 — file-policy grants, path canonicalization, boundary clarity

- **Non-empty `additionalWritableRoots` now works under `workspace-write`.** The preset
  translates a Linux path, a Windows drive path (`C:\...` → `/mnt/c/...`) or this distro's
  UNC path, and enforces it in BOTH places a write can happen: the model shell (an extra
  bubblewrap `--bind` plus an in-namespace verifier) and the harness file tools (an
  in-distro policy fence that re-resolves the target and every root at publication).
  Grants are physical-directory validated inside the distro: missing paths, non-directories,
  symlink aliases, protected roots and malformed entries are rejected with a precise error.
  They grant nothing under `read-only` or `danger-full-access`. A malformed grant is never
  dropped, widened or retried through another transport. The same fence covers the
  enabled `apply_patch` update/delete/move operations, which execute in Linux.
- **Safe defaults.** The preset's deployment default is `workspace-write`, configured by the
  `wsl-native-policy` row (`defaultMode`). An explicit session permission
  (`sandbox/mode`) still wins and is never rewritten by this preset; a per-call approved
  escalation outranks both. `danger-full-access` is never a default, and when a session has
  explicitly selected it the startup report says so.
- **Model-visible path canonicalization.** The model sees the Linux spelling of the working
  directory and tool paths. A host session header may still record the Windows/UNC spelling;
  that spelling is shown for diagnosis only and is never presented as a Windows execution
  environment. Existing session headers, persisted directory events and workspaces are not
  silently migrated.
- **Two terminal worlds are stated explicitly.** The model shell is Linux; the user's GUI
  manual terminal remains the stock Windows terminal and is unchanged. Prompts, startup
  diagnostics and docs say this; the GUI terminal behavior is not rerouted.
- **Toolchain diagnostics instead of README archaeology.** The startup report now includes
  read-only tool versions, the detected distro package manager, missing native tools and
  manual install commands. Nothing is installed, escalated with sudo or downloaded
  automatically; the commands are for the user to review and run.

## Install / upgrade

The package repository is `https://github.com/shuoli-roy/dsh-standard-wsl.git`. For a Git
installation, use a spec pinned to a full commit from that repository in **Plugins → Add
plugin**; the Windows Git credential helper must have read access when the repository is
private. Alternatively, install the current `dsh-standard-wsl-2.4.0.tgz` from the
repository's release with an authorized GitHub account, or from this checkout run
`npm pack --ignore-scripts --pack-destination release`, and add the archive using its
absolute path:

```powershell
dsh plugin --profile desktop add 'C:\path\to\dsh-standard-wsl-2.4.0.tgz'
```

The shipped bundle is plain JavaScript and has no install scripts. `client.js` is committed
and shipped; it is rebuilt from `src/client.template.js` plus the shared
`github-updater.js` with `npm run build:client` (needs only Node), so installing from the
archive needs no build step. This package ships only the files listed in `package.json#files`;
the separate Desktop installer kit (`Install-WSL.ps1`, `install-desktop.ps1`,
`Installation.txt`) is not part of it. Use Plugin Manager or the CLI above, and keep the
previous `.tgz` yourself for rollback.

If your profile still lists the previous package name, remove that old bundle in **Plugins**
and install `dsh-standard-wsl`; the two package identities are not mounted side by side. The
updater helper recognizes Git copies installed from the previous repository name as a
legacy alias, but the installed package name should be `dsh-standard-wsl` to receive
updates.

### Updating

- **Git installations** pinned to a full commit of `shuoli-roy/dsh-standard-wsl` show the
  native update action/panel on this bundle's page under **Plugins**. The helper checks the
  repository's published Git tags and asks DSH's plugin manager to update to the newest
  stable tag by its full commit. It never deletes or copies package files itself.
- **Tarball or other installations** update manually with the next release archive
  (`dsh-standard-wsl-2.4.0.tgz` for this release) through Plugin Manager or the CLI above.
  The panel explains when one-click updates are unavailable and offers the release download
  link.
- No GitHub request is made during activation; the panel/action performs its check only when
  used, and failures are reported in the panel without affecting the WSL Host rows or the
  policy settings page.

A replacement package may require a full DSH restart to load fresh JavaScript. Follow the
manager's `application` / `nextStep`; do not infer success from a saved package version.
New independent sessions receive the new preset revision; existing in-memory sessions keep
their prior revision until restart.

Select **Standard mode (WSL native)** explicitly. The bundle neither selects it globally nor
changes the standard Windows preset. Select an existing Linux workspace through
`\\wsl.localhost\<distro>\<Linux-path>` in the workspace picker. Explicit Windows projects
remain supported through `/mnt/<drive>/...` with a 9p/drvfs warning rather than automatic
migration.

## Narrow Windows writable grants (examples, not defaults)

`workspace-write` covers the selected workspace plus the distro's `/tmp`. Additional roots
are empty by default. To develop DSH plugins, native helpers or Windows-side stores, grant
only the exact directory you reviewed:

```yaml
# profile cordis.patch.yml — TOP-LEVEL row, overridable by id.
# The preset's internal `wsl-native-policy` row is nested in the preset
# declaration and cannot be targeted by a profile patch.
# Cordis config replacement replaces the WHOLE config object; keep both fields.
- id: wsl-policy-settings
  name: dsh-standard-wsl/native/settings
  config:
    defaultMode: workspace-write
    windowsWritableRoots:
      # The real Windows DSH profile's node_modules:
      - 'C:\Users\<windows-user>\.dsh\profiles\desktop\node_modules'
      # The same directory written as its Linux mount:
      - '/mnt/c/Users/<windows-user>/.dsh/profiles/desktop/node_modules'
      # A Windows-local plugin package store (mapped through /mnt/c):
      - 'C:\Users\<windows-user>\AppData\Local\DSH-plugins-latest'
      # The native pet helper's %APPDATA% directory:
      - 'C:\Users\<windows-user>\AppData\Roaming\dsh-ui-enhancement-pet'
```

For automated or per-machine setups, the launch environment also supplies
`DSH_WSL_DEFAULT_MODE` and `DSH_WSL_WRITABLE_ROOTS` (JSON array or `;`-separated
absolute paths). Environment values are used only when the row leaves the field
unset.

The same example ships in the package at
`examples/narrow-writable-roots.cordis.patch.yml`.

Windows DSH Desktop profiles live under `C:\Users\<windows-user>\.dsh\profiles\...`, which
Linux sees as `/mnt/c/Users/<windows-user>/.dsh/profiles/...`. A
`\\wsl.localhost\<distro>\home\<linux-user>\...` spelling names a directory in the Linux
HOME only; it does not name the Windows DSH profile and must not be used for it.

These paths are examples only: confirm the owner, content and lifetime on your machine.
Do not grant `C:\`, a drive root, `%USERPROFILE%`, the distro root, `/usr`, `/etc` or another
distro's UNC path. The following are refused by the preset: relative paths, drive-relative
paths (`C:foo`), `..` components, duplicate separators, network shares other than the WSL
UNC namespaces, symlinked grant aliases, missing paths, non-directories, and protected
system/pseudo-filesystem/ephemeral roots.

Rules enforced on every use:

- the grant must be an existing directory whose `realpath` equals its configured spelling
  (use the physical path, not a symlink alias);
- shell and file tools validate independently; neither can bypass the other;
- a write outside every granted root is denied with `FS_SANDBOX_DENIED` (file tools) or the
  bwrap read-only error plus `[sandbox: file access denied under workspace-write mode]`
  (shell), and is never retried with wider permissions;
- the workspace root is the session's immutable original cwd; `cd` changes execution
  directory, not the permission boundary.

## File-policy precedence

1. A per-call approved escalation (for example `sandbox_permissions`) — highest.
2. The session's explicit `sandbox/mode` event set by the user's permission selection.
3. The top-level `wsl-policy-settings` row's `defaultMode` (or `DSH_WSL_DEFAULT_MODE`
   when that field is unset) — lowest; default `workspace-write`.

The preset's nested `wsl-native-policy` row is only the fallback when the host-level
settings service is absent; a profile patch cannot target that nested row. The host
deployment's `sandboxPolicy.mode` is not used as the WSL world's default; this preset owns
its deployment default. The preset never rewrites a session's explicit choice.
When the resolved mode is `danger-full-access`, the startup report and `/wsl-environment`
state that no Linux confinement is active and that this was an explicit session choice.

## Path boundary

- Model-facing working directory and tool arguments use Linux spelling. The model prompt's
  `working-directory` line is rewritten to the Linux path for the model only; the session
  header, persisted `working-directory/change` events, the host UI display and the original
  workspace are untouched.
- A host header such as `\\wsl.localhost\Ubuntu\home\me\project` is diagnosis only. A
  Windows workspace selected in the GUI maps to `/mnt/<drive>/...` for explicit
  compatibility; those mounts are Windows-backed storage, not ext4.
- Grants and workspace roots are canonicalized inside the distro. A symlink inside a
  writable root that points outside it cannot escape the fence.

## Commands

- `/wsl-path <path>` — print the Linux and Windows/UNC spellings of one absolute path.
  `/mnt/c/Users/me/x` becomes `C:\Users\me\x`; `/home/me/x` becomes
  `\\wsl.localhost\<distro>\home\me\x`; Windows and UNC inputs print the Linux form.
  Relative, other-distro, network-style and backslash-containing Linux names fail clearly.
- `/wsl-doctor [--json] [--check] [--probe]` — environment doctor, reusing
  `/wsl-environment`. Default output is read-only and reports distro, user/HOME/cwd, tools,
  Office imports, policy and extra roots, active confinement and path-mapping capability.
  `--json` selects a stable machine-readable object, `--check` states read-only intent.
  `--probe` is an explicit, one-shot disposable write probe: it writes, patches, moves and
  deletes temporary files through the same `ctx.fs`/`ctx.shell` services the tools use,
  checks that an unconfigured `/mnt/c` write is refused, and reports every result including
  cleanup. If cleanup fails, both text and JSON say so and the probe fails; temporary files
  may remain. Missing tools show manual commands; nothing is installed. Plain `/wsl-doctor`
  and `--check` never write.
- `/wsl-environment` — the existing startup report, now with separate
  `Sandbox capability` and `Confinement` sections.

## Checks

The package includes four checks. They read the running DSH Desktop
installation's package sources, browser client bundles and YAML parser through its Electron
runtime, so run them where DSH Desktop (0.4.0-rc.2) is installed. `node test/check.cjs`
re-executes the installed Electron as Node automatically when `DSH_NODE_EXECUTABLE` names
it; `DSH_INSTALL_DIR` may be set when a check runs outside a DSH session:

```powershell
node test/check.cjs            # YAML, rows, Config schemas, client static checks, docs
node test/runtime-check.cjs    # Cordis harness: WSL providers + stock 0.4.0 tools + client wrapper
node test/client-check.cjs     # browser module, React settings form, real rc.2 ConfigForms
node test/full-composition.cjs # real Loader + real preset registry + every WSL row in a temp profile
```

`npm test` runs all four; `npm run test:client` runs only the browser checks, `npm run
test:compose` runs only the full-composition check, and `npm run check` runs only the static
suite. `npm run build:client` regenerates `client.js` from `src/client.template.js` and the
root `github-updater.js`.

`test/check.cjs` parses `cordis.patch.yml` with the `!!js` tag, asserts the stable ids and
rows, resolves every `@deepseek-ai/*` row against the installed packages, validates each
row's `Config`, compares the result with the installed 0.4.0 `standard` preset, and scans
for removed workflow/Ralph/tool-executor packages.

`test/runtime-check.cjs` mounts `WslNativePolicy`, `WslBashExecutor`, `WslFileSystem`,
`WslNativeSubprocess`, `dsh-tool-bash`, `dsh-tool-fs` and `wsl-native-search` in a Cordis
harness. It executes a `bash` call (including a relative workdir and an approved/rejected
`sandbox_permissions` retry), a file `write` (success, workspace-write denial with the
escalation hint, and an approved danger-full-access write), and `glob`/`grep` against a
stub ripgrep. Only the Windows→WSL process spawn and the in-distro Python helper are
stubbed; path translation, policy resolution, tool registration and error mapping are the
real code. It also loads the browser wrapper with a fake `window.__ModuleLoader__` to assert
its module id, `react`-only factory require and top-level `inject = ['slots', 'locale']`;
the full DOM/behavior checks live in `test/client-check.cjs`.

`test/client-check.cjs` verifies the shipped `client.js` without a browser process. It loads
the module through `window.__ModuleLoader__`, checks the `inject`/`apply` exports and locale
dictionary, applies it to a fake Cordis-like context with fake slots and a fake form, and
renders the settings component in jsdom + React to exercise loading/unavailable/read-only
states, mode save/unset, Host-refusal and transport-error messages, saving-state disabling,
root parsing/validation, save/unset, concurrent-revision conflict blocking and bilingual
copy. It also loads the **real installed rc.2 `@deepseek-ai/dsh-client-ui-settings` client
bundle** (`lib/client.js`) with the real `Context`/`Service`, a real serialized
`WslPolicySettings.Config`, and a fake settings Remote plus a minimal snapshot-store shim;
it then calls the actual `ConfigForms` service, gets `wsl-policy-settings`, and verifies
`set`/`unset` writes, revisions, Host value folding and error isolation. React, ReactDOM
and jsdom are test-only dependencies resolved from the workspace's sibling test folders
(`../ui-enhancement/tools/test-deps`, `../relay/node_modules`), or from directories listed
in `DSH_WSL_TEST_DEPS` (use the platform path separator to list several). If they are absent
the DOM portion prints an explicit skip while the structural checks still run. No profile,
network or browser is touched.

`test/full-composition.cjs` is the end-to-end composition check. It boots the **real Cordis
`Loader`**, creates an isolated temporary profile under the OS temp directory, copies this
package into that profile's `node_modules`, and loads it through DSH's **real profile
loader**, compatibility check and profile package-resolution interception. It mounts the
real `AgentPresetRegistry` and `@deepseek-ai/dsh-agent-preset` declaration, then composes
every row from that bundle copy's own `baseUrl`. It verifies that all 37 declared rows are
present and active (only the two disabled plugin rows are inactive), that the roster reports
no broken/pending row, that 29 tools register (including `cordis_inspect` from the real
`dsh-cordis-host-runner`), that `skill-filesystem` receives the `!!js`-evaluated
`customSkillDirs` and actually discovers `dsh-doc` and `dsh-upgrade-plugin`, that the three
WSL commands register, and that the composition audit reports no leaked services. It never
reads or writes the user's installed profile and removes its temporary directory on exit.

The 2.4.0 checkout passed all four checks in this workspace against DSH Desktop
`0.4.0-rc.2`: 17 static, 13 runtime, 12 client and 7 full-composition cases. These are
automated checks. No live profile installation and no real browser window were driven by
them; verify the Plugins page, row Configure page and update control manually in a profile
before treating the UI as user-accepted.

A full live run against a real WSL distro is a manual acceptance check in a new session:
call `/wsl-environment`, `/wsl-doctor --json`, the `bash` tool, a file `write`, and
`glob`/`grep`. The historical Windows integration script (`test/integration/tool-fs.ps1`)
was not part of the installed 2.2.3 archive and is not shipped here.

## Two terminal worlds

| Surface | Backend | Changed by this preset? |
|---|---|---|
| Model `bash` tool, files, search, Python, Node | WSL2 Linux (bubblewrap for confined modes) | Yes — this is the preset's purpose |
| User's GUI manual terminal | Stock Windows terminal/shell | **No** — unchanged |
| Historical terminal-adapter row | Not mounted | No |

Do not describe GUI terminal output or processes as Linux. To run an interactive Linux
shell as the user, start `wsl.exe` in Windows yourself; the preset does not reroute the GUI
terminal. Model commands for the user must go through the `bash` tool.

### Native WSL GUI terminal entry (blocked on host API)

2.3.0 re-checked the 0.4.0-rc.1 terminal surface instead of adding a fake button:

- `@deepseek-ai/dsh-api-terminal-controller` resolves a Session's execution world with
  `agent.ctx.get('subprocess')`, `agent.ctx.get('sandboxPolicy')` and
  `agent.ctx.get('workingDirectory')`.
- In 0.4.0 `agent.ctx` is minted by the Host `agent-loop` from its own context
  (`createScope(loopCtx, agent)`); the preset registry only binds the agent's event-scope
  parent. It does not inherit this preset's `isolate` realm, so ordinary Context lookup
  through `agent.ctx` still selects the Host Windows providers, not the WSL providers.
- The Web sidebar client has one terminal controller/`webTerminals` provider and no public
  "add another labeled terminal provider" slot. Replacing the controller row removes the
  package's client half (the failure mode already documented for the historical adapter).

Required host API for a safe entry: a per-Session execution-provider hook in the terminal
controller (resolve `subprocess`/`sandboxPolicy` through `agentPresets.serviceFor(agent, …)`)
and a client terminal-provider/slot that can add a terminal clearly labeled **WSL/Linux**
while leaving the stock Windows terminal as the default. Until then the supported
alternatives are `wsl.exe` in Windows and the model `bash` tool. Do not add
`@deepseek-ai/dsh-terminal` to this preset expecting a GUI entry: it is a model-facing
persistent terminal family, not the sidebar user terminal.

## Portable configuration

The registered default WSL distro and its default Linux user/HOME are detected with a
bounded, read-only Python query. The default directory is the actual HOME plus
`/.dsh/workspaces`. Existing explicitly supplied plugin configuration wins; environment
values supply shared defaults. Set these in the **DSH host's launch environment**, then
restart DSH:

| Variable | Meaning / default |
|---|---|
| `DSH_WSL_DISTRO` | Distro name; otherwise registered WSL default |
| `DSH_WSL_USER` | Linux username; otherwise distro default user |
| `DSH_WSL_HOME` | Absolute Linux HOME; otherwise passwd entry |
| `DSH_WSL_WORKDIR` | Absolute native default workspace; otherwise HOME/.dsh/workspaces |
| `DSH_WSL_EXE` | wsl.exe; otherwise SystemRoot/System32/wsl.exe |
| `DSH_WSL_WORKER` | Optional explicit absolute Linux worker path; otherwise the packaged worker |
| `DSH_WSL_DEFAULT_MODE` | Policy default when the `wsl-policy-settings` row leaves it unset; otherwise `workspace-write` |
| `DSH_WSL_WRITABLE_ROOTS` | Additional writable roots as a JSON string array or `;`-separated absolute paths; used only when the row leaves roots unset |
| `DSH_WSL_PYTHON` | Native Python with Office packages; otherwise HOME/.local/share/dsh/wsl-native/python/bin/python |
| `DSH_WSL_NODE`, `DSH_WSL_NPM` | Native executables; discovery prefers managed runtime executables, then `/usr/bin` |
| `DSH_WSL_PNPM` | pnpm JS script; otherwise HOME/.local/share/dsh/wsl-native/node/node_modules/pnpm/bin/pnpm.cjs |

Per-row `distro`, `defaultWorkdir`, subprocess `user/home/workerPath/wslPath`, filesystem
`user/home/cwd/wslPath` and dependency paths are preserved. For a coherent multi-row
selection prefer the shared environment variables over editing only one row. Cordis config
overrides replace the whole object/list: preserve all existing fields when editing.

## Toolchain setup and upgrade (manual, explicit)

The startup report and `/wsl-environment` show a read-only diagnostic:

- versions of `bash`, `git`, `rg`, `python`, `node`, `pnpm` and `bubblewrap`;
- the detected package manager (`apt`, `dnf`, `pacman`, `zypper`, `apk`);
- missing native tools and manual commands, printed but never executed;
- `load_workspace_dependencies` for verified Python/Node/pnpm paths and Office packages.

Typical Ubuntu/Debian first-time setup — review and run yourself, in the distro:

```bash
sudo apt-get update
sudo apt-get install -y python3 python3-venv git ripgrep bubblewrap nodejs npm
runtime="$HOME/.local/share/dsh/wsl-native"
python3 -m venv "$runtime/python"
"$runtime/python/bin/python" -m pip install numpy pandas python-docx python-pptx openpyxl Pillow lxml XlsxWriter
mkdir -p "$runtime/node"
npm install --prefix "$runtime/node" pnpm
mkdir -p "$HOME/.dsh/workspaces"
```

The preset never runs sudo, installs a system package, downloads a runtime, executes
Corepack/pnpm activation, or copies another user's runtime. Missing confinement
(`bubblewrap`) fails closed; a missing native tool is reported rather than replaced by a
Windows executable. Upgrade tools with the distro's own package manager and the managed
runtime with the commands above; restart DSH afterwards.

## New-machine prerequisites (summary)

Install WSL2 with a non-root default user, provision native tools as above, and use a
supported native Node release if the distro's is too old for pnpm. Kernel/user-namespace or
distro AppArmor restrictions on bubblewrap must be diagnosed by the user, not bypassed by
this bundle.

## Safety / compatibility

- Existing selected directories are never silently repointed. The original project remains
  the sandbox permission root even after a `cd`.
- The stock `dsh-tool-bash` row runs over the WSL `shell` seam and retains environment
  scrubbing, cancellation, foreground/background jobs (including 0.4.0 attached-job
  promotion), bounded output and Linux process-group cleanup. Deliberately daemonized
  processes outside that group are outside its cleanup guarantee.
- File writes retain realpath/version/atomic-publication checks. A `read-only` denial is not
  retried through another transport.
- Confined bash masks Windows interop; an explicit unconfined Windows invocation remains
  possible only outside confinement. The bundle does not inject Windows tools into the
  model PATH.
- Stock GUI manual terminals remain Windows-backed; the historical terminal adapter is not
  mounted.
- No unrelated host services, model routes or credentials are modified.
- The optional `./future-session-default` export path is retained, but its reviewed
  session-controller seam predates 0.4.0 (the controller no longer exposes `inspect`); its
  `apply` refuses the current 0.4.0 host rather than installing a half-compatible router. Do not mount
  it. The same applies to the reference-only `wsl-native-terminal.js` adapter, pinned to
  `dsh-api-terminal-controller@0.2.0-rc.2`.
- Legacy `./legacy-shell`, `./legacy-fs` and `./legacy-harness` export paths are retained
  for old row overrides. They build on pre-0.4.0 internal base-class methods and are not
  used by the mounted preset; do not mount them on 0.4.0.
- The original SVG icon, the eight-language inventory metadata (`locale/*.json`) and the
  localized detail documents (`docs/DETAIL*.md`) are included. The settings page itself is
  English/Chinese with English fallback for other locales.

## Known limits

- Standard `/mnt/<lowercase drive>` WSL automount is assumed; a custom automount root needs
  explicit Linux paths.
- A workspace on drvfs/9p is supported with a warning, not migrated; ext4 is recommended.
- Additional writable roots are physical-directory grants: a path renamed or replaced after
  validation causes the next operation to fail closed, not to widen.
- The GUI sidebar terminal remains the Host Windows terminal for this preset; a native
  WSL GUI entry is blocked on the missing host extension point described above.
- `document_render`, `document_convert` and `document_recalculate` are not available: the
  host `tool-document` row would run the Windows bundled `office-kit`, so this preset
  intentionally leaves it unmounted. The host `office` skill is still visible and its
  Python guidance applies; use `load_workspace_dependencies` for the distro's Python and
  Office packages.
- `glob`/`grep` use the WSL-native search row, not the 0.4.0 stock
  `dsh-tool-fs-search`, because the stock row launches the Windows packaged `rg.exe`.
  Search therefore has no remote-execution-host support; it runs on the local distro only.
- The old `wsl-native-bash-tool.js` fork remains as an export for old overrides and does
  not implement 0.4.0's attached-job `detach` promotion. New rows must use the mounted
  stock `@deepseek-ai/dsh-tool-bash`.
- `danger-full-access` is unconfined by definition; when a session explicitly selects it,
  this preset cannot and does not narrow it — the startup report warns instead.

## Credits and attribution

- The WSL Standard preset, its WSL-native providers and this documentation are maintained
  by `shuoli-roy`, the package author.
- The shared plugin update helper (`github-updater.js`, and its verbatim embedded copy in
  `client.js`) is adapted from the update-state classification and version-comparison ideas
  in DS Harness Remote 0.7.0 (MIT, Copyright (c) liguobao). The helper's original adapter
  notice is retained at the top of both copies. The helper delegates the actual
  remove/install/restore steps to DSH's own plugin manager.
- DSH and its client/host packages belong to their respective upstream projects and remain
  under their own licenses. No other third-party source is vendored in this package.
