// WSL2 bash executor for the `ctx.shell` capability seam.
//
// This file is the preset's OWN plugin, loaded by the row
//   { id: wsl-bash, name: './wsl-shell-exec.js' }
// through a preset-relative specifier (the roster resolves those against the
// composition's directory). Every import below is preset-relative, a `node:`
// builtin, or a resolution through `./wsl-harness.js` into the installed dsh
// profile, for one reason: a preset lives under the user's home, where Node's
// upward `node_modules` walk never reaches the installed harness, so a bare
// package name would fail to resolve here. The base class comes from the
// harness's own `@deepseek-ai/dsh-bash-local`, so this subclass shares module
// identity with the rows it is composed beside.
//
// WHY THIS EXISTS
//
// `ctx.shell` has exactly one provider per context, and on Windows the host
// composes `@deepseek-ai/dsh-pwsh-sandbox`. A `bash` tool row would therefore
// receive a PowerShell executor whose every command is parsed by pwsh. This
// executor is mounted INSIDE the preset's `isolate: { shell: true }` realm, so
// the realm's `bash` tool resolves this instance while the host keeps the pwsh
// one for everything outside the realm — the shipped `standard` composition
// uses the same mechanism for `workflows`.
//
// WHAT IT DELEGATES, AND WHAT IT OWNS
//
// The base class owns the mechanics, unchanged: command defaulting,
// deadlines and AbortSignal handling, bounded output collection with spill
// files, background process handles, and process-group SIGTERM→SIGKILL
// escalation. `run`/`start` call its `runArgv`/`startArgv`, so the
// `ShellRunResult` contract (`exitCode`, `signal`, `timedOut`, `aborted`,
// `timeoutMs`, `stdout`, `stderr`) and the `ShellProcess` contract are the
// shipped ones rather than a re-implementation.
//
// This file owns the three things that are genuinely WSL-specific:
//
// 1. TWO DIRECTORY ROLES. `wsl.exe` is a Windows process, so the spawn `cwd`
//    must be a Windows directory; the distro's own directory is handed to
//    `wsl.exe --cd`. A session whose workspace lives inside the distro (say
//    `/home/me/code/app`) has no Windows directory at all, and passing it as
//    the spawn `cwd` fails with `spawn wsl.exe ENOENT` before `wsl.exe` starts.
//
// 2. A LINUX-VISIBLE ENVIRONMENT. `WSLENV` is what makes WSL reproduce a
//    Windows variable inside the distro, and the path-valued `DSH_*` entries
//    must be translated first — see `./wsl-path.js` for the allow-list.
//
// 3. LINUX-SIDE CONFINEMENT. The host's ACL runner confines a Windows process,
//    which says nothing about file effects inside the Linux kernel.
//    `./wsl-sandbox.js` wraps the command in `bwrap` inside the distro so
//    `workspace-write` and `read-only` mean what they mean natively, and fails
//    closed when no backend is available.

import { statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
// The official bash executor this class extends, resolved by `./wsl-harness.js`
// from the dsh installation the preset runs under. The subclass therefore
// extends the SAME `ShellExecutor` and validates against the SAME schemastery
// `Config` the host's `settings` service and its own rows use, which a vendored
// copy of the package could not guarantee.
import { LocalBashExecutor } from './wsl-harness.js'
import { localizeDshPaths, toLinuxPath } from './wsl-path.js'
import {
  BWRAP,
  BWRAP_ENFORCEMENT,
  PROBE_ARGV,
  SandboxUnavailableError,
  bwrapProfileArgs,
  classifyDenial,
  classifyRunnerFailure,
  fromPathError,
  isRunnerSpawnFailure,
} from './wsl-sandbox.js'

/** The harness-managed environment variables that must cross into the distro. */
const DSH_ENV_PREFIX = 'DSH_'

/** Default `wsl.exe` location; the System32 copy is on PATH for every session. */
const DEFAULT_WSL_PATH = 'C:\\Windows\\System32\\wsl.exe'

/** The mode whose meaning IS "run without confinement". */
const UNCONFINED_MODE = 'danger-full-access'

/** How long the one-time `bwrap` availability probe may take. */
const PROBE_TIMEOUT_MS = 20000

/**
 * The SIGTERM→SIGKILL grace handed to the subprocess service when the harness
 * supplies none. `LocalBashExecutor.Config` carries this field (3s, the same
 * value `./wsl-fs.js` hardcodes), so this is the floor, not the policy.
 */
const FALLBACK_GRACE_MS = 3000

/**
 * One config field's PLAIN value, as the running harness exposes it.
 *
 * A harness whose `LocalBashExecutor.Config` marks its budget fields
 * `.volatile()` resolves them to live reactive refs: `this.config.graceMs` is a
 * handle whose number arrives through `.get()`, NOT the number itself. Handing
 * that handle to `ctx.subprocess.spawn` fails the seam's own validation with
 * `subprocess graceMs must be a positive finite number`, which is what made
 * every `bash` call in this preset fail before `wsl.exe` ever started. An older
 * harness resolves the same field to a plain number, so every read of a config
 * field this file owns goes through here.
 *
 * NOTE: a field the base schema does NOT declare (`distro`, `wslPath`) stays
 * plain in both generations, and `@deepseek-ai/dsh-fs` declares no Config at
 * all — which is why `wsl-fs.js` reads its own fields directly. The wrapper is
 * applied here anyway so a future harness that starts declaring them cannot
 * silently break the read.
 * @param value - a resolved config field, or the reactive ref carrying it.
 * @returns the plain value, or the argument unchanged.
 */
function configValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

/**
 * A grace period usable as a `SubprocessSpawnSpec.graceMs`.
 *
 * The field is read through {@link configValue}, and a value the harness cannot
 * supply (absent, or a shape this file does not understand) falls back to
 * {@link FALLBACK_GRACE_MS} rather than reaching the seam as `undefined`. The
 * seam accepts only a positive finite number no greater than
 * `MAX_TIMER_DELAY_MS`, so a non-number never reaches it.
 * @param value - the configured grace, as the harness exposes it.
 * @returns a positive finite number of milliseconds.
 */
function graceMsFrom(value) {
  const graceMs = configValue(value)
  return Number.isFinite(graceMs) && graceMs > 0 && graceMs <= 2147483647 ? graceMs : FALLBACK_GRACE_MS
}

/**
 * The in-distro program that runs each command, as the distro spells it.
 *
 * It is one ordinary path with no metacharacters, because `wsl.exe` does not
 * run a shell: this is exec'd directly, and `--cd` sets the working directory
 * before it starts. The command itself travels in the ENVIRONMENT (see
 * {@link commandEnv}), never in the argv.
 *
 * The path is DERIVED from this file's own location rather than written out, so
 * the carrier moves with the preset: the migrated copy hardcoded the
 * third-party DSH Desktop directory, which meant the preset kept executing a
 * script that belonged to a different installation.
 * @param distro - this executor's distro, for UNC validation of the preset path.
 * @returns the carrier's Linux path.
 */
function commandCarrierPath(distro) {
  return toLinuxPath(fileURLToPath(new URL('./wsl-command.sh', import.meta.url)), distro)
}

/**
 * The environment entry that carries one command into the distro.
 *
 * `wsl.exe` expands `$VAR`, `$(...)`, and here-strings in its own argv before
 * the distro sees anything, so a command that travelled as an argv element
 * arrived rewritten: `printf '%s' '$HOME'` became `printf '%s' '/home/...'`,
 * `$1` and `$?` became empty, and `$(cmd)` had already run. The command
 * therefore does not travel as an argument. It travels here, base64-encoded,
 * because base64 is inert at the `wsl.exe` boundary and at every shell, and
 * because an environment VALUE is not re-parsed the way a command line is.
 *
 * `wsl-command.sh` decodes it straight into a login bash, so expansion happens
 * only where the command itself asks for it.
 */
const COMMAND_ENV_KEY = 'DSH_CMD_B64'

/**
 * Bash executor that runs every command inside WSL2, confined by the session's
 * DSH file policy.
 */
export class WslBashExecutor extends LocalBashExecutor {
  /**
   * The sandbox mode this executor applies by default, or undefined when it
   * cannot determine one.
   *
   * `dsh-tool-bash` reads this capability fact to decide whether to advertise
   * the `sandbox_permissions` escalation surface, so it must report what this
   * executor actually enforces — never a hardcoded mode. It resolves the
   * deployment's own `sandboxPolicy.defaultMode` through the context and
   * answers `undefined` when that service is unreachable, which is the same
   * "this executor does not confine by default" fact a missing capability
   * reports.
   * @returns the resolved default mode, or undefined.
   */
  get sandboxMode() {
    const policy = this.ctx.get('sandboxPolicy')
    return policy === undefined ? undefined : policy.defaultMode
  }

  /**
   * Cached `bwrap` availability verdict, per distro.
   *
   * Module-scoped so the probe runs once per process rather than once per
   * executor generation, and keyed by distro so a reconfigured executor does
   * not inherit another distro's verdict. The value is a Promise during the
   * probe window, so concurrent first calls share one probe instead of racing
   * several.
   */
  static bwrapAvailability = new Map()

  /**
   * Resolve one request, deciding the spawn directory, the distro workdir, the
   * localized environment, and the policy this command runs under.
   *
   * `spec.workdir` becomes the Windows spawn `cwd` because that is the only
   * role the base executor gives it; the distro path rides alongside on fields
   * the base ignores.
   * @param request - the caller's execution request.
   * @returns the resolved spec carrying both directories and the policy.
   */
  resolve(request) {
    const spec = super.resolve(request)
    const distro = this.distroName()
    const sandboxPolicy = this.policyFor(spec)
    let distroWorkdir
    try {
      distroWorkdir = toLinuxPath(spec.workdir, distro)
    } catch (error) {
      throw fromPathError(error, sandboxPolicy?.mode ?? UNCONFINED_MODE)
    }
    return {
      ...spec,
      distro,
      distroWorkdir,
      shellEnv: localizeDshPaths({ ...spec.env, ...spec.dshEnv }, distro),
      ...(sandboxPolicy === undefined ? {} : { sandboxPolicy }),
      workdir: spawnCwdFor(spec.workdir),
    }
  }

  /**
   * The spawn spec for one resolved spec, with the localized environment
   * installed as the authoritative entry.
   *
   * Overriding here rather than only in `withWslEnv` is deliberate: the base
   * `spawnSpec` merges `ENV_OVERRIDES`, `spec.env`, and `spec.dshEnv` in that
   * order, so the RAW `spec.dshEnv` would win over any earlier translation and
   * hand the distro the Windows spelling of a path it cannot read. Writing
   * `prepared.env` last makes the localized map the one that survives.
   * @param spec - the resolved execution spec.
   * @param argv - the exact argv for `ctx.subprocess`.
   * @param stdoutMaxBytes - the stdout budget for this spawn.
   * @param signal - the deadline/cancellation signal.
   * @returns the fully-specified subprocess spawn.
   */
  spawnSpec(spec, argv, stdoutMaxBytes, signal) {
    const built = super.spawnSpec(spec, argv, stdoutMaxBytes, signal)
    const env = { ...built.env, ...spec.env }
    // The base already resolves its own `graceMs` on the harness this file was
    // fixed against; normalizing here keeps the spec valid on a harness that
    // hands back the ref itself (or no grace at all).
    return { ...built, graceMs: graceMsFrom(built.graceMs), env }
  }

  /**
   * The policy one call runs under: the caller's per-call policy, else the
   * deployment's resolved policy, else none.
   * @param spec - the resolved spec, when one exists yet.
   * @returns the policy, or undefined when nothing can supply one.
   */
  policyFor(spec) {
    if (spec.sandboxPolicy !== undefined) return spec.sandboxPolicy
    const policy = this.ctx.get('sandboxPolicy')
    return policy === undefined ? undefined : policy.resolve()
  }

  /** The configured distro name, or undefined for the registered default. */
  distroName() {
    const distro = configValue(this.config.distro)
    return typeof distro === 'string' && distro.length > 0 ? distro : undefined
  }

  /** The `wsl.exe` to spawn. */
  wslPath() {
    const configured = configValue(this.config.wslPath)
    return typeof configured === 'string' && configured.length > 0 ? configured : DEFAULT_WSL_PATH
  }

  /** The `[wsl.exe, ...selector]` prefix every invocation starts with. */
  wslPrefix() {
    const argv = [this.wslPath()]
    const distro = this.distroName()
    if (distro !== undefined) argv.push('-d', distro)
    return argv
  }

  /**
   * Whether a usable `bwrap` exists inside the distro — probed once per distro.
   *
   * A present-but-unrunnable `bwrap` must not count: the probe executes it, so
   * a broken package or a missing loader reads as unavailable rather than as a
   * backend that fails at the first real command.
   * @returns the cached verdict.
   */
  bwrapAvailable() {
    const key = this.distroName() ?? '(default)'
    const cached = WslBashExecutor.bwrapAvailability.get(key)
    if (cached !== undefined) return cached
    const probe = this.probeBwrap().catch((error) => {
      WslBashExecutor.bwrapAvailability.delete(key)
      throw error
    })
    WslBashExecutor.bwrapAvailability.set(key, probe)
    return probe
  }

  /**
   * Run the `bwrap --version` probe inside the distro through the real
   * subprocess service.
   * @returns whether the distro answered with a working bubblewrap.
   */
  async probeBwrap() {
    const argv = [...this.wslPrefix(), ...PROBE_ARGV]
    const handle = this.ctx.subprocess.spawn({
      argv,
      cwd: process.cwd(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: 4096 },
        stderr: { maxBytes: 4096 },
      },
      graceMs: graceMsFrom(this.config.graceMs),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      env: {},
    })
    let outcome
    try {
      outcome = await handle.done
    } catch {
      return false
    }
    return outcome.exitCode === 0
  }

  /**
   * Refuse to run unless the requested mode can actually be enforced.
   *
   * This is the fail-closed gate. `danger-full-access` is the only mode that
   * returns without a backend, because it is the one mode that asks for none.
   * @param mode - the mode this call runs under.
   * @returns nothing when the call may proceed.
   * @throws {SandboxUnavailableError} when confinement is required and unusable.
   */
  async assertEnforceable(mode) {
    if (mode === UNCONFINED_MODE) return
    if (await this.bwrapAvailable()) return
    throw new SandboxUnavailableError(
      mode,
      `no usable "${BWRAP}" inside the WSL distro "${this.distroName() ?? '(default)'}"; install bubblewrap there (apt-get install bubblewrap)`,
    )
  }

  /**
   * The distro command line for one spec: wrapped in `bwrap` when the policy
   * requires confinement, bare otherwise.
   *
   * Three argv layers meet here, and the rules are NOT the same for all of
   * them — this is the shape verified against the real `wsl.exe`, not the shape
   * that looks tidy:
   *
   *   wsl.exe -d <distro> --cd <dir> --  bwrap <profile> --  <bashCarrier>
   *
   * `wsl.exe` keeps parsing ITS OWN options after `--cd`, so a command whose
   * first argument begins with `-` is read as an unknown wsl option and never
   * runs: `wsl.exe --cd /dir bwrap --ro-bind …` exits 0xFFFFFFFF with
   * "invalid command line option: --ro-bind" in the user's locale. The `--`
   * after `--cd` ends wsl's option parsing and is consumed there. The bwrap
   * layer then needs its own `--` to end the mount profile before the command,
   * and that one IS consumed by bwrap.
   *
   * The command itself never appears in this argv: {@link bashCarrier} carries
   * it as base64, because `wsl.exe` expands `$` in its own argv. The carrier is
   * one ordinary POSIX pipeline with no `$` in it, so there is nothing left at
   * any layer for `wsl.exe` or a shell to rewrite.
   * @param spec - the resolved execution spec.
   * @returns the argv after the `wsl.exe` prefix.
   */
  distroArgv(spec) {
    const policy = this.specPolicy(spec)
    const carrier = commandCarrierPath(spec.distro)
    const argv = ['--cd', spec.distroWorkdir]
    if (policy.mode === UNCONFINED_MODE) {
      argv.push(carrier)
      return argv
    }
    let linuxRoot
    try {
      linuxRoot = toLinuxPath(policy.workspaceRoot, spec.distro)
    } catch (error) {
      throw fromPathError(error, policy.mode)
    }
    if (linuxRoot === '/') {
      throw new SandboxUnavailableError(
        policy.mode,
        `the workspace root "${policy.workspaceRoot}" is the distro filesystem root, which no mount profile can confine`,
      )
    }
    argv.push('--', BWRAP, ...bwrapProfileArgs(policy, linuxRoot), '--', carrier)
    return argv
  }

  /**
   * The policy a spec executes under, defaulting to the unconfined mode when
   * nothing supplied one.
   * @param spec - the resolved execution spec.
   * @returns the policy with a definite mode.
   */
  specPolicy(spec) {
    const policy = spec.sandboxPolicy
    if (policy !== undefined && typeof policy.mode === 'string') return policy
    return { mode: UNCONFINED_MODE, workspaceRoot: spec.distroWorkdir }
  }

  /**
   * The argv for one spec, after the availability gate has passed.
   * @param spec - the resolved execution spec.
   * @returns the exact argv for `ctx.subprocess`.
   */
  argv(spec) {
    const command = spec.command
    if (typeof command !== 'string' || command.includes('\0')) {
      throw new Error('wsl-bash: the command must be a NUL-free string')
    }
    return [...this.wslPrefix(), ...this.distroArgv(spec)]
  }

  /**
   * The spec with a spawn environment carrying the localized `DSH_*` values and
   * the `WSLENV` list that makes WSL reproduce them inside the distro.
   *
   * The environment comes from `spec.shellEnv` ALONE — the map `resolve()`
   * already localized — and deliberately NOT from a re-spread of
   * `spec.dshEnv`. `spec.dshEnv` is the raw, Windows-spelled input, so spreading
   * it here would overwrite every translated value with the path the distro
   * cannot read; `spec.env` is dropped for the same reason.
   *
   * WSL shares a Windows variable with Linux only when `WSLENV` names it, so
   * without this list the harness's own `DSH_SESSION_ID`, `DSH_WEB_URL`, and
   * the rest would vanish at the boundary and `dsh-tool-bash`'s description —
   * which promises managed `$DSH_*` variables — would be false inside the
   * distro. A caller-supplied `WSLENV` is preserved and extended, never
   * replaced, and only keys this executor could have produced are listed.
   * @param spec - the resolved execution spec.
   * @returns the spec to hand to the base executor.
   */
  withWslEnv(spec) {
    const env = { ...spec.shellEnv }
    // The command rides the environment (see COMMAND_ENV_KEY), so its key joins
    // the WSLENV share list: WSL reproduces an inherited Windows variable inside
    // the distro only when WSLENV names it. Base64 is inert at this boundary, so
    // no `/p` translation is wanted and none is applied.
    const carried = [...new Set([
      ...Object.keys(env).filter((key) => key.startsWith(DSH_ENV_PREFIX)),
      COMMAND_ENV_KEY,
    ])]
    const existing = (env.WSLENV ?? '').split(':').filter((entry) => entry.length > 0)
    const missing = carried.filter((key) => !existing.includes(key))
    const withList = missing.length === 0 ? env : { ...env, WSLENV: [...existing, ...missing].join(':') }
    return { ...spec, env: { ...withList, [COMMAND_ENV_KEY]: Buffer.from(spec.command, 'utf8').toString('base64') } }
  }

  /**
   * Stamp the real confinement facts onto one settled result.
   *
   * The receipt reports what happened, never what was requested: `denied` comes
   * from the runner's own denial dialect on the actual stderr, and
   * `runnerFailed` marks a `bwrap` failure, where the command did not run at
   * all. An unconfined run reports its mode with `denied: false` and makes no
   * enforcement claim, which is the truth for a run nothing confined.
   * @param result - the settled foreground result.
   * @param mode - the mode this call ran under.
   * @returns the result with its sandbox receipt.
   */
  stampSandbox(result, mode) {
    if (mode === UNCONFINED_MODE) {
      return { ...result, sandbox: { mode, denied: false } }
    }
    if (classifyRunnerFailure(result.exitCode, result.stderr.text) !== undefined) {
      return {
        ...result,
        sandbox: { mode, denied: false, enforcement: BWRAP_ENFORCEMENT, runnerFailed: true },
      }
    }
    return {
      ...result,
      sandbox: {
        mode,
        denied: classifyDenial(result.exitCode, result.stderr.text),
        enforcement: BWRAP_ENFORCEMENT,
      },
    }
  }

  /**
   * Run one command inside the distro, reusing the base executor's
   * `ShellRunResult` contract and adding a verified sandbox receipt.
   *
   * Only a spawn rejection that names the runner itself is escalated to a
   * fail-closed error. A settled non-zero exit is the command's own result and
   * is reported as such, with its sandbox receipt: classifying it from stderr
   * text would let a command that merely prints a runner-shaped line be
   * reported as a sandbox failure, and the availability probe already rules out
   * a runner that is present but broken.
   * @param spec - the resolved execution spec.
   * @returns the settled foreground run.
   * @throws {SandboxUnavailableError} when confinement is required and unusable.
   */
  /**
   * Execute one command inside the distro — the `ctx.shell` contract this
   * harness generation defines.
   *
   * `execute` resolves with the live handle after preparation, so foreground
   * and background are the SAME path: a caller that awaits `result()` ran the
   * command in the foreground, while one that keeps the handle ran it in the
   * background. The verified sandbox receipt therefore rides on `result()`
   * rather than on a return value, and a runner that cannot be spawned while
   * confinement is required still fails closed as `SandboxUnavailableError`.
   * @param spec - the resolved execution spec.
   * @returns the live handle, whose `result()` carries the sandbox receipt.
   * @throws {SandboxUnavailableError} when confinement is required and unusable.
   */
  async execute(spec) {
    const { mode } = this.specPolicy(spec)
    await this.assertEnforceable(mode)
    const prepared = this.withWslEnv(spec)
    const argv = this.argv(prepared)
    let handle
    try {
      handle = await this.executeArgv(prepared, argv)
    } catch (error) {
      if (spec.signal?.aborted === true) spec.signal.throwIfAborted()
      if (mode !== UNCONFINED_MODE && isRunnerSpawnFailure(error, argv[0])) {
        throw new SandboxUnavailableError(mode, String(error))
      }
      throw error
    }
    const settled = handle.result()
    return {
      ...handle,
      result: async () => {
        try {
          return this.stampSandbox(await settled, mode)
        } catch (error) {
          if (mode !== UNCONFINED_MODE && isRunnerSpawnFailure(error, argv[0])) {
            throw new SandboxUnavailableError(mode, String(error))
          }
          throw error
        }
      },
    }
  }

  /**
   * Run one command inside the distro — the PREVIOUS `ctx.shell` contract,
   * kept so the same bundle also mounts in an installation whose executor still
   * exposes `run`/`runArgv` instead of `execute`/`executeArgv`.
   * @param spec - the resolved execution spec.
   * @returns the settled foreground run.
   * @throws {SandboxUnavailableError} when confinement is required and unusable.
   */
  async run(spec) {
    const { mode } = this.specPolicy(spec)
    await this.assertEnforceable(mode)
    const prepared = this.withWslEnv(spec)
    const argv = this.argv(prepared)
    let result
    try {
      result = await this.runArgv(prepared, argv)
    } catch (error) {
      if (spec.signal?.aborted === true) spec.signal.throwIfAborted()
      if (mode !== UNCONFINED_MODE && isRunnerSpawnFailure(error, argv[0])) {
        throw new SandboxUnavailableError(mode, String(error))
      }
      throw error
    }
    return this.stampSandbox(result, mode)
  }

  /**
   * Start one background process inside the distro under the SAME confinement
   * as `run`, reusing the base executor's `ShellProcess` contract.
   *
   * The availability gate is awaited before the spawn, so an unenforceable mode
   * refuses here rather than starting an unconfined process the caller would
   * have to notice later.
   * @param spec - the resolved execution spec.
   * @returns the live background handle.
   * @throws {SandboxUnavailableError} when confinement is required and unusable.
   */
  async start(spec) {
    const { mode } = this.specPolicy(spec)
    await this.assertEnforceable(mode)
    const prepared = this.withWslEnv(spec)
    try {
      return this.startArgv(prepared, this.argv(prepared))
    } catch (error) {
      if (mode !== UNCONFINED_MODE && isRunnerSpawnFailure(error, this.wslPath())) {
        throw new SandboxUnavailableError(mode, String(error))
      }
      throw error
    }
  }
}

/**
 * The Windows directory `wsl.exe` should be spawned in.
 *
 * A Linux workdir — a session workspace inside the distro, or one the model
 * passed — cannot be a Windows spawn `cwd`; `wsl.exe` would fail to start with
 * ENOENT. Anything this process cannot enter as a directory falls back to its
 * own working directory, which is always usable. `wsl.exe --cd` still receives
 * the translated path, so the distro still starts in the requested directory.
 * @param workdir - the Linux or Windows path the session resolved.
 * @returns a directory this process can spawn in.
 */
function spawnCwdFor(workdir) {
  if (typeof workdir !== 'string' || workdir.length === 0) return process.cwd()
  return isEnterableDirectory(workdir) ? workdir : process.cwd()
}

/**
 * Whether one path names a directory this process can enter.
 * @param path - the candidate directory.
 * @returns true when the path is a directory this process may enter.
 */
function isEnterableDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export { configValue, graceMsFrom }

export default WslBashExecutor
