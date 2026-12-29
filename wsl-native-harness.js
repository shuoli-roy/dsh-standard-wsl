// Locate the harness packages this preset's own plugins extend and share.
//
// WHY A RESOLVER AND NOT A BARE SPECIFIER
//
// A bundle lives outside the dsh installation, so Node's upward `node_modules`
// walk never reaches the installed harness and a bare package name cannot
// resolve from these modules. The packages must also be the SAME instances the
// running host composed: a second copy of `FileSystem` or `LocalBashExecutor`
// would not be the class the host's seams and tools were built against.
//
// The install root is therefore DERIVED from the running process — never
// hardcoded — and every candidate is tried in order:
//
//   1. `DSH_WSL_HARNESS_ROOT`, an explicit override for unusual deployments;
//   2. the Desktop app's packed installation beside the Electron executable;
//   3. the installation that owns this process, found by walking up from the
//      host's own entry script (`process.argv[1]`) to the `node_modules` that
//      holds `@deepseek-ai/dsh-fs`;
//   4. `$DSH_HOME/profiles/node_modules`, the flat layout older installs use.
//
// Electron's main process reads `app.asar` paths through its patched `fs`, and
// its ESM loader imports from them; importing the same file URL returns the
// same module instance, so the classes stay identical rather than merely
// equivalent.

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Harness home: `$DSH_HOME`, or `~/.dsh` when unset or blank. */
const DSH_HOME =
  process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')

/**
 * Where a candidate root keeps the harness packages. Both shapes occur: an
 * install ROOT holds them under `node_modules/`, while the legacy candidate IS
 * a `node_modules` directory already.
 */
const ENTRY_TAILS = [
  ['node_modules', '@deepseek-ai', 'dsh-fs', 'lib', 'index.js'],
  ['@deepseek-ai', 'dsh-fs', 'lib', 'index.js'],
]

/** The error that made the last candidate fail, for the final diagnostic. */
let lastError

/** Where each harness package was actually loaded from, for diagnostics and tests. */
const resolutions = new Map()

/**
 * The install root the harness packages came from.
 * @returns the winning root as an absolute path, or undefined before they load.
 */
export function harnessInstallRoot() {
  for (const entry of resolutions.values()) return entry.root
  return undefined
}

/**
 * The file URL one harness package was loaded from — the same URL the host used,
 * which is what makes a second import return the host's own instance.
 * @param name - the package name, e.g. `@deepseek-ai/dsh-fs`.
 * @returns the resolved URL, or undefined when that package has not loaded.
 */
export function harnessPackageUrl(name) {
  return resolutions.get(name)?.url
}

/** Whether one candidate root holds the harness packages. */
function holdsHarness(root) {
  try {
    return ENTRY_TAILS.some((tail) => existsSync(join(root, ...tail)))
  } catch {
    return false
  }
}

/** Walk up from one directory until a root holding the harness packages appears. */
function walkUp(start) {
  let dir = start
  for (let depth = 0; depth < 12; depth += 1) {
    if (holdsHarness(dir)) return dir
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
  return undefined
}

/** Every install root this process could be running from, best first. */
function candidateRoots() {
  const roots = []
  const explicit = process.env.DSH_WSL_HARNESS_ROOT
  if (typeof explicit === 'string' && explicit.trim() !== '') roots.push(explicit.trim())

  // argv[1] can be a script inside a profile under a stale global CLI tree.
  const packed = join(dirname(process.execPath), 'resources', 'app.asar', 'dsh')
  if (process.versions.electron && holdsHarness(packed)) roots.push(packed)

  const entry = process.argv[1]
  if (typeof entry === 'string' && entry.length > 0) {
    try {
      const fromEntry = walkUp(dirname(entry))
      if (fromEntry !== undefined) roots.push(fromEntry)
    } catch {
      /* an unreadable argv is not fatal: later candidates still apply */
    }
  }

  roots.push(join(DSH_HOME, 'profiles', 'node_modules'))
  return [...new Set(roots)]
}

/** Import one harness package from one root, or report that the root lacks it. */
async function importFrom(root, name) {
  const segments = [...name.split('/'), 'lib', 'index.js']
  for (const tail of ENTRY_TAILS) {
    // Only the leading `node_modules` segment differs between the two shapes.
    const entry = join(root, ...(tail[0] === 'node_modules' ? ['node_modules'] : []), ...segments)
    if (!existsSync(entry)) continue
    const url = pathToFileURL(entry).href
    return { module: await import(url), url }
  }
  // Non-DSH dependencies can use index.mjs, dist/, or package exports. Resolve
  // them from the same owning installation, never this user bundle's tree.
  try {
    const require = createRequire(pathToFileURL(join(root, 'package.json')))
    const url = pathToFileURL(require.resolve(name)).href
    return { module: await import(url), url }
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND') throw error
    return undefined
  }
}

/** Import one harness package from the first root that satisfies it. */
export async function harnessPackage(name) {
  const roots = candidateRoots()
  for (const root of roots) {
    try {
      const found = await importFrom(root, name)
      if (found !== undefined) {
        resolutions.set(name, { root, url: found.url })
        return found.module
      }
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(
    `wsl-standard: harness package "${name}" could not be loaded from any install root ` +
      `(${roots.join(', ')}). Set DSH_WSL_HARNESS_ROOT to the dsh installation that owns ` +
      `this host. DSH_HOME=${DSH_HOME}` +
      (lastError === undefined ? '' : `; last error: ${String(lastError)}`),
  )
}

const bashPkg = await harnessPackage('@deepseek-ai/dsh-bash-local')
const fsPkg = await harnessPackage('@deepseek-ai/dsh-fs')
const sandboxPkg = await harnessPackage('@deepseek-ai/dsh-sandbox')

/** The official bash executor `wsl-shell-exec.js` subclasses. */
export const LocalBashExecutor = bashPkg.LocalBashExecutor

/** The seam's filesystem base and error class `wsl-fs.js` builds on. */
export const FileSystem = fsPkg.FileSystem
export const FsError = fsPkg.FsError

/** The sandbox policy helpers `wsl-fs.js` and `wsl-sandbox.js` share. */
export const writableRoots = sandboxPkg.writableRoots
export const SandboxUnavailableError = sandboxPkg.SandboxUnavailableError
