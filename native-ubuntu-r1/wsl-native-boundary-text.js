// Model-visible boundary text for the WSL preset.
//
// Pure functions: the plugin in `wsl-native-boundary.js` supplies live services;
// tests exercise the exact strings without loading the DSH runtime. The text
// exists because two execution worlds share one session: the model's Linux
// tools and the user's stock Windows GUI terminal. Confusing them leads to
// wrong commands, wrong path spellings, and false claims about where a process
// ran.

import { posix } from 'node:path'
import { toLinuxPath } from './wsl-native-path.js'

/** The section name the environment report uses for bubblewrap availability. */
export const SANDBOX_CAPABILITY_SECTION = 'Sandbox capability'

/**
 * The ACTIVE confinement fact, kept distinct from the capability probe.
 *
 * A passing bubblewrap probe proves the host CAN confine; it does not mean the
 * current Session is confined. `danger-full-access` runs with no confinement.
 * @param policy - the resolved WSL file policy, or undefined when unresolved.
 * @returns the active mode (`none`, `read-only`, `workspace-write`, `unknown`)
 *   and a diagnostic detail string.
 */
export function activeConfinement(policy) {
  const mode = policy?.mode ?? 'unknown'
  if (mode === 'danger-full-access') {
    return { mode: 'none', detail: 'none (danger-full-access; this session explicitly selected it)' }
  }
  if (mode === 'workspace-write') {
    return {
      mode: 'workspace-write',
      detail: 'workspace-write (bubblewrap; workspace ' + String(policy?.workspaceRoot ?? '(unknown)') + ')',
    }
  }
  if (mode === 'read-only') {
    return { mode: 'read-only', detail: 'read-only (bubblewrap; no file mutation permitted)' }
  }
  return { mode: 'unknown', detail: 'unknown (' + String(mode) + '); do not claim confinement' }
}

/** Render a host/UNC spelling as the Linux spelling, or undefined when impossible. */
export function linuxDisplayPath(hostPath, distro) {
  if (typeof hostPath !== 'string' || hostPath.length === 0) return undefined
  try {
    const linux = toLinuxPath(hostPath, distro)
    if (typeof linux !== 'string' || !linux.startsWith('/') || linux.startsWith('//') || linux.includes('\\')) return undefined
    return posix.normalize(linux)
  } catch {
    return undefined
  }
}

/**
 * The system-prompt context for this preset's execution boundary.
 * @param policy - the resolved WSL file policy.
 * @param options - host cwd spelling, model-visible Linux cwd, distro name.
 * @returns the prompt text (never empty).
 */
export function renderBoundaryContext(policy, options = {}) {
  const { hostCwd, linuxCwd, distro } = options
  const mode = policy?.mode ?? 'read-only'
  const workspaceRoot = policy?.workspaceRoot ?? linuxCwd ?? '(unknown)'
  const extras = policy?.additionalWritableRoots ?? []
  const lines = [
    'WSL execution boundary for this preset:',
    '- Your bash tool, file tools and searches run inside ' + (distro || 'the selected WSL distro') +
      ' Linux. The user\'s GUI manual terminal is the stock Windows terminal and is unchanged; never describe a GUI terminal, its output, or its processes as Linux.',
    '- Use Linux path spelling in bash workdir, file paths, and search paths. A host header may still record the Windows/UNC spelling' +
      (hostCwd ? ' (' + hostCwd + ')' : '') + '; that spelling is diagnosis only, not a Windows execution environment.',
  ]
  if (linuxCwd) lines.push('- Model-visible working directory: ' + JSON.stringify(linuxCwd) + ' (Linux).')
  const confinement = activeConfinement(policy)
  lines.push('- Active confinement: ' + confinement.detail + '. ' +
    'Sandbox capability (whether bubblewrap can run) is a separate fact; a passing capability probe never means the current session is confined.')
  if (mode === 'workspace-write') {
    lines.push('- File policy: workspace-write. Writable Linux roots: ' + JSON.stringify([workspaceRoot, ...extras]) +
      (extras.length === 0 ? ' (no additional grants configured).' : ' (workspace plus explicitly configured additional grants).'))
  } else if (mode === 'read-only') {
    lines.push('- File policy: read-only. No file mutation is permitted; a denial is final, not a transport problem.')
  } else if (mode === 'danger-full-access') {
    lines.push('- File policy: danger-full-access. This session explicitly selected it; the preset default is workspace-write. ' +
      'Active confinement is none; do not present this as the preset default.')
  } else {
    lines.push('- File policy: unknown mode ' + JSON.stringify(mode) + '; do not execute mutation tools and report the diagnostic.')
  }
  lines.push('- Toolchain: native Linux tools only. If a tool is missing, report the /wsl-environment diagnostic and the manual install command; ' +
    'never fall back to cmd.exe, powershell.exe, rg.exe, python.exe or node.exe.')
  return lines.join('\n')
}

/**
 * Rewrite the host working-directory context to the Linux spelling.
 *
 * The host `dsh-working-directory` contribution is initialized from the
 * session header, which still records the Windows/UNC spelling selected in the
 * GUI. Only the model-visible text changes: no session header, no persisted
 * working-directory event, and no host-side display is touched, so an existing
 * session is never silently migrated.
 * @param assembly - the assembled system prompt.
 * @param hostCwd - the host's current directory spelling.
 * @param distro - the selected distro.
 * @returns the assembly, with `working-directory:current` rewritten when needed.
 */
export function rewriteWorkingDirectoryContexts(assembly, hostCwd, distro) {
  const linux = linuxDisplayPath(hostCwd, distro)
  if (!linux || linux === hostCwd) return assembly
  if (!assembly || !Array.isArray(assembly.contexts)) return assembly
  let changed = false
  const contexts = assembly.contexts.map(item => {
    if (item?.name !== 'working-directory:current') return item
    changed = true
    return { ...item, text: 'Current working directory: ' + JSON.stringify(linux) + '.', interpolate: false }
  })
  return changed ? { ...assembly, contexts } : assembly
}

/**
 * One-line summary used by startup diagnostics and documentation examples.
 * @param policy - the resolved WSL file policy.
 * @returns the summary line.
 */
export function summarizePolicy(policy) {
  const extras = policy?.additionalWritableRoots ?? []
  return (policy?.mode ?? 'read-only') + '; workspace ' + (policy?.workspaceRoot ?? '(unknown)') +
    '; additional ' + (extras.length === 0 ? 'none' : extras.join(', '))
}
