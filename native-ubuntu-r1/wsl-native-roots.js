// Additional-writable-root policy for the WSL execution world.
//
// DSH 0.2.2 added `additionalWritableRoots` to `ctx.sandboxPolicy`. The host
// validates those entries with the HOST filesystem (`node:fs`, Windows
// semantics). This preset's execution world is the distro's filesystem, so a
// host-side validation either rejects valid Linux directories or, worse, admits
// a Windows spelling that the Linux side never sees. This module owns the
// execution-world half of that policy:
//
//   - translate a configured grant (Linux path, Windows drive path, or this
//     distro's UNC path) into the distro's spelling;
//   - reject ambiguous, relative, NUL, network, protected and pseudo-filesystem
//     grants with one clear error instead of silently dropping them;
//   - merge configured grants with grants the HOST policy already carries;
//   - derive the mode with the documented precedence (per-call approval, then
//     the session's explicit permission event, then the preset default).
//
// Everything here is pure: no I/O, no `node:fs`, no host globals. The enforcing
// layers (bubblewrap profile builder and the in-distro filesystem helper) do the
// physical checks — existence, directory-ness, realpath identity — in the
// distro, where those facts actually exist.
//
// HARD RULE: a grant is never replaced by a broader one. A malformed grant
// fails the call; it does not degrade to `danger-full-access`, to the workspace
// root, or to the host's mode.

import { posix } from 'node:path'
import { PathTranslationError, toLinuxPath } from './wsl-native-path.js'

/** The three file-effect modes this preset understands. */
export const SANDBOX_MODES = Object.freeze(['read-only', 'workspace-write', 'danger-full-access'])

/** The preset default when neither the row config nor an explicit session choice names a mode. */
export const DEFAULT_MODE = 'workspace-write'

/**
 * Top-level roots a grant may never name.
 *
 * These are either pseudo-filesystems whose contents are kernel state, the
 * system's own read-only install roots, or an area this mode already provides
 * (the ephemeral `/tmp`). Granting any of them turns a narrow authorization
 * into a system-wide one, which is exactly what `additionalWritableRoots` must
 * not become. Subdirectories such as `/usr/local/share` are also refused for
 * the install roots because they share the same trust boundary.
 */
export const PROTECTED_EXECUTION_ROOTS = Object.freeze([
  '/proc',
  '/sys',
  '/dev',
  '/run',
  '/init',
  '/boot',
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib32',
  '/lib64',
  '/var/lib',
  '/tmp',
])

/** Raised when one configured grant cannot be expressed as a safe Linux root. */
export class WritableRootError extends Error {
  /**
   * @param {string} path - the rejected grant, as configured.
   * @param {string} detail - why it cannot be used.
   */
  constructor(path, detail) {
    super(`Invalid additional writable directory ${JSON.stringify(path)}: ${detail}`)
    this.name = 'WritableRootError'
    this.path = path
  }
}

/** Whether `path` is `root` or lies beneath it, comparing POSIX components. */
export function isLexicallyUnder(path, root) {
  const normalized = root.length > 1 && root.endsWith('/') ? root.slice(0, -1) : root
  return path === normalized || path.startsWith(normalized === '/' ? '/' : normalized + '/')
}

/**
 * Whether a Linux path is a protected top-level root or inside one.
 * @param path - an absolute Linux path.
 * @returns true when the path cannot be granted.
 */
export function isProtectedExecutionRoot(path) {
  return path === '/' || PROTECTED_EXECUTION_ROOTS.some(root => isLexicallyUnder(path, root))
}

/** Reject a grammar a later layer would have to guess at. */
function assertPathGrammar(value, subject) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new WritableRootError(String(value), subject + ' must be a non-empty string')
  }
  if (value.includes('\0') || /[\r\n]/.test(value)) {
    throw new WritableRootError(value, subject + ' must not contain NUL or newline characters')
  }
}

/** Whether a value starts with a Windows drive prefix (`C:`), absolute or not. */
function isDrivePrefixed(value) {
  return /^[A-Za-z]:/.test(value)
}

/** Whether a value is a Windows absolute path this translator understands. */
function isWindowsAbsolute(value) {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')
}

/**
 * Translate one configured grant into the distro's absolute spelling.
 *
 * Accepted spellings:
 * - `/home/user/project` — already Linux;
 * - `C:\Users\me\AppData\...` — mapped to `/mnt/c/Users/me/AppData/...`;
 * - `\\wsl.localhost\<this distro>\home\user\x` — mapped to `/home/user/x`.
 *
 * Relative paths, drive-relative paths (`C:foo`), network paths other than the
 * WSL UNC namespaces, other distros' UNC paths, `..` components, duplicate
 * separators and protected roots are refused. Nothing is guessed or dropped.
 * @param value - the configured grant.
 * @param options - distro name and a short subject for the diagnostic.
 * @returns the normalized absolute Linux path.
 * @throws {WritableRootError} when the grant cannot be used.
 */
export function translateWritableRoot(value, { distro, subject = 'additionalWritableRoots entry' } = {}) {
  assertPathGrammar(value, subject)
  const linuxInput = value.startsWith('/')
  if (!linuxInput && !isWindowsAbsolute(value)) {
    if (isDrivePrefixed(value)) {
      throw new WritableRootError(value, 'drive-relative paths are ambiguous; use an absolute Windows path such as C:\\dir or a Linux path')
    }
    throw new WritableRootError(value, 'must be an absolute Linux path or an absolute Windows path; relative grants are not supported')
  }
  if (value.startsWith('//')) throw new WritableRootError(value, 'network paths are not supported; use a Linux path or this distro\'s UNC path')
  let linux
  try {
    linux = toLinuxPath(value, distro)
  } catch (error) {
    if (error instanceof PathTranslationError) throw new WritableRootError(value, error.message)
    throw error
  }
  if (typeof linux !== 'string' || !linux.startsWith('/') || linux.startsWith('//') || linux.includes('\\')) {
    throw new WritableRootError(value, 'cannot be expressed as an absolute Linux path in this distro')
  }
  // A single trailing separator is harmless; normalize it before component checks.
  const trimmed = linux.length > 1 && linux.endsWith('/') ? linux.slice(0, -1) : linux
  if (trimmed === '/') throw new WritableRootError(value, 'the filesystem root cannot be granted')
  const segments = trimmed.split('/')
  if (segments.some(segment => segment === '..')) {
    throw new WritableRootError(value, 'must not contain ".." components')
  }
  if (segments.some((segment, index) => segment === '' && index !== 0)) {
    throw new WritableRootError(value, 'must not contain duplicate path separators')
  }
  const normalized = posix.normalize(trimmed)
  if (normalized === '/') throw new WritableRootError(value, 'the filesystem root cannot be granted')
  if (isProtectedExecutionRoot(normalized)) {
    throw new WritableRootError(value, 'refusing to grant a system, pseudo-filesystem or ephemeral temporary root; name a project or user directory instead')
  }
  return normalized
}

/**
 * Translate and de-duplicate one configured grant list.
 * @param roots - the configured values.
 * @param options - distro name and diagnostic subject.
 * @returns the normalized Linux grants, preserving first-seen order.
 * @throws {WritableRootError} for a non-array value or any invalid entry.
 */
export function translateWritableRoots(roots, options = {}) {
  if (roots === undefined || roots === null) return []
  if (!Array.isArray(roots)) throw new WritableRootError(String(roots), 'must be an array of absolute paths')
  const seen = new Set()
  const result = []
  for (const root of roots) {
    const linux = translateWritableRoot(root, options)
    if (seen.has(linux)) continue
    seen.add(linux)
    result.push(linux)
  }
  return result
}

/**
 * Validate an already-Linux grant produced by this preset (not host input).
 * @param root - the Linux path.
 * @returns the normalized path.
 * @throws {WritableRootError} when the value is malformed or protected.
 */
export function assertLinuxWritableRoot(root) {
  if (typeof root !== 'string' || !root.startsWith('/') || root.startsWith('//') || root.includes('\\') ||
      root.includes('\0') || /[\r\n]/.test(root)) {
    throw new WritableRootError(String(root), 'must be an absolute Linux path')
  }
  const trimmed = root.length > 1 && root.endsWith('/') ? root.slice(0, -1) : root
  const segments = trimmed.split('/')
  if (segments.some((segment, index) => segment === '..' || (segment === '' && index !== 0))) {
    throw new WritableRootError(root, 'must not contain ".." or duplicate separators')
  }
  const normalized = posix.normalize(trimmed)
  if (normalized === '/' || isProtectedExecutionRoot(normalized)) {
    throw new WritableRootError(root, 'refusing to grant a system, pseudo-filesystem or ephemeral temporary root')
  }
  return normalized
}

/**
 * Translate the session workspace root into the distro's spelling.
 *
 * The workspace root is the Session's immutable (original) cwd, so this is a
 * boundary value, not a grant: it may legitimately be a symlink and it is not
 * subject to the protected-root policy. It must still be absolute and free of
 * NUL/newline characters.
 * @param value - the host cwd or configured default workdir.
 * @param distro - the selected distro.
 * @returns the normalized absolute Linux path.
 */
export function translateWorkspaceRoot(value, distro) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || /[\r\n]/.test(value)) {
    throw new WritableRootError(String(value), 'workspace root must be a non-empty absolute path')
  }
  const linux = toLinuxPath(value, distro)
  if (typeof linux !== 'string' || !linux.startsWith('/') || linux.startsWith('//') || linux.includes('\\')) {
    throw new WritableRootError(value, 'workspace root cannot be expressed as an absolute Linux path')
  }
  const trimmed = linux.length > 1 && linux.endsWith('/') ? linux.slice(0, -1) : linux
  return posix.normalize(trimmed)
}

/**
 * Derive the complete policy for one WSL capability call.
 *
 * Precedence is deliberate and documented:
 * 1. `request.mode` — an approved escalation for this exact call;
 * 2. the Session's last explicit `sandbox/mode` event — the user's permission
 *    selection, which this preset must never override;
 * 3. `config.defaultMode` — this preset's deployment default
 *    (`workspace-write` unless the row configuration says otherwise).
 *
 * The host deployment default is intentionally not consulted: the preset
 * supplies the default for its own execution world. Additional grants are
 * translated to Linux spellings and attached only under `workspace-write`
 * (they grant nothing under the other two modes). A malformed grant throws;
 * it is never dropped, widened or replaced by the host's grant list.
 * @param hostPolicy - the host policy object from `ctx.sandboxPolicy.resolve(request)`.
 * @param request - the policy request (`session`, optional approved `mode`).
 * @param config - distro, default workdir, default mode and pre-translated configured roots.
 * @param overrideOf - reads the Session's explicit mode event, or undefined.
 * @returns the policy object this execution world consumes.
 */
export function resolveWslPolicy(hostPolicy, request = {}, config = {}, overrideOf) {
  const host = hostPolicy !== null && typeof hostPolicy === 'object' ? hostPolicy : {}
  const defaultMode = config.defaultMode ?? DEFAULT_MODE
  if (!SANDBOX_MODES.includes(defaultMode)) {
    throw new WritableRootError(defaultMode, 'defaultMode must be one of ' + SANDBOX_MODES.join(', '))
  }
  const sessionMode = request.session === undefined ? undefined : overrideOf?.(request.session)
  const mode = request.mode ?? sessionMode ?? defaultMode
  if (!SANDBOX_MODES.includes(mode)) {
    throw new WritableRootError(String(mode), 'resolved sandbox mode is not recognized')
  }
  const hostCwd = request.session?.header?.cwd
  const workspaceRoot = translateWorkspaceRoot(hostCwd ?? config.defaultWorkdir, config.distro)
  const additional = []
  for (const root of host.additionalWritableRoots ?? []) {
    additional.push(translateWritableRoot(root, {
      distro: config.distro,
      subject: 'host sandboxPolicy.additionalWritableRoots entry',
    }))
  }
  for (const root of config.configuredRoots ?? []) {
    additional.push(assertLinuxWritableRoot(root))
  }
  const policy = { ...host, mode, workspaceRoot }
  if (mode === 'workspace-write' && additional.length > 0) {
    policy.additionalWritableRoots = [...new Set(additional)]
  } else {
    delete policy.additionalWritableRoots
  }
  return policy
}
