// WSL-native filesystem provider for the `ctx.fs` capability seam.
//
// WHY THIS EXISTS
//
// The host's `ctx.fs` is `LocalFileSystem` behind the sandbox fence, and it runs
// `node:fs` on the Windows filesystem. A session whose workspace is
// `\\wsl.localhost\Ubuntu\home\...` therefore routes every mutation through the
// 9P redirector, where the atomic publication the seam requires is not
// supported: staging-file creation and the publication rename fail with
// `ENOTSUP`, and the Windows security-descriptor handling in the replacement
// path fails with `GetFileSecurityW`/`EIO`. Reads work; writes and edits do not.
//
// This provider runs the seam's operations on the LINUX side instead, so a
// mutation is an ordinary ext4 operation performed by the filesystem that
// actually owns the file. `tool-fs`, `dsh-fs-observation-policy`, and the fs
// policy fence all consume the same `ctx.fs` contract they always did.
//
// ARCHITECTURE
//
//   tool-fs  ->  ctx.fs (this provider, in the preset's realm)
//                   |
//                   +-- policy fence  (read-only / workspace-write containment)
//                   |
//                   +-- WslFsBridge  -> wsl.exe -> python3 helper (in distro)
//                                                      -> Linux filesystem
//
// The policy fence is a check in TRUSTED code over a MODEL-CONTROLLED path,
// exactly as `@deepseek-ai/dsh-fs-sandbox` documents its own fence. It is not a
// kernel boundary, and it is not the shell's bwrap: a file operation made
// through `ctx.fs` is not a child of any bash process, so the shell's mount
// profile says nothing about it. The two mechanisms are complementary and both
// are required.
//
// WHAT IS PORTED, AND FROM WHERE
//
// The version identity (`dev:ino:size:mtimeNs:ctimeNs`), the deepest-existing-
// ancestor resolution, the literal edit with its line-ending restoration, the
// stale-version guards, and the atomic-publication shape are ported from
// `@deepseek-ai/dsh-fs-local@0.1.2-rc.1`, whose behaviour is the seam's
// reference. The helper implements them in the distro; this file implements the
// host half — path model, environment, transport, and the policy fence.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
// Resolved from the OFFICIAL dsh installation this preset runs under — see
// `./wsl-harness.js` for why a bare package name cannot be used from here and
// how the harness home is located. Sharing the host's own instances is the
// point: a vendored copy would not be the same `FileSystem` the seam, its
// policy fence, and its other rows validate against.
import { FileSystem, FsError, writableRoots } from './wsl-harness.js'
import { toLinuxPath } from './wsl-path.js'

/** The marker the helper prefixes its single JSON response with. */
const RESPONSE_MARKER = 'DSHFS1 '

/** Default `wsl.exe` location; the System32 copy is on PATH for every session. */
const DEFAULT_WSL_PATH = 'C:\\Windows\\System32\\wsl.exe'

/** The mode whose meaning IS "no containment". */
const UNCONFINED_MODE = 'danger-full-access'

/** Per-call budget for one helper round trip. */
const DEFAULT_TIMEOUT_MS = 120000

/**
 * The helper, read once per process.
 *
 * It is read from beside this file rather than inlined so the Python stays
 * reviewable, and it is sent to the distro as base64 on stdin — never as an
 * argument, because `wsl.exe` expands `$` in its own argv.
 */
const HELPER_PATH = fileURLToPath(new URL('./wsl-fs-helper.py', import.meta.url))

/**
 * Raised when the bridge itself cannot reach the distro.
 *
 * A transport failure is not a file finding: reporting it as `FS_NOT_FOUND`
 * would tell the model a file is absent when the truth is that nothing was
 * checked. `FS_IO_ERROR` is the seam's code for "the operation could not be
 * performed", which is what happened.
 */
function transportError(detail) {
  return new FsError(`wsl fs: ${detail}`, 'FS_IO_ERROR')
}

/**
 * The bridge to the in-distro helper: one request in, one response out.
 *
 * A new `wsl.exe` process per operation, matching how the seam is used (one
 * operation per model call, amortised against the model's own latency). The
 * response is a single marker-prefixed JSON object, so the Linux stdout cannot
 * be confused with the transport.
 */
export class WslFsBridge {
  /**
   * @param ctx - the Cordis context carrying `ctx.subprocess`.
   * @param config - distro selection, `wsl.exe` path, and timeout.
   */
  constructor(ctx, config) {
    this.ctx = ctx
    this.config = config
    this.helperBase64 = readFileSync(HELPER_PATH).toString('base64')
  }

  /** The configured distro name, or undefined for the registered default. */
  get distro() {
    const value = this.config.distro
    return typeof value === 'string' && value.length > 0 ? value : undefined
  }

  /** The `wsl.exe` to spawn. */
  get wslPath() {
    const value = this.config.wslPath
    return typeof value === 'string' && value.length > 0 ? value : DEFAULT_WSL_PATH
  }

  /**
   * The fixed in-distro program that decodes the helper and runs it.
   *
   * DERIVED from this file's own location rather than written out, so the
   * carrier moves with the preset: the migrated copy hardcoded the third-party
   * DSH Desktop directory, which meant the preset kept executing a script that
   * belonged to a different installation.
   * @returns the carrier's Linux path.
   */
  get carrierPath() {
    return toLinuxPath(fileURLToPath(new URL('./wsl-fs-call.sh', import.meta.url)), this.distro)
  }

  /**
   * Send one request to the helper and return its decoded payload.
   * @param request - the JSON-serialisable request object.
   * @param signal - abort signal from the calling tool.
   * @returns the helper's `data` payload.
   * @throws {FsError} `FS_ABORTED` when cancelled, `FS_IO_ERROR` on transport
   *   failure, and the helper's own structured code for a filesystem failure.
   */
  async call(request, signal) {
    if (signal?.aborted) throw new FsError('operation aborted', 'FS_ABORTED')
    const argv = [this.wslPath]
    if (this.distro !== undefined) argv.push('-d', this.distro)
    argv.push('--cd', '/', this.carrierPath)
    let outcome
    let handle
    try {
      handle = this.ctx.subprocess.spawn({
        argv,
        cwd: process.cwd(),
        stdio: {
          // Both payloads travel on stdin as marker-prefixed base64 lines: an
          // environment value is capped (32 KB on Windows) and the helper is
          // larger than that plus a request, while a pipe has no such limit.
          stdin: { data: this.stdinPayload(request) },
          stdout: { maxBytes: (this.config.maxOutputBytes ?? 64) * 1024 * 1024 },
          stderr: { maxBytes: 65536 },
        },
        graceMs: 3000,
        signal,
        env: this.spawnEnv(request),
      })
      outcome = await handle.done
    } catch (error) {
      if (signal?.aborted) throw new FsError('operation aborted', 'FS_ABORTED')
      throw transportError(String(error && error.message ? error.message : error))
    }
    if (signal?.aborted) throw new FsError('operation aborted', 'FS_ABORTED')
    const stdout = String(handle.collected.stdout.readFrom(0).text)
    const stderr = String(handle.collected.stderr.readFrom(0).text)
    const index = stdout.indexOf(RESPONSE_MARKER)
    if (index < 0) {
      throw transportError(
        `helper produced no response (exit ${String(outcome.exitCode)}): ${(stderr || stdout).trim().slice(0, 300)}`,
      )
    }
    let response
    try {
      response = JSON.parse(stdout.slice(index + RESPONSE_MARKER.length))
    } catch (error) {
      throw transportError(`helper response is not JSON: ${String(error && error.message ? error.message : error)}`)
    }
    if (response.ok !== true) {
      throw new FsError(String(response.message ?? 'filesystem operation failed'), String(response.code ?? 'FS_IO_ERROR'))
    }
    return response.data
  }

  /**
   * The two marker-prefixed base64 payloads the carrier reads from stdin.
   *
   * The helper is re-sent per call because the distro has no durable copy of it:
   * the preset directory is the only store, and re-sending keeps this backend
   * stateless — nothing is installed in the user's distro that an upgrade or a
   * deletion would strand.
   * @param request - the request object.
   * @returns the stdin text.
   */
  stdinPayload(request) {
    const requestB64 = Buffer.from(JSON.stringify(request), 'utf8').toString('base64')
    return `DSHFS_HELPER ${this.helperBase64}\nDSHFS_REQUEST ${requestB64}\n`
  }

  /**
   * The environment for one carrier invocation.
   *
   * Only the marker for `NO_COLOR`/`TERM` and the two payload keys are set: the
   * subprocess service merges the scrubbed parent environment underneath, so
   * Windows still supplies what `wsl.exe` itself needs.
   * @param request - the request object.
   * @returns the explicit spawn environment.
   */
  spawnEnv(request) {
    return {
      NO_COLOR: '1',
      TERM: 'dumb',
      // The carrier is exec'd directly, so this reaches it as an inherited
      // variable; the payloads themselves travel on stdin.
      DSH_FS_CALL: '1',
    }
  }
}

/**
 * The WSL-native filesystem provider.
 *
 * Targets carry the LINUX path as their `targetKey` and the path the caller
 * used as their `displayPath`, so the model always sees what it asked for while
 * every syscall happens on the Linux side.
 */
export class WslFileSystem extends FileSystem {
  static inject = ['subprocess']

  /**
   * The deployment default sandbox mode, read from the policy service so this
   * capability fact is never a hardcoded claim. `dsh-tool-fs` reads it to decide
   * whether to advertise the escalation surface.
   */
  get sandboxMode() {
    const policy = this.ctx.get('sandboxPolicy')
    return policy === undefined ? undefined : policy.defaultMode
  }

  /**
   * @param ctx - the Cordis context.
   * @param config - `cwd`, distro selection, and timeouts.
   */
  constructor(ctx, config = {}) {
    super(ctx)
    this.config = config
    this.bridge = new WslFsBridge(ctx, config)
  }

  /** The distro the session's paths are expressed in. */
  get distro() {
    return this.bridge.distro
  }

  /** The session cwd, as the host spells it. */
  get cwd() {
    return this.config.cwd ?? process.cwd()
  }

  /**
   * Translate one caller-supplied path into the distro's spelling.
   *
   * A relative path resolves against the session cwd first, because the policy
   * root and the session cwd arrive in the host's spelling. A UNC path naming
   * another distro is REFUSED rather than reinterpreted: aiming a write at the
   * wrong filesystem is worse than refusing it.
   * @param path - the caller's path.
   * @returns the absolute Linux path.
   * @throws {FsError} `FS_NOT_FOUND` for an empty path, `FS_IO_ERROR` when the
   *   path cannot be expressed in this distro.
   */
  toLinux(path) {
    if (typeof path !== 'string' || path.trim().length === 0) {
      throw new FsError('file_path must be a non-empty string', 'FS_NOT_FOUND')
    }
    const absolute = isPosixAbsolute(path) || isWindowsAbsolute(path) ? path : joinPosix(this.cwd, path)
    try {
      return toLinuxPath(absolute, this.distro)
    } catch (error) {
      throw new FsError(String(error && error.message ? error.message : error), 'FS_IO_ERROR')
    }
  }

  /**
   * Resolve one path to its stable identity in the distro.
   *
   * A relative path is joined onto the caller's `cwd` — or this provider's
   * configured cwd — BEFORE translation, because the cwd may itself be spelled
   * in the host's naming system and joining two different naming systems
   * produces nonsense.
   * @param path - the caller's path.
   * @param opts - optional cwd and abort signal.
   * @returns the target pair the seam hands back to consumers.
   */
  async resolve(path, opts) {
    if (opts?.signal?.aborted) throw new FsError('resolve aborted', 'FS_ABORTED')
    const display = typeof path === 'string' ? path : String(path)
    if (typeof path !== 'string' || path.trim().length === 0) {
      throw new FsError('file_path must be a non-empty string', 'FS_NOT_FOUND')
    }
    const base = isPosixAbsolute(path) || isWindowsAbsolute(path) ? undefined : (opts?.cwd ?? this.cwd)
    const absolute = base === undefined ? path : joinHostPath(base, path)
    const target = this.toLinux(absolute)
    const data = await this.bridge.call({ op: 'resolve', path: target, display }, opts?.signal)
    return { targetKey: data.targetKey, displayPath: display }
  }

  /**
   * File metadata with the seam's version identity.
   * @param target - the resolved target.
   * @param signal - abort signal.
   * @returns the info, or undefined when the file is absent.
   */
  async stat(target, signal) {
    const data = await this.bridge.call({ op: 'stat', target: String(target.targetKey), display: target.displayPath }, signal)
    return data.info === null ? undefined : infoOf(data.info)
  }

  /**
   * Metadata WITHOUT following the final symlink.
   * @param path - the caller's path.
   * @param opts - optional cwd.
   * @param signal - abort signal.
   * @returns the info, or undefined when the entry is absent.
   */
  async lstat(path, opts, signal) {
    const target = await this.resolve(path, opts)
    const data = await this.bridge.call({ op: 'lstat', target: String(target.targetKey), display: target.displayPath }, signal)
    return data.info === null ? undefined : infoOf(data.info)
  }

  /**
   * Read a whole regular UTF-8 text file.
   * @param target - the resolved target.
   * @param signal - abort signal.
   * @returns the file text, byte-for-byte.
   */
  async readText(target, signal) {
    const data = await this.bridge.call({ op: 'read', target: String(target.targetKey), display: target.displayPath }, signal)
    return data.text
  }

  /**
   * Stream a whole regular UTF-8 text file.
   *
   * Text chunking is a consumer concern in this backend: the seam allows any
   * chunk boundaries, and the whole text is one chunk.
   * @param target - the resolved target.
   * @param signal - abort signal.
   * @returns an async iterable of decoded text.
   */
  streamText(target, signal) {
    return this.readText(target, signal).then((text) => (async function* once() { yield text })())
  }

  /**
   * Read a whole regular file as raw bytes.
   * @param target - the resolved target.
   * @param signal - abort signal.
   * @param maxBytes - inclusive byte cap.
   * @returns the raw content.
   */
  async readBytes(target, signal, maxBytes = Number.MAX_SAFE_INTEGER) {
    const data = await this.bridge.call({ op: 'readBytes', target: String(target.targetKey), display: target.displayPath }, signal)
    const buffer = Buffer.from(String(data.base64), 'base64')
    if (buffer.length > maxBytes) {
      throw new FsError(`cannot read "${target.displayPath}": content exceeds the ${maxBytes}-byte limit`, 'FS_TOO_LARGE')
    }
    return buffer
  }

  /**
   * Write one file atomically, under the calling session's policy.
   * @param target - the resolved target.
   * @param content - the full new content.
   * @param expected - the write intent guarding the write.
   * @param signal - abort signal.
   * @param sandboxPolicy - the per-call policy; omit for the deployment's.
   * @returns the write outcome.
   */
  async writeText(target, content, expected, signal, sandboxPolicy) {
    const checked = await this.checkedTarget(target, sandboxPolicy)
    const data = await this.bridge.call({
      op: 'write',
      target: String(checked.targetKey),
      display: checked.displayPath,
      content,
      ...(expected === undefined ? {} : { expected }),
    }, signal)
    return {
      operation: data.operation,
      version: data.info === null ? `missing:${String(checked.targetKey)}` : data.info.version,
      before: null,
      after: content,
    }
  }

  /**
   * Edit one file by literal search/replace, atomically and under policy.
   * @param target - the resolved target.
   * @param edit - the literal edit request.
   * @param expected - the version guard.
   * @param signal - abort signal.
   * @param sandboxPolicy - the per-call policy; omit for the deployment's.
   * @returns the edit outcome.
   */
  async editText(target, edit, expected, signal, sandboxPolicy) {
    const checked = await this.checkedTarget(target, sandboxPolicy)
    const data = await this.bridge.call({
      op: 'edit',
      target: String(checked.targetKey),
      display: checked.displayPath,
      oldString: edit.oldString,
      newString: edit.newString,
      replaceAll: edit.replaceAll === true,
      ...(expected === undefined ? {} : { expected }),
    }, signal)
    return {
      version: data.info === null ? `missing:${String(checked.targetKey)}` : data.info.version,
      before: data.before,
      after: data.after,
    }
  }

  /**
   * List a directory, deriving each child's target from the parent's LINUX key.
   * @param target - the resolved directory.
   * @param signal - abort signal.
   * @returns the entries in stable name order.
   */
  async listDir(target, signal) {
    const data = await this.bridge.call({ op: 'list', target: String(target.targetKey), display: target.displayPath }, signal)
    return data.entries.map((entry) => ({
      name: entry.name,
      type: entry.type,
      target: { targetKey: entry.targetKey, displayPath: joinPosix(target.displayPath, entry.name) },
      ...(entry.version === undefined ? {} : { version: entry.version }),
      ...(entry.size === undefined ? {} : { size: entry.size }),
    }))
  }

  /**
   * Whether one target contains another.
   *
   * Containment is evaluated on the LINUX keys, because that is the filesystem
   * the operations actually touch; comparing the displayed spellings would
   * compare two different naming systems.
   * @param parent - the candidate container.
   * @param child - the candidate descendant.
   * @returns true when the child is the parent or lies beneath it.
   */
  contains(parent, child) {
    return isLexicallyUnder(String(child.targetKey), String(parent.targetKey))
  }

  /**
   * The path an execution world should use for one target.
   * @param target - the resolved target.
   * @returns the Linux path.
   */
  processPath(target) {
    return String(target.targetKey)
  }

  /**
   * Map an absolute HOST path into this execution world when both identify the
   * same file. Only a path this executor can express in its own distro maps.
   * @param hostPath - an absolute path in the harness host.
   * @returns the Linux path, or undefined when it is not reachable here.
   */
  processPathFromHostPath(hostPath) {
    try {
      return this.toLinux(hostPath)
    } catch {
      return undefined
    }
  }

  /**
   * A `file:` URL for one target, in the distro's spelling.
   * @param target - the resolved target.
   * @returns the URL.
   */
  fileUrl(target) {
    return 'file://' + encodePosixPath(String(target.targetKey))
  }

  /**
   * Enforce the per-call policy against a mutation and return the EXACT target
   * the mutation must use, so the checked identity is the mutated one.
   *
   * `read-only` denies every mutation; `workspace-write` allows a mutation only
   * when the target resolves under the policy's workspace root (or a platform
   * temp area, which on this backend is the distro's `/tmp`); `danger-full-access`
   * returns the target unfenced. A refusal throws `FS_SANDBOX_DENIED`, which
   * `dsh-tool-fs` maps to the model-facing `[sandbox: …]` marker and the
   * escalation hint.
   * @param target - the resolved target.
   * @param sandboxPolicy - the per-call policy; omit for the deployment's.
   * @returns the target the mutation must use.
   * @throws {FsError} `FS_SANDBOX_DENIED` when the policy refuses.
   */
  async checkedTarget(target, sandboxPolicy) {
    const policy = sandboxPolicy ?? this.policy()
    const mode = policy?.mode ?? UNCONFINED_MODE
    if (mode === UNCONFINED_MODE) return target
    if (mode === 'read-only') {
      throw new FsError(`cannot write "${target.displayPath}": file access denied under read-only mode`, 'FS_SANDBOX_DENIED')
    }
    // workspace-write: re-resolve NOW so a concurrently swapped symlink is
    // reflected, then require containment under one of the writable roots.
    const fresh = await this.resolve(target.displayPath)
    const roots = this.writableLinuxRoots(policy)
    for (const root of roots) {
      if (isLexicallyUnder(String(fresh.targetKey), root)) return fresh
    }
    throw new FsError(`cannot write "${target.displayPath}": file access denied under workspace-write mode`, 'FS_SANDBOX_DENIED')
  }

  /** The deployment policy, or undefined when no policy service is reachable. */
  policy() {
    const service = this.ctx.get('sandboxPolicy')
    return service === undefined ? undefined : service.resolve()
  }

  /**
   * The writable roots for one policy, in the distro's spelling.
   *
   * `writableRoots` is the shared derivation the official seatbelt profile and
   * filesystem fence also use, so "what workspace-write means" cannot drift
   * between the shell and the file tools. Two of its entries need care here:
   *
   * - Its literal `/tmp` is the DISTRO's `/tmp`, and it is kept: `/tmp` in this
   *   execution world is the distro's ephemeral area, which is exactly what the
   *   mode promises.
   * - Its `os.tmpdir()` entry is the HOST's temp directory. Translated
   *   mechanically it becomes something like `/mnt/c/Users/.../Temp`, which is
   *   a Windows directory exposed through drvfs — NOT a temporary area of this
   *   execution world. Granting it would hand `workspace-write` a writable path
   *   outside the workspace that the mode never intended, so it is dropped
   *   unless it actually resolves to `/tmp`.
   *
   * @param policy - the resolved policy.
   * @returns deduplicated Linux roots.
   */
  writableLinuxRoots(policy) {
    const roots = new Set(['/tmp'])
    for (const root of writableRoots(policy)) {
      if (root === '/tmp') continue
      let linux
      try {
        linux = this.toLinux(root)
      } catch {
        // A root this distro cannot express grants nothing here.
        continue
      }
      // Of the translated entries, only the DISTRO's own ephemeral area is kept.
      // A host temp path that merely looks like a temp path is not a temporary
      // area of this execution world, and granting it would hand
      // `workspace-write` a writable directory outside the workspace that the
      // mode never intended. The workspace root is added separately, below.
      if (linux === '/tmp' || linux.startsWith('/tmp/')) roots.add(linux)
    }
    try {
      roots.add(this.toLinux(policy.workspaceRoot))
    } catch {
      // A workspace this distro cannot express grants nothing here.
    }
    return [...roots]
  }
}

/** Map one helper info object onto the seam's metadata shape. */
function infoOf(info) {
  return { version: info.version, type: info.type, size: info.size }
}

/** Whether a path is absolute in POSIX terms. */
function isPosixAbsolute(path) {
  return path.startsWith('/')
}

/** Whether a path is absolute in Windows terms, including UNC. */
function isWindowsAbsolute(path) {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')
}

/** Join a POSIX base and a relative suffix. */
function joinPosix(base, suffix) {
  if (suffix.startsWith('/')) return suffix
  const trimmed = base.endsWith('/') ? base.slice(0, -1) : base
  return `${trimmed}/${suffix}`
}

/**
 * Join a base and a relative suffix while PRESERVING the base's spelling.
 *
 * `D:\ws` plus `a/b.txt` must become `D:\ws\a/b.txt` and not a POSIX join, so
 * the result still translates as the Windows path it is.
 */
function joinHostPath(base, suffix) {
  if (isPosixAbsolute(base)) return joinPosix(base, suffix)
  const separator = base.includes('\\') ? '\\' : '/'
  const trimmed = base.endsWith('/') || base.endsWith('\\') ? base.slice(0, -1) : base
  return `${trimmed}${separator}${suffix.split('/').join(separator)}`
}

/** Whether `path` is `root` or lies beneath it, comparing POSIX components. */
function isLexicallyUnder(path, root) {
  const normalizedRoot = root.length > 1 && root.endsWith('/') ? root.slice(0, -1) : root
  if (path === normalizedRoot) return true
  const parent = normalizedRoot === '/' ? '/' : `${normalizedRoot}/`
  return path.startsWith(parent)
}

/** Percent-encode one POSIX path for a `file:` URL, preserving separators. */
function encodePosixPath(path) {
  return path.split('/').map((segment) => encodeURIComponent(segment)).join('/')
}

export default WslFileSystem
