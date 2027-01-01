# Migration notes — 2.4.0

2.4.0 is the DSH **0.4.0-rc.2** client release of the WSL Standard bundle. The preset rows,
WSL-native providers, policy semantics, `/wsl-*` commands, `DSH_WSL_*` variables and row ids
remain those documented for 2.3.1. The changes are the package identity, the supported DSH
range, and a new browser client for Plugins-page policy settings and native GitHub updates.
The 2.3.1 and 2.3.0 sections below are retained as history for upgrades from older copies.

## 2.4.0 changes at a glance

- **Package identity.** The npm package is `dsh-standard-wsl` at version `2.4.0`, author
  `shuoli-roy`, repository `https://github.com/shuoli-roy/dsh-standard-wsl.git` (previously
  `dsh-standard-wsl-roy` at 2.3.1). Every `cordis.patch.yml` row module name now uses the
  `dsh-standard-wsl/...` prefix: `dsh-standard-wsl/host-transport`,
  `dsh-standard-wsl/native/settings`, and the nested `dsh-standard-wsl/native/{policy,boundary,subprocess,shell,fs,search,startup,dependencies}`.
  The top-level row ids `wsl-host-transport`, `wsl-policy-settings` and
  `preset-wsl-standard`, the `wsl-native-*` row ids, the preset id `standard-wsl`, the
  display name **Standard mode (WSL native)**, the nested `wsl-native-policy` fallback and
  all config keys/storage are unchanged. The optional `generationModule` metadata in the
  unmounted `wsl-future-session-default.js` export now also names
  `dsh-standard-wsl/native/subprocess`.
- **DSH target.** `engines.dsh` and the `@deepseek-ai/dsh` peer remain `^0.4.0-rc.1`; this
  release is verified against the running `0.4.0-rc.2` installation. The 2.3.0 line below
  targeted `0.4.0-rc.1`; the Host modules themselves are unchanged by this release.
- **Browser client.** New `./client` export → `client.js`, with `dsh.client` =
  `{ platform: 'web', inject: [@deepseek-ai/dsh-api-remotes, @deepseek-ai/dsh-client-ui-plugin-manager, @deepseek-ai/dsh-client-ui-settings, @deepseek-ai/dsh-client-locale, @deepseek-ai/dsh-client-ui-slots] }`.
  The client module path in `window.__ModuleLoader__.load` is `dsh-standard-wsl`; it
  requires only `react` from the module table and exports `inject = ['slots', 'locale']`.
  `remote`, `remote:pluginManager` and `configForms` are deliberately not top-level
  dependencies, so a deployment without them still loads the WSL Host rows and the client
  shell; optional surfaces use scoped `ctx.inject`.
- **Plugins settings page.** The client registers the same React settings component in
  `plugins.bundle.config` (key `dsh-standard-wsl`) and `plugins.row.config` (key
  `dsh-standard-wsl#wsl-policy-settings`). Inside
  `ctx.inject(['configForms', 'slots', 'locale'], ...)` it reads
  `scope.configForms.get('wsl-policy-settings')` and subscribes with
  `useSyncExternalStore` (stable wrappers keep the real form controller's `this` binding).
  - `defaultMode` select: *Use preset default (unset)* calls `form.unset('defaultMode')`;
    `workspace-write`, `read-only` and `danger-full-access` call `form.set('defaultMode', value)`.
  - `windowsWritableRoots` textarea: non-empty trimmed lines must be absolute paths; an
    empty list calls `form.unset('windowsWritableRoots')`, otherwise
    `form.set('windowsWritableRoots', roots)`.
  - The page shows loading, unavailable, read-only and saving states (controls disabled
    where required), current effective values plus user/default origin, Host-refusal and
    transport-error text, and revision conflict blocking for a dirty roots draft with a
    **Reset draft to effective values** action. It is English/Chinese with English fallback
    for other locales and uses only theme CSS variables and plain HTML controls.
  - No Host schema, row id, config key or storage format changed. The existing
    `WslPolicySettings` class remains `wsl-policy-settings`'s Host service.
- **Native GitHub updates.** `client.js` embeds the shared `github-updater.js` helper
  verbatim (minus the final ESM export) and calls
  `createGithubUpdaterToolkit(React).installGithubUpdater(ctx, React, { packageName: 'dsh-standard-wsl', repo: 'dsh-standard-wsl', repos: ['dsh-standard-wsl-roy'] })`
  inside `try/catch`. The helper's `plugins.detail.actions` (id
  `dsh-standard-wsl-github-update-action`) and `plugins.bundle.settings` (id
  `dsh-standard-wsl-github-update-panel`) entries are scoped to this package. The legacy
  repository name only supports recognizing a copy originally installed from the previous
  GitHub repository; the new install source is
  `https://github.com/shuoli-roy/dsh-standard-wsl`. Installation failure of the updater is
  isolated from both the Host preset and the settings page. No GitHub request happens at
  activation.
- **Tests.** `test/check.cjs` covers 0.4.0-rc.2/2.4.0 metadata, the client manifest and
  static source expectations, embedded-helper equality and the new module names.
  `test/client-check.cjs` is new: it loads the browser module, checks registration and the
  React form with a fake form, and mounts the real installed rc.2 `ConfigForms` service
  (real production client bundle, real `Context`/`Service`, real serialized
  `WslPolicySettings.Config`) against a fake settings Remote. `test/runtime-check.cjs` keeps
  the WSL provider/tool tests and checks the browser wrapper statically.
  `test/full-composition.cjs` now creates an isolated temporary profile listing a copy of
  this checkout and runs the real profile loader/resolution against it; it no longer reads
  or writes the installed user profile. The tests do **not** install into a live profile or
  open a browser; live Plugins-page rendering and update clicks remain a manual profile
  acceptance step.

## 2.4.0 upgrade from 2.3.1

1. Keep the previous archive (`dsh-standard-wsl-roy-2.3.1.tgz`) for rollback and update the
   running DSH installation to `0.4.0-rc.2`.
2. The package name changed. In **Plugins**, remove the old `dsh-standard-wsl-roy` bundle
   first, then install `dsh-standard-wsl-2.4.0.tgz` with Plugin Manager / `install_bundle`
   or the CLI command in the README. Do not list both packages at once.
3. If a profile `cordis.patch.yml` override names a module path starting with
   `dsh-standard-wsl-roy/`, change that `name:` to the matching `dsh-standard-wsl/...` path.
   Overrides addressed only by row id (`wsl-policy-settings`, `wsl-host-transport`, ...)
   keep working unchanged; their config schema, storage and keys did not change.
4. Restart DSH and start a new session so the new preset revision is composed. Then open
   **Plugins → Standard (WSL native)** and the `wsl-policy-settings` row's **Configure**
   page to verify the policy form. The update action/panel appears on the same bundle page
   for Git-installed copies pinned to a full commit of `shuoli-roy/dsh-standard-wsl`.
5. Run `npm test` from the checkout (or the four commands in the README) against DSH
   Desktop 0.4.0-rc.2, and perform the live WSL checks in the README on a machine with a
   real distro.

## Historical 2.3.1 notes

The 2.3.x material below documents the `0.4.0-rc.1` migration and the previous package
identity. Its row ids, config keys, policy rules and provider details remain valid for
2.4.0; only the package name (`dsh-standard-wsl`), release version and archive name are
superseded. The declared DSH range remains `^0.4.0-rc.1`; 2.4.0 is verified on `0.4.0-rc.2`.

2.3.1 prefers Desktop's own bundled SDK over a stale CLI found above a profile script,
including when running `node test/full-composition.cjs` from the installed package.
No preset ID, policy, credentials or user configuration changes are needed.

2.3.0 migrates the WSL native preset from the DSH `0.2.2-rc.5` era to **DSH
`0.4.0-rc.1`**. It is a runtime migration, not only an `engines.dsh` bump: the preset rows,
the bash tool, sandbox/approval wiring, the shell environment and the docs all follow the
current 0.4.0 contracts. Read this before installing over 2.2.3.

## 2.3.0 changes at a glance

- **Preset rows follow the 0.4.0 standard preset.** Removed `@deepseek-ai/dsh-workflow-ptc`,
  `@deepseek-ai/dsh-tool-workflow`, the disabled `@deepseek-ai/dsh-tool-ralph`, the
  `delegation` group with its `workflowEngine` isolate, and the disabled Codex/Claude Code
  subagent rows (DSH 0.3.0-rc.3 removed workflow/Ralph). Added `progress-updates` and
  `tool-cordis`; `subagent` enables `modelDiscovery`; `skill-filesystem` lists the
  installation's bundled `dsh-doc`/`dsh-upgrade-plugin` skills; `tool-subagent-control` is
  the stock package with `interrupt: false`. Plan-mode text and compaction rows match the
  installed 0.4.0 standard preset.
- **`tool-bash` is now `@deepseek-ai/dsh-tool-bash`.** The 0.4.0 tool is a pure consumer of
  `ctx.shell`; the WSL `wsl-bash` executor stays the isolated `shell` provider inside
  `wsl-native-execution`. Commands still run in the distro, and the tool now gets 0.4.0's
  attached-job/`detach` foreground promotion and current schema. The old fork at
  `./native/bash-tool` is retained as a legacy export but no longer mounted.
- **Search stays WSL-native.** The stock 0.4.0 `dsh-tool-fs-search` launches the Windows
  packaged `rg.exe` (resolved by `dsh-util-ripgrep`) through `ctx.subprocess` and compares
  host workdirs with Linux output. It cannot run on the WSL subprocess seam, so
  `wsl-native-search.js` remains the `tool-fs-search` row; it resolves `rg` inside the
  distro with `ctx.subprocess.resolveExecutable`.
- **`tool-document` stays unmounted.** It would run the host `office-kit` (Windows bundled
  LibreOffice), contradicting this preset's Linux-native Python/Node guarantee. Use
  `load_workspace_dependencies` for the distro Python with Office packages.
- **`SandboxPolicyService` contract completed.** `WslNativePolicy` now implements
  `registerExecutionMode(token, mode)` and `registerWritableRoot(session, directory)` by
  delegating to the host policy, honors a parent execution token's escalation in
  `resolve()`, and keeps `defaultMode`, `workspaceRoot`, `overrideOf()` and `resolve()`.
  Explicit `sandbox_permissions` retries in stock bash and file tools work through
  `ctx.approval`; rejected requests never widen.
- **0.4.0 `DSH_*` path variables translated.** `DSH_PROFILE_DIR`, `DSH_INSTALL_DIR` and
  `DSH_NODE_EXECUTABLE` were added to the shell environment; `localizeDshPaths()` now maps
  them (and the retained `DSH_SESSION_JSONL`) to `/mnt/<drive>/...`.
- **Verification added.** `test/check.cjs` and `test/runtime-check.cjs` validate rows,
  Config schemas, standard-preset parity, and the real stock bash/fs tools over the WSL
  providers. `test/full-composition.cjs` boots the real Cordis `Loader`, the real profile
  package resolution interception and the real agent-preset registry against the installed
  profile+bundle, and composes every WSL row: all 37 rows mounted (two intentionally
  disabled), 29 tools including `cordis_inspect` from the real `dsh-cordis-host-runner`,
  the `!!js` `customSkillDirs` resolving to the installed `dsh-agent-preset/skills`
  directory with `dsh-doc` and `dsh-upgrade-plugin` discovered, six commands, and no
  leaked services. It reads the DSH profile but never writes it, and skips clearly when no
  installed profile/bundle is present. These replace the documentation pointer to the old
  Windows integration script, which was not included in the installed 2.2.3 archive.

## 2.3.0 row and API mapping

### Preset rows

| Row id | Before 2.3.0 | 2.3.0 |
|---|---|---|
| `persona`, `agent-instructions`, `time-context`, `tool-jobs`, `tool-schedule`, `skill-filesystem`, `tool-skill`, `command-goal`, `tool-goal`, `planning`/`plan-mode`, `compaction`/`compaction-basic`, `command-compact`, `tool-result-pruner`, `tool-ask-user`, `tool-todo`, `tool-web`, `present` | 2.2.3 rows | kept; `plan-mode.section` uses the 0.4.0 standard text |
| `progress-updates` | absent | added (`@deepseek-ai/dsh-progress-updates`) |
| `wsl-native-execution` group | isolates `subprocess`, `shell`, `fs`, `sandboxPolicy` | same group and isolates |
| `wsl-native-policy`, `wsl-native-boundary`, `wsl-native-subprocess`, `wsl-bash`, `wsl-filesystem`, `wsl-native-startup`, `workspace-dependencies` | WSL-native rows | kept; providers updated for 0.4.0 contracts |
| `tool-bash` | `dsh-standard-wsl-roy/native/bash-tool` (fork of old tool-bash) | `@deepseek-ai/dsh-tool-bash` |
| `tool-fs` | `@deepseek-ai/dsh-tool-fs` with `applyPatch: true` | same (`workingDirectory` injection is provided at host plane) |
| `tool-fs-search` | `dsh-standard-wsl-roy/native/search` | kept; stock row cannot run on the WSL seam |
| `delegation` group, `tool-subagent-codex`, `tool-subagent-claude-code`, `workflow-ptc`, `tool-workflow`, `tool-ralph` | present (the last four disabled except the workflow rows) | removed; `workflowEngine` isolate removed |
| `tool-subagent-control` | `dsh-standard-wsl-roy/subagent-control` wrapper | `@deepseek-ai/dsh-tool-subagent-control`, `interrupt: false` |
| `tool-subagent` | `provider: spawn`, `toolName: subagent`, `modelSelection: true` | adds `modelDiscovery: true` |
| `tool-subagent-fork` | `provider: fork`, `toolName: subagent_fork` | unchanged |
| `tool-cordis` | absent | added (`@deepseek-ai/dsh-tool-cordis`) |
| `tool-document` | absent | intentionally absent; see above |

The top-level rows `wsl-host-transport`, `wsl-policy-settings` and `preset-wsl-standard`,
the preset id `standard-wsl`, the `wsl-policy-settings` config keys
(`defaultMode`/`windowsWritableRoots`), the nested `wsl-native-policy` fallback keys, all
`package.json` export paths, the `/wsl-environment`, `/wsl-path` and `/wsl-doctor`
commands, and the `DSH_WSL_*` environment variables are unchanged.

### Host API mapping

- **Shell seam.** `WslBashExecutor` still extends `@deepseek-ai/dsh-bash-local`'s
  `LocalBashExecutor`; the 0.4.0 base's `resolve()`, `executeArgv()` and volatile Config
  work with the override. `onProcessDone(proc, stderr, providerRejected, providerError?)`
  gained a fourth argument, which the override does not need. `WslBashExecutor.resolve()`
  still translates `workdir` and `sandboxPolicy.workspaceRoot` from host/UNC/drive spelling
  to Linux before execution. The host `shellEnv` and `workingDirectory` services stay on
  the host plane and are inherited by the preset; `jobs` and `approval` are read through
  `ctx.get`/injection by the stock bash tool.
- **Filesystem seam.** `WslFileSystem` implements every current `FileSystem` abstract
  member (`resolve`, `stat`, `lstat`, `readText`, `streamText`, `readBytes`,
  `readByteRange`, `listDir`, `writeText`, `editText`, `patchText`, `deleteFile`,
  `moveFile`, `processPath`, `processPathFromHostPath`, `fileUrl`, `contains`). The Python
  helper already returns current outcome shapes (`write` operation, `sourceBefore`,
  `sourceDeleted`, `sourceFailure`), so `dsh-tool-fs` write/edit/apply_patch and
  `read_image` continue to work. The current tool injects `workingDirectory`; relative
  paths resolve against the host cwd and are translated inside the provider.
- **Subprocess seam.** `WslNativeSubprocess` still implements the current
  `SubprocessRuntime` (`spawn`, `spawnTerminal`, `resolveExecutable`,
  `terminalEnvironment`, plus the startup plugin's `environmentReport`). The worker
  protocol and handle shapes are unchanged. `localizeDshPaths()` now translates the
  additional 0.4.0 path variables.
- **Sandbox policy.** The wrapper delegates `registerExecutionMode` and
  `registerWritableRoot` to the host `SandboxPolicyService`, and carries a parent token's
  approved mode into the WSL policy only when supplying `parent` changed the host answer.
  This keeps the preset's `workspace-write` default from being replaced by the host
  deployment default. `resolve()` still returns Linux `workspaceRoot` and translated
  `additionalWritableRoots`; `overrideOf()` still reads the session's explicit mode.
- **System prompt.** `system-prompt/assemble` still receives `assembly`, `AssembleContext`
  (`agent`, `scope`, `signal`) and `next`; the WSL boundary still rewrites the
  `working-directory:current` context to the Linux spelling after the host's
  `working-directory-context` listener. The startup report still uses the
  `wsl-native-environment` context and `agent/pre-step`, `agent/created` and
  `agent-preset/selected` events.
- **Commands and agents.** `ctx.commands.register/execute`, `ctx.agents.get/list`, event
  option objects (`{ prepend: true }`, `{ global: true }`) and `ctx.effect` are unchanged
  in 0.4.0. The `wsl-list-agents.js` wrapper is no longer mounted; the stock
  `dsh-tool-subagent-control` registers `list_agents`, `wait_agent`, `send_message` itself.

## 2.2.3 changes at a glance

This release turns the WSL native preset from "runs" into a bounded product surface. It
changes defaults and adds configuration; read the relevant section before upgrading.

- Fixed `write`/`edit`/`apply_patch` throwing
  `Cannot read properties of undefined (reading 'mode')`. The WSL filesystem now
  declares `sandboxPolicy` as a Cordis dependency, so `@deepseek-ai/dsh-tool-fs`
  samples a defined `ctx.fs.sandboxMode` and passes the real per-session policy
  instead of falling into its undefined-policy denial mapper.
- Added `test/integration/tool-fs.ps1` in the 2.2.3 source kit (not included in the
  installed 2.2.3 archive), which exercised the real `ctx.tools.execute()` path for
  write/edit/apply_patch/read/search/bash, workspace paths with spaces, UNC headers,
  `/tmp`, danger-full-access and workspace-write denial including a `/tmp` symlink escape.
  The 2.3.0 package ships `test/runtime-check.cjs` and `test/full-composition.cjs` instead;
  see README "Checks".

## 2.2.2 changes at a glance

- A skipped `/wsl-doctor --probe` now says `Write probe not run: no files were created or
  changed.` instead of claiming disposable files were created.
- An actual probe says "may have been created", so a probe that fails before its first
  write cannot overstate what happened; cleanup success/failure wording is unchanged.
- The packaged writable-root example header names 2.2.2.

## 2.2.1 changes at a glance

- `/wsl-doctor --probe` text and JSON now report cleanup truthfully; a cleanup failure is
  visible and fails the probe. Plain doctor runs remain read-only.
- The startup report puts additional writable roots and bind verification under `Grants`;
  a single `Policy:` heading is no longer duplicated.
- The `/wsl-doctor` hint/description and README advertise `--probe`.
- Policy settings are read lazily from the live host service; the nested config remains the
  fallback when that service is absent.

## 2.2.0 changes at a glance

- The writable-root example now uses the real Windows profile
  (`C:\Users\<windows-user>\.dsh\profiles\desktop\node_modules`) or its `/mnt/c`
  equivalent. `\\wsl.localhost\...\home\...` is documented as a Linux-HOME path only.
- The example ships in the package under `examples/narrow-writable-roots.cordis.patch.yml`.
- `workspace-write` refuses system/runtime workspaces (`/etc`, `/usr`, `/var/lib`, `/opt`,
  `/run`, …), including symlink aliases resolved with realpath. `/home`, `/mnt/c` and
  `/tmp` projects remain valid; read-only sessions keep those paths readable.
- The startup report separates `Sandbox capability` (bubblewrap probe) from
  `Confinement` (the mode actually in force).
- New `/wsl-path` and `/wsl-doctor` commands (see README). Normal doctor runs are
  read-only; `/wsl-doctor --probe` is the explicit opt-in disposable write probe. The
  doctor prints manual toolchain commands but never installs.
- No native WSL GUI terminal was added: rc.5 has no safe per-Session terminal execution hook
  or second client terminal-provider slot. The README records the dependency; use `wsl.exe`
  or the model `bash` tool meanwhile.

## 1. `additionalWritableRoots` is now supported (was explicitly rejected)

2.0.8/2.0.9 failed closed whenever the host policy carried non-empty extra grants:

- shell: `WSL native workspace-write does not support additionalWritableRoots`
- filesystem: the same error before any mutation

2.1.0 implements the feature instead of rejecting it:

- configured grants are translated from Linux, Windows drive or this distro's UNC spelling
  into the distro's `/mnt/...` / Linux path;
- the shell builds one extra `--bind` per grant and verifies the effective mounts in the
  namespace before executing the command;
- the file tools validate the roots inside the distro and fence every write/edit/publication
  against the resolved workspace plus the granted roots;
- missing, non-directory, symlinked-alias, protected and malformed grants fail with a
  precise error. Nothing is silently dropped, widened or retried. `apply_patch` is
  enabled and its update/delete/move operations are implemented by the same Linux
  provider; they are fenced exactly like write/edit/create.

Host-level `sandboxPolicy.additionalWritableRoots` (if a deployment sets them) and the
preset-level `windowsWritableRoots` are merged, translated and de-duplicated.

## 2. New `wsl-native-policy` configuration

Override the preset's policy row in the profile `cordis.patch.yml` by row id. Cordis
replaces the whole `config` object, so keep every field you need:

```yaml
# TOP-LEVEL profile patch row. The preset's nested `wsl-native-policy` row
# cannot be targeted by a profile patch (the loader reports "not found").
- id: wsl-policy-settings
  name: dsh-standard-wsl-roy/native/settings
  config:
    defaultMode: workspace-write          # workspace-write | read-only | danger-full-access
    windowsWritableRoots:                 # default []
      # The real Windows DSH profile; the /mnt/c spelling below is equivalent.
      - 'C:\Users\<windows-user>\.dsh\profiles\desktop\node_modules'
      - '/mnt/c/Users/<windows-user>/.dsh/profiles/desktop/node_modules'
      - 'C:\Users\<windows-user>\AppData\Local\DSH-plugins-latest'
      - 'C:\Users\<windows-user>\AppData\Roaming\dsh-ui-enhancement-pet'
```

`DSH_WSL_DEFAULT_MODE` and `DSH_WSL_WRITABLE_ROOTS` (JSON array or `;`-separated
absolute paths) are environment fallbacks used only when this row leaves the
field unset.

`defaultMode` defaults to `workspace-write` when the field is absent (for example when an
older profile override omits it). `windowsWritableRoots` accepts absolute Linux paths and
absolute Windows paths; `C:\x` is mapped to `/mnt/c/x` and
`\\wsl.localhost\<this distro>\x` to `/x`. The UNC form names Linux directories only;
a Windows DSH profile is `C:\Users\<windows-user>\.dsh\profiles\...` or its `/mnt/c` mount.

Precedence: per-call approved escalation > the session's explicit `sandbox/mode` permission
event > `defaultMode`. The preset never rewrites the session's explicit choice. A session
that explicitly selected `danger-full-access` keeps it; the startup report and
`/wsl-environment` warn that no Linux confinement is active.

## 3. Default file mode changed

Before 2.1.0 the WSL policy delegated to the host policy's default mode. New sessions in
this preset now start from the preset's `workspace-write` default when they have no explicit
session permission. This is the intended safe default; it is not `danger-full-access`.

If you need a narrow-but-wider workflow (plugin development, native helper data, Windows
plugin store), configure `windowsWritableRoots` as above instead of switching the whole
session to `danger-full-access`.

## 4. Model-visible path canonicalization

The model now sees Linux spellings:

- the working-directory prompt line is rewritten to the Linux path for the model only;
- startup diagnostics show the host header spelling and its Linux mapping;
- session headers, persisted `working-directory/change` events, host UI display and the
  original workspace are NOT changed. Upgrading an existing session does not silently move
  it.

A host header may still show `\\wsl.localhost\<distro>\...`; treat it as diagnosis, not as a
Windows execution environment. Tool arguments should use the Linux spelling.

## 5. Terminal boundary is explicit

The model shell remains Linux and the GUI manual terminal remains the stock Windows
terminal. Nothing about the GUI terminal's routing changed. The system prompt, startup
report and README now say so, because confusing the two led to false claims about where a
process ran.

## 6. Toolchain diagnostics

The startup report adds read-only tool versions, the detected package manager, missing
native tools and manual install commands. Nothing is installed automatically: no sudo, no
package manager invocation, no runtime download, no Corepack activation. Run the printed
commands yourself after review, then restart DSH.

## Upgrade steps

1. Back up the profile configuration and keep the current `.tgz` for rollback.
2. Update the running DSH installation to `0.4.0-rc.1` first; this release declares
   `engines.dsh: ^0.4.0-rc.1` and older DSH releases will refuse it.
3. Remove profile rows or local overrides that mount the removed preset rows
   (`workflow-ptc`, `tool-workflow`, `tool-ralph`, the `delegation` group, the disabled
   Codex/Claude Code rows), the legacy `./future-session-default` row, or
   `./legacy-shell` / `./legacy-fs` / `./legacy-harness` rows. The profile shipped with
   this migration has none; stored session logs keep their old tool calls and remain
   readable.
4. Fully quit DSH and its tray; Plugin Manager may report that a restart is required.
5. Install `dsh-standard-wsl-roy-2.3.1.tgz` with Plugin Manager / `install_bundle`, or the
   CLI command in the README.
6. If you previously worked around the unsupported-grants error by selecting
   `danger-full-access`, switch the session back to the intended permission and add the
   narrow `windowsWritableRoots` instead.
7. Start a NEW session so the new preset revision and tool schemas are composed; existing
   sessions keep their prior revision.
8. Run `/wsl-environment` and check Policy, Paths, Terminals, Grants and Toolchain. Then
   run `/wsl-doctor --json` for the full read-only check and `/wsl-path <path>` to confirm
   the Linux/Windows spelling of one path. `--probe` is only for an explicit disposable
   write test.
9. In the new session, call `bash` (`pwd`), write a file, and run `glob`/`grep`. Confirm
   the approval prompt appears for an explicit `sandbox_permissions` retry and that a
   rejected retry stays denied.

## Rollback

Keep the previous `.tgz` you installed (for example 2.2.3) and reinstall it with the same
Plugin Manager / `install_bundle` path. Restart DSH. Do not hand-edit the profile, lockfile
or Cordis patch as the install method. Rolling back does not delete Linux user data,
workspaces or the distro runtime. Rolling back to 2.2.3 also requires a DSH release that
accepts its old engines range; keep the matching DSH installer.

## Compatibility

Engines and the `@deepseek-ai/dsh` peer are `^0.4.0-rc.1`; the package was verified against
the running `0.4.0-rc.1` installation. The package name, `standard-wsl` preset id, top-level
row ids (`wsl-host-transport`, `wsl-policy-settings`, `preset-wsl-standard`), the nested
WSL row ids, the `wsl-policy-settings`/`wsl-native-policy` config keys, the `DSH_WSL_*`
environment variables and all `package.json` export paths are unchanged.

Removed preset rows: `workflow-ptc`, `tool-workflow`, `tool-ralph`, `delegation`,
`tool-subagent-codex`, `tool-subagent-claude-code`. New rows: `progress-updates`,
`tool-cordis`. `tool-bash` now names `@deepseek-ai/dsh-tool-bash`; `tool-subagent-control`
now names `@deepseek-ai/dsh-tool-subagent-control` with `interrupt: false`.

`./future-session-default`, `./subagent-control` and the legacy shell/fs/harness exports
remain resolvable, but only the mounted preset rows were migrated and tested. The optional
`future-session-default` router refuses 0.4.0-rc.1 at activation because the
session-controller seam it patches (the `inspect` method and the old `create` arity) no
longer exists; do not mount it. The reference-only `wsl-native-terminal.js` adapter is
still pinned to `dsh-api-terminal-controller@0.2.0-rc.2` and fails closed. The no-longer
mounted `wsl-native-bash-tool.js` fork does not implement 0.4.0 attached-job `detach`.
`tool-document` and the stock `dsh-tool-fs-search` row are intentionally not used; see the
README "Known limits" for both decisions.
