// Bubblewrap profile construction for the WSL execution world.
//
// This module is PURE so tests can pin the exact argv without loading the DSH
// host packages. The enforcing shell executor imports the validated wrappers in
// `wsl-native-sandbox.js`; this module owns the profile shape.
//
// `workspace-write` means:
//   - read-only bind of the whole Linux root, so every unlisted path is
//     unwritable and symlinks cannot escape;
//   - a fresh ephemeral tmpfs at /tmp;
//   - a writable bind of the workspace root;
//   - one writable bind per additional writable root, exactly the physical
//     directories the user granted (never a parent of them);
//   - interop masks applied LAST: /run/WSL masked, /init replaced by a
//     character device, WSL_INTEROP removed. A workspace overlapping /run
//     therefore cannot expose the original WSL sockets.
//
// The verifier below runs INSIDE the same namespace the command would run in,
// before `exec`, and rechecks the effective mounts: namespaces, /init and the
// interop socket mask, the read-only root, the workspace bind and every extra
// bind (existence, directory-ness, realpath identity, protected-root refusal,
// writability). A failed verification exits 125 and the wrapped command never
// runs.

import { posix } from 'node:path'

/** The runner this executor wraps commands in, as seen from inside the distro. */
export const BWRAP = 'bwrap'

/** What a working backend looks like from inside the distro. */
export const PROBE_ARGV = [BWRAP, '--version']

// System or pseudo-filesystem roots a workspace bind may not cover. `/tmp` is
// deliberately NOT here: an ephemeral /tmp project is still a project scope
// under the ephemeral tmpfs, and existing tests use /tmp fixtures. Read-only
// sessions do not bind a workspace at all, so these roots stay readable there.
export const PROTECTED_WORKSPACE_ROOTS = Object.freeze([
  '/proc', '/sys', '/dev', '/run', '/init',
  '/boot', '/etc', '/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64',
  '/var/lib', '/opt',
])

/**
 * In-distro preflight for additional writable roots.
 *
 * Runs before bwrap is asked to bind the grants, so a symlink alias, missing
 * directory, protected root or read-only mount produces a precise diagnostic
 * instead of a generic bwrap mount failure. The verifier still re-checks the
 * effective binds afterwards; this preflight is convenience and defense in
 * depth, not a replacement.
 */
export const ROOT_CHECK_SCRIPT = `import json, os, sys
try:
    request = json.loads(sys.argv[1])
    workspace = request.get('workspaceRoot')
    extras = request.get('additionalWritableRoots')
    if not isinstance(workspace, str) or not workspace.startswith('/') or chr(0) in workspace:
        raise RuntimeError('workspace root must be an absolute Linux path')
    if not isinstance(extras, list):
        raise RuntimeError('additional writable roots must be a list')
    system_workspace = ['/proc', '/sys', '/dev', '/run', '/init', '/boot', '/etc', '/usr', '/bin',
                        '/sbin', '/lib', '/lib32', '/lib64', '/var/lib', '/opt']
    protected_extra = system_workspace + ['/tmp']
    def under(path, base):
        return path == base or path.startswith(base + '/')
    canonical_workspace = os.path.realpath(workspace)
    if canonical_workspace == '/' or any(under(canonical_workspace, p) for p in system_workspace):
        raise RuntimeError('workspace resolves over a protected system root: ' + canonical_workspace)
    canonical = []
    seen = set()
    for extra in extras:
        if not isinstance(extra, str) or not extra.startswith('/') or chr(92) in extra or chr(0) in extra:
            raise RuntimeError('additional writable root must be an absolute Linux path: ' + str(extra))
        if extra != os.path.normpath(extra):
            raise RuntimeError('additional writable root must be normalized: ' + extra)
        if not os.path.isdir(extra):
            raise RuntimeError('additional writable root does not exist or is not a directory: ' + extra)
        physical = os.path.realpath(extra)
        if physical != extra:
            raise RuntimeError('additional writable root is a symlink alias; use the physical path ' + physical)
        if physical == '/' or any(under(physical, p) for p in protected_extra):
            raise RuntimeError('additional writable root is protected: ' + extra)
        if os.statvfs(physical).f_flag & os.ST_RDONLY:
            raise RuntimeError('additional writable root is read-only: ' + extra)
        if physical in seen:
            raise RuntimeError('duplicate additional writable root: ' + extra)
        seen.add(physical)
        canonical.append(physical)
    print(json.dumps({'ok': True, 'workspaceRoot': canonical_workspace,
                      'additionalWritableRoots': canonical}))
except Exception as error:
    print(json.dumps({'ok': False, 'error': str(error)}))
`

/**
 * In-distro verifier. Arguments: mode, workspace root, JSON additional roots,
 * then the wrapped command argv. It execs the command only after every check
 * passed, so a tampered/ambiguous profile fails closed before execution.
 */
export const SANDBOX_VERIFY = `import json, os, stat, sys
try:
    mode, root, extras_raw = sys.argv[1:4]
    if mode not in ('read-only', 'workspace-write'):
        raise RuntimeError('invalid confinement mode for verification')
    extras = json.loads(extras_raw)
    if not isinstance(extras, list) or any(not isinstance(item, str) for item in extras):
        raise RuntimeError('additional writable roots must be a JSON string array')
    for kind, key in [('pid', 'DSH_SANDBOX_OUTER_PID_NS'), ('mnt', 'DSH_SANDBOX_OUTER_MNT_NS')]:
        outer = os.environ.get(key)
        if not outer or os.readlink('/proc/self/ns/' + kind) == outer:
            raise RuntimeError(kind + ' namespace was not isolated')
    if os.getpid() != 2 or os.getppid() != 1:
        raise RuntimeError('unexpected sandbox PID topology')
    if not os.statvfs('/').f_flag & os.ST_RDONLY:
        raise RuntimeError('Linux filesystem root is writable')
    if os.environ.get('WSL_INTEROP'):
        raise RuntimeError('interop environment was not removed')
    if not stat.S_ISCHR(os.stat('/init').st_mode) or os.stat('/init').st_rdev != os.stat('/dev/null').st_rdev:
        raise RuntimeError('/init was not masked')
    info = os.stat('/run/WSL')
    if stat.S_IMODE(info.st_mode) != 0:
        raise RuntimeError('interop socket directory was not masked')
    system_workspace = ['/proc', '/sys', '/dev', '/run', '/init', '/boot', '/etc', '/usr', '/bin',
                        '/sbin', '/lib', '/lib32', '/lib64', '/var/lib', '/opt']
    protected_extra = system_workspace + ['/tmp']
    def under(path, base):
        return path == base or path.startswith(base + '/')
    if mode == 'workspace-write':
        canonical = os.path.realpath(root)
        if canonical == '/' or any(under(canonical, p) for p in system_workspace):
            raise RuntimeError('workspace resolves over a protected system root: ' + canonical)
        if not os.path.isdir(root) or os.statvfs(root).f_flag & os.ST_RDONLY:
            raise RuntimeError('workspace bind is absent or read-only')
        seen = set()
        for extra in extras:
            if not extra.startswith('/') or '\\\\' in extra or '\\0' in extra:
                raise RuntimeError('additional writable root must be an absolute Linux path: ' + extra)
            if extra != os.path.normpath(extra):
                raise RuntimeError('additional writable root must be normalized: ' + extra)
            if not os.path.isdir(extra):
                raise RuntimeError('additional writable root does not exist or is not a directory: ' + extra)
            physical = os.path.realpath(extra)
            if physical != extra:
                raise RuntimeError('additional writable root is a symlink alias; use the physical path ' + physical)
            if physical == '/' or any(under(physical, p) for p in protected_extra):
                raise RuntimeError('additional writable root is protected: ' + extra)
            if os.statvfs(physical).f_flag & os.ST_RDONLY:
                raise RuntimeError('additional writable root is read-only: ' + extra)
            if physical in seen:
                raise RuntimeError('duplicate additional writable root: ' + extra)
            seen.add(physical)
        if root != '/tmp' and (os.statvfs('/tmp').f_flag & os.ST_RDONLY or stat.S_IMODE(os.stat('/tmp').st_mode) != 0o1777):
            raise RuntimeError('ephemeral /tmp is not writable/sticky')
    else:
        if extras:
            raise RuntimeError('additional writable roots are only valid under workspace-write')
        if not os.statvfs('/tmp').f_flag & os.ST_RDONLY:
            raise RuntimeError('read-only /tmp is writable')
    for key in ['DSH_SANDBOX_OUTER_PID_NS', 'DSH_SANDBOX_OUTER_MNT_NS']:
        os.environ.pop(key, None)
    os.execv(sys.argv[4], sys.argv[4:])
except Exception as error:
    print('bwrap: effective sandbox verification failed: ' + str(error), file=sys.stderr)
    sys.exit(125)
`

/** Whether `path` is `root` or lies beneath it, comparing POSIX components. */
function isUnder(path, root) {
  return path === root || path.startsWith(root === '/' ? '/' : root + '/')
}

/**
 * Validate the workspace bind root for a confined profile.
 * @param root - the workspace root as the distro spells it.
 * @throws {Error} when the root cannot be bound safely.
 */
export function assertWorkspaceBindRoot(root) {
  if (typeof root !== 'string' || !root.startsWith('/') || root === '/' || root.includes('\0') || root.split('/').includes('..')) {
    throw new Error('Workspace bind root must be a non-root absolute Linux directory')
  }
  if (PROTECTED_WORKSPACE_ROOTS.some(protectedRoot => isUnder(root, protectedRoot))) {
    throw new Error('Cannot use a system, pseudo-filesystem or runtime root as a workspace')
  }
}

/**
 * The additional roots a workspace-write profile must bind.
 * @param policy - the resolved file-effect policy.
 * @param workspaceRoot - the normalized workspace root.
 * @returns the normalized roots, excluding the workspace root and duplicates.
 */
export function additionalBindRoots(policy, workspaceRoot) {
  if (policy?.mode !== 'workspace-write') return []
  const workspace = posix.normalize(String(workspaceRoot))
  const seen = new Set([workspace])
  const roots = []
  for (const value of policy.additionalWritableRoots ?? []) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0') || value.includes('\\')) {
      throw new Error('additional writable root must be an absolute Linux path: ' + String(value))
    }
    if (value.split('/').includes('..')) throw new Error('additional writable root must not contain "..": ' + value)
    const root = posix.normalize(value)
    if (root === '/' || seen.has(root)) continue
    seen.add(root)
    roots.push(root)
  }
  return roots
}

/**
 * Build the bwrap profile arguments for one file-effect policy.
 *
 * The official Linux baseline with WSL-specific masks. Mount ordering matters:
 * create a masked /tmp target before binding, then apply interop masks LAST so
 * even a workspace overlapping /run cannot expose the original WSL sockets.
 * /init alone is insufficient: binfmt_misc's F flag pins its interpreter.
 * @param policy - the resolved file-effect policy.
 * @param linuxWorkspaceRoot - the workspace root as the distro spells it.
 * @returns profile arguments, before the `--` separator and the command argv.
 */
export function buildBwrapProfileArgs(policy, linuxWorkspaceRoot) {
  if (!['read-only', 'workspace-write'].includes(policy?.mode)) throw new Error('Invalid confined WSL policy')
  const rawRoot = String(linuxWorkspaceRoot)
  if (policy.mode === 'workspace-write') assertWorkspaceBindRoot(rawRoot)
  const root = posix.normalize(rawRoot)
  const args = [
    '--ro-bind',
    '/',
    '/',
    '--dev',
    '/dev',
    '--unshare-pid',
    '--proc',
    '/proc',
    '--die-with-parent',
  ]
  if (policy.mode === 'workspace-write') {
    args.push('--tmpfs', '/tmp', '--chmod', '1777', '/tmp')
    if (root.startsWith('/tmp/')) args.push('--dir', root)
    args.push('--bind', root, root)
    for (const extra of additionalBindRoots(policy, root)) args.push('--bind', extra, extra)
  }
  args.push('--tmpfs', '/run/WSL', '--chmod', '000', '/run/WSL',
    '--ro-bind', '/dev/null', '/init', '--unsetenv', 'WSL_INTEROP')
  return args
}

/**
 * Build the exact confined argv for one command, using already-validated values.
 * @param policy - the resolved file-effect policy.
 * @param linuxWorkspaceRoot - the workspace root as the distro spells it.
 * @param command - the unconfined argv to run after verification.
 * @returns the argv to spawn in place of `command`.
 */
export function buildConfinedArgv(policy, linuxWorkspaceRoot, command) {
  const root = posix.normalize(String(linuxWorkspaceRoot))
  const extras = additionalBindRoots(policy, root)
  return ['/usr/bin/bwrap', ...buildBwrapProfileArgs(policy, root), '--',
    '/usr/bin/python3', '-I', '-B', '-c', SANDBOX_VERIFY, policy.mode, root, JSON.stringify(extras), ...command]
}
