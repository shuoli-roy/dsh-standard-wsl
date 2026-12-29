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
function toLinuxPath(path, distro = 'Ubuntu') {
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
 * | `DSH_SESSION_JSONL` | `dsh-shell-env` `session-persistence` contributor | yes |
 * | `DSH_SHELL` | `dsh-shell-env` built-in marker (`"1"`) | no |
 * | `DSH_SESSION_ID` | `dsh-shell-env` built-in, from the session header | no |
 * | `DSH_WEB_URL` | `dsh-web-app` contributor, an `http://` URL | no |
 *
 * A variable this build does not know is left alone: an unknown value is more
 * likely to be a token, a flag, or a URL than a path, and mangling one would be
 * a silent correctness bug in the other direction.
 */
const PATH_VALUED_DSH_KEYS = new Set(['DSH_HOME', 'DSH_SESSION_JSONL'])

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

export {
  PATH_VALUED_DSH_KEYS,
  PathTranslationError,
  isPathValuedDshKey,
  localizeDshPaths,
  toLinuxPath,
}
