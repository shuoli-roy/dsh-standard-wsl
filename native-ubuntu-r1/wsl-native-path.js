// Path translation for the WSL execution world, plus the DSH_* path allow-list.
//
// A Windows DSH process and the Linux distro it drives disagree about how every
// path is spelled, and the disagreement runs in both directions:
//
//   - A workdir or environment value the host resolved (`D:\a\b`,
//     `C:\Users\me\...`, `\\wsl.localhost\Ubuntu\home\me\x`) must become the
//     path the distro sees (`/mnt/d/a/b`, `/mnt/c/Users/me/...`,
//     `/home/me/x`).
//   - Anything already POSIX (`/home/me/x`) passes through untouched, because a
//     session workspace may itself live inside the distro.
//
// This module is deliberately free of I/O and of `this`: it is pure functions
// over strings so `wsl-path.test.mjs` can pin every edge case — spaces,
// Unicode, a drive ROOT, the UNC namespaces, and the failure modes — without a
// distro in the loop.

/**
 * The UNC namespaces Windows uses to expose a distro's filesystem.
 *
 * Both spellings name the same thing: `\\wsl$\<distro>\p` is the legacy form
 * and `\\wsl.localhost\<distro>\p` the current one.
 */
import { posix } from 'node:path'

const UNC_PREFIXES = ['\\\\wsl.localhost\\', '\\\\wsl$\\']

/**
 * Raised when a path cannot be expressed inside the distro.
 *
 * A caller must not receive a plausible-looking wrong path: interpreting
 * another distro's UNC path as this distro's would silently aim a command at the
 * wrong filesystem, which is worse than refusing.
 */
class PathTranslationError extends Error {
  /**
   * @param {string} message - what could not be translated and why.
   */
  constructor(message) {
    super(message)
    this.name = 'PathTranslationError'
  }
}

/**
 * Translate one Windows path into the path the distro sees.
 *
 * - `<drive>:\a\b` and `<drive>:/a/b` become `/mnt/<drive>/a/b`; the drive
 *   letters are lowercased because Linux mount points are.
 * - `\\wsl.localhost\<distro>\a\b` and `\\wsl$\<distro>\a\b` become `/a/b`, but
 *   only when `<distro>` is the distro this executor runs in. A UNC path naming
 *   a DIFFERENT distro is refused rather than silently reinterpreted.
 * - Anything else — including every already-POSIX path — is returned unchanged,
 *   so a workspace inside the distro keeps working.
 *
 * @param path - the Windows- or Linux-shaped path.
 * @param distro - this executor's distro name, or undefined when unknown; a
 *   UNC path is then accepted without checking its distro component.
 * @returns the equivalent path inside the distro.
 * @throws {PathTranslationError} when a UNC path names another distro.
 */
function toLinuxPath(path, distro) {
  if (typeof path !== 'string' || path.includes('\0')) throw new PathTranslationError('WSL path must be a NUL-free string')
  for (const prefix of UNC_PREFIXES) {
    if (!path.toLowerCase().startsWith(prefix.toLowerCase())) continue
    const remainder = path.slice(prefix.length)
    const separator = remainder.indexOf('\\')
    if (separator < 0) {
      throw new PathTranslationError(
        `wsl-bash: cannot translate "${path}": a ${prefix.trimEnd()} path must name a directory inside the distro`,
      )
    }
    const named = remainder.slice(0, separator)
    if (distro !== undefined && distro.length > 0 && named.toLowerCase() !== distro.toLowerCase()) {
      throw new PathTranslationError(
        `wsl-bash: cannot translate "${path}": it names the "${named}" distro, but this executor runs in "${distro}"`,
      )
    }
    return `/${remainder.slice(separator + 1).split('\\').join('/')}`
  }
  if (path.startsWith('\\\\') || path.startsWith('//')) throw new PathTranslationError('Unsupported network path: ' + path)
  if (/^[A-Za-z]:[^\\/]/.test(path) || /^[A-Za-z]:$/.test(path)) throw new PathTranslationError('Ambiguous drive-relative path: ' + path)
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(path)
  if (drive === null) return path
  const rest = drive[2].split('\\').join('/')
  const root = `/mnt/${drive[1].toLowerCase()}`
  return rest.length === 0 ? root : `${root}/${rest}`
}

/**
 * The `DSH_*` variables whose VALUE is a path on the Windows side and therefore
 * has to be translated before a Linux command reads it.
 *
 * This is a fixed allow-list, not a guess: it names exactly the path-valued
 * variables the installed harness produces, read from the code that produces
 * them rather than inferred from a value's shape.
 *
 * | Variable | Producer | Path-valued |
 * | --- | --- | --- |
 * | `DSH_HOME` | `dsh-shell-env` built-in, via `resolveDshHome()` | yes |
 * | `DSH_PROFILE_DIR` | `dsh-shell-env` built-in, the profile directory | yes |
 * | `DSH_INSTALL_DIR` | `dsh-shell-env` built-in, the `@deepseek-ai/dsh` CLI directory | yes |
 * | `DSH_NODE_EXECUTABLE` | `dsh-shell-env` built-in, the Electron/Node executable | yes |
 * | `DSH_SESSION_JSONL` | `dsh-shell-env` `session-persistence` contributor (pre-0.4.0) | yes |
 * | `DSH_SHELL` | `dsh-shell-env` built-in marker (`"1"`) | no |
 * | `DSH_SESSION_ID` | `dsh-shell-env` built-in, from the session header | no |
 * | `DSH_PROFILE` | `dsh-shell-env` built-in, the profile name | no |
 * | `DSH_WEB_URL` | `dsh-web-app` contributor, an `http://` URL | no |
 *
 * DSH 0.4.0 added `DSH_PROFILE_DIR`, `DSH_INSTALL_DIR` and
 * `DSH_NODE_EXECUTABLE` to the shell environment and dropped
 * `DSH_SESSION_JSONL`; the list keeps translating the old key harmlessly so a
 * session restored under an older launcher still sees a Linux path.
 *
 * A variable this build does not know is left alone: an unknown value is more
 * likely to be a token, a flag, or a URL than a path, and mangling one would be
 * a silent correctness bug in the other direction.
 */
const PATH_VALUED_DSH_KEYS = new Set([
  'DSH_HOME',
  'DSH_PROFILE_DIR',
  'DSH_INSTALL_DIR',
  'DSH_NODE_EXECUTABLE',
  'DSH_SESSION_JSONL',
])

/**
 * Whether one `DSH_*` key carries a path value that must be translated.
 * @param key - the environment variable name.
 * @returns true when the key is on the path-valued allow-list.
 */
function isPathValuedDshKey(key) {
  return PATH_VALUED_DSH_KEYS.has(key)
}

/**
 * Rewrite the path-valued `DSH_*` entries of one environment map.
 *
 * Only allow-listed keys are touched, and only their values; every other entry
 * is copied through by reference-equal value. A key whose value is absent or
 * empty is left as it is, because translating nothing would invent a path.
 *
 * @param env - the environment the executor is about to hand to the spawn.
 * @param distro - this executor's distro name, for UNC validation.
 * @returns a new environment with the path-valued entries translated.
 * @throws {PathTranslationError} when a path-valued entry names another distro.
 */
function localizeDshPaths(env, distro) {
  const localized = { ...env }
  for (const key of Object.keys(localized)) {
    if (!isPathValuedDshKey(key)) continue
    const value = localized[key]
    if (typeof value !== 'string' || value.length === 0) continue
    localized[key] = toLinuxPath(value, distro)
  }
  return localized
}

/**
 * Raised when a Linux path cannot be expressed as a Windows path.
 * A caller must not receive a plausible-looking path that Windows would open
 * somewhere else; refusing is the safe outcome.
 */
class WindowsPathError extends Error {
  /**
   * @param message - what could not be expressed and why.
   */
  constructor(message) {
    super(message)
    this.name = 'WindowsPathError'
  }
}

/**
 * Translate an absolute Linux path into the Windows spelling that reaches the
 * same file: `/mnt/<drive>/...` becomes `C:\\...`, and any other Linux path
 * becomes `\\\\wsl.localhost\\<distro>\\...`.
 *
 * A drive mount maps only for a real single-letter `mnt` mount. A path with a
 * backslash, NUL, `..` component or `//` prefix is refused: Windows cannot
 * represent those Linux names unambiguously. The selected distro name is
 * required for non-`/mnt` paths.
 * @param linuxPath - the absolute Linux path.
 * @param distro - the selected distro name, used for the UNC share.
 * @returns the equivalent Windows path.
 * @throws {WindowsPathError} when the path cannot be expressed.
 */
function toWindowsPath(linuxPath, distro) {
  if (typeof linuxPath !== 'string' || linuxPath.length === 0 || linuxPath.includes('\0')) {
    throw new WindowsPathError('Linux path must be a non-empty string without NUL')
  }
  if (!linuxPath.startsWith('/')) throw new WindowsPathError('Linux path must be absolute: ' + linuxPath)
  if (linuxPath.startsWith('//')) throw new WindowsPathError('Network-style Linux paths are not supported: ' + linuxPath)
  if (linuxPath.includes('\\')) throw new WindowsPathError('A Linux file name containing a backslash cannot be expressed in Windows: ' + linuxPath)
  if (linuxPath.split('/').includes('..')) throw new WindowsPathError('Linux path must not contain "..": ' + linuxPath)
  const normalized = posix.normalize(linuxPath)
  const mount = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(normalized)
  if (mount !== null) {
    const rest = mount[2] === undefined ? '' : mount[2].split('/').filter(segment => segment.length > 0).join('\\')
    return mount[1].toUpperCase() + ':\\' + rest
  }
  if (typeof distro !== 'string' || distro.length === 0 || /[\\/]/.test(distro)) {
    throw new WindowsPathError('The selected WSL distro is required to express this Linux path as a UNC path')
  }
  const suffix = normalized === '/' ? '' : normalized.split('/').filter(segment => segment.length > 0).join('\\')
  return '\\\\wsl.localhost\\' + distro + (suffix.length === 0 ? '' : '\\' + suffix)
}

/**
 * Convert one absolute path in either direction.
 * @param input - an absolute Linux path, a Windows drive path or a UNC path.
 * @param distro - the selected distro name.
 * @returns the input, its Linux spelling and its Windows spelling.
 * @throws {PathTranslationError|WindowsPathError} when the input is ambiguous or
 *   cannot be expressed in the requested direction.
 */
function translatePathPair(input, distro) {
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new PathTranslationError('path must be a non-empty string')
  }
  const value = input.trim()
  if (value.startsWith('/')) {
    if (value.startsWith('//')) throw new PathTranslationError('Network-style Linux paths are not supported: ' + value)
    if (value.split('/').includes('..')) throw new PathTranslationError('Linux path must not contain "..": ' + value)
    const linux = posix.normalize(value)
    return { input: value, direction: 'to-windows', linux, windows: toWindowsPath(linux, distro) }
  }
  if (/^[A-Za-z]:/.test(value) || value.startsWith('\\\\')) {
    const linux = toLinuxPath(value, distro)
    return { input: value, direction: 'to-linux', linux, windows: toWindowsPath(linux, distro) }
  }
  throw new PathTranslationError('path must be absolute: a Linux path starting with "/", a drive path such as C:\\dir, or a \\\\wsl.localhost\\<distro>\\... UNC path')
}

/**
 * Render the model/user-facing result of one path conversion.
 * @param input - the requested path.
 * @param distro - the selected distro name.
 * @returns a three-line result naming both spellings.
 */
function renderPathCommand(input, distro) {
  const pair = translatePathPair(input, distro)
  return 'Input: ' + pair.input + '\nLinux: ' + pair.linux + '\nWindows: ' + pair.windows
}

export {
  PATH_VALUED_DSH_KEYS,
  PathTranslationError,
  WindowsPathError,
  isPathValuedDshKey,
  localizeDshPaths,
  renderPathCommand,
  toLinuxPath,
  toWindowsPath,
  translatePathPair,
}
