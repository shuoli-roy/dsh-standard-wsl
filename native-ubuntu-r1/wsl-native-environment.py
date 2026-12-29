"""Startup checks for the WSL execution world.

This module runs INSIDE the distro. It only inspects: it never migrates a
workspace, chowns anything, edits a repository, runs sudo, installs a package,
or downloads a runtime. Missing tools are reported together with the manual
command a user may review and run themselves.
"""
import json
import os
import pwd
import shutil
import socket
import stat
import subprocess

WARNING = ('Workspace is on Windows-backed filesystem.\n'
           'Functionality is supported, but Linux-native workspace is recommended for best performance.')

RUNTIME = '/.local/share/dsh/wsl-native'
# Tool -> (argv used for a read-only version query, distro package on apt).
TOOL_VERSIONS = {
    'bash': ['--version'],
    'git': ['--version'],
    'rg': ['--version'],
    'python': ['--version'],
    'node': ['--version'],
    'pnpm': ['--version'],
    'npm': ['--version'],
    'bwrap': ['--version'],
}
APT_PACKAGES = {
    'bash': 'bash',
    'git': 'git',
    'rg': 'ripgrep',
    'python': 'python3 python3-venv',
    'node': 'nodejs npm',
    'npm': 'nodejs npm',
    'pnpm': '',
    'bwrap': 'bubblewrap',
}


def filesystem_type(path):
    """Return the filesystem type, or 'unknown' when findmnt cannot answer."""
    try:
        result = subprocess.run(['/usr/bin/findmnt', '-n', '-o', 'FSTYPE', '-T', path],
                                capture_output=True, text=True, timeout=10, check=True)
        return result.stdout.strip() or 'unknown'
    except (OSError, subprocess.SubprocessError):
        return 'unknown'


def native_default():
    """The Linux user's native default workspace."""
    user = pwd.getpwuid(os.getuid())
    return user.pw_dir + '/.dsh/workspaces'


def initialize_workspace(default_workdir=None):
    """Create only the preset's own native default directory, after ext4 checks."""
    target = default_workdir or native_default()
    if not os.path.isabs(target) or target == '/':
        raise RuntimeError('Configured default must be an absolute non-root Linux directory')
    # Check the deepest existing ancestor BEFORE creating directories, including
    # symlink referents. A preexisting Windows-backed alias is never rewritten.
    ancestor = target
    while not os.path.exists(ancestor):
        parent = os.path.dirname(ancestor)
        if parent == ancestor:
            raise RuntimeError('Cannot find native default workspace ancestor')
        ancestor = parent
    if filesystem_type(ancestor) != 'ext4':
        raise RuntimeError('Default workspace ancestor must be ext4; no directories were migrated')
    if os.stat(ancestor).st_uid != os.getuid():
        raise RuntimeError('Default workspace ancestor is not owned by the Linux user')
    os.makedirs(target, mode=0o700, exist_ok=True)
    info = os.stat(target)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
        raise RuntimeError('Default workspace must be a directory owned by the Linux user')
    if not os.access(target, os.W_OK | os.X_OK):
        raise RuntimeError('Default workspace is not writable by the Linux user')
    if filesystem_type(target) != 'ext4':
        raise RuntimeError('Default workspace must be ext4')
    return target


def tool_version(name, path, env):
    """Read a tool's version with one bounded, non-mutating argv."""
    argv = TOOL_VERSIONS.get(name)
    if not argv or not path:
        return ''
    try:
        result = subprocess.run([path] + argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, timeout=8, env=env)
        for line in result.stdout.splitlines():
            line = line.strip()
            if line:
                return line[:160]
    except (OSError, subprocess.SubprocessError):
        return 'version unavailable'
    return 'version unavailable'


def package_manager(env):
    """The distro's package manager, when one is installed and on PATH."""
    for candidate, label in [('apt-get', 'apt'), ('dnf', 'dnf'), ('pacman', 'pacman'),
                             ('zypper', 'zypper'), ('apk', 'apk')]:
        if shutil.which(candidate, path=env.get('PATH', '')):
            return label
    return None


def install_commands(manager, missing, env):
    """Manual, reviewable commands for a missing toolchain. Nothing is executed."""
    commands = []
    system_missing = [name for name in missing if APT_PACKAGES.get(name)]
    if system_missing and manager:
        packages = sorted({package for name in system_missing for package in APT_PACKAGES[name].split()})
        if manager == 'apt':
            commands.append('sudo apt-get update')
            commands.append('sudo apt-get install -y ' + ' '.join(packages))
        elif manager == 'dnf':
            commands.append('sudo dnf install -y ' + ' '.join(packages))
        elif manager == 'pacman':
            commands.append('sudo pacman -S --needed ' + ' '.join(packages))
        elif manager == 'zypper':
            commands.append('sudo zypper install -y ' + ' '.join(packages))
        elif manager == 'apk':
            commands.append('sudo apk add ' + ' '.join(packages))
    home = env.get('HOME', '')
    if home and any(name in missing for name in ('python', 'node', 'pnpm')):
        runtime = home + RUNTIME
        commands.append('python3 -m venv "' + runtime + '/python"')
        commands.append('"' + runtime + '/python/bin/python" -m pip install numpy pandas python-docx '
                        'python-pptx openpyxl Pillow lxml XlsxWriter')
        commands.append('mkdir -p "' + runtime + '/node"')
        commands.append('npm install --prefix "' + runtime + '/node" pnpm')
    return commands


def startup_report(default_workdir, cwd, initialize, env):
    """Build the startup report; `env` is the scrubbed Linux environment."""
    target = initialize_workspace(default_workdir) if initialize else (default_workdir or native_default())
    user = pwd.getpwuid(os.getuid())
    actual_cwd = cwd or target
    if not os.path.isdir(actual_cwd):
        raise RuntimeError('Selected workspace does not exist; it was not created or moved: ' + actual_cwd)
    fstype = filesystem_type(actual_cwd)
    canonical_cwd = os.path.realpath(actual_cwd)
    checks = []

    def check(section, label, ok, detail=''):
        checks.append({'section': section, 'label': label, 'ok': bool(ok), 'detail': str(detail)})

    kernel = os.uname().release
    check('Runtime', 'WSL2', 'microsoft' in kernel.lower() and 'wsl2' in kernel.lower(), kernel)
    check('Runtime', 'Linux user', os.getuid() != 0, user.pw_name + ' (uid ' + str(os.getuid()) + ')')
    check('Runtime', 'HOME location', env.get('HOME') == user.pw_dir, env.get('HOME', ''))
    check('Workspace', 'ext4 native workspace', fstype == 'ext4', actual_cwd + ' (' + fstype + ')')
    check('Workspace', 'canonical path', True,
          actual_cwd if canonical_cwd == actual_cwd else actual_cwd + ' -> ' + canonical_cwd)
    check('Workspace', 'Default exists/writable/user-owned', os.path.isdir(target) and
          os.access(target, os.W_OK | os.X_OK) and os.stat(target).st_uid == os.getuid(), target)

    versions = {}
    missing = []
    path = env.get('PATH', '')
    for name in ['bash', 'git', 'rg', 'python', 'node', 'pnpm']:
        tool = shutil.which(name, path=path)
        if tool is None:
            missing.append(name)
            check('Tools', name, False, 'missing native executable; no Windows fallback is used')
            continue
        version = tool_version(name, tool, env)
        versions[name] = version
        check('Tools', name, True, tool + ((' — ' + version) if version else ''))

    bwrap = shutil.which('bwrap', path=path)
    sandbox_ok = False
    diagnostic = 'missing native executable'
    if bwrap:
        version = tool_version('bwrap', bwrap, env)
        versions['bwrap'] = version
        result = subprocess.run([bwrap, '--ro-bind', '/', '/', '--dev', '/dev',
                                 '--unshare-pid', '--proc', '/proc', '--die-with-parent',
                                 '--', '/bin/true'], env=env, capture_output=True, text=True, timeout=15)
        sandbox_ok = result.returncode == 0
        diagnostic = bwrap + ((' — ' + version) if version else '') if sandbox_ok else result.stderr.strip()
    check('Sandbox capability', 'bubblewrap', sandbox_ok, diagnostic)
    interop = env.get('WSL_INTEROP', '')
    try:
        socket_ok = interop.startswith('/run/WSL/') and stat.S_ISSOCK(os.stat(interop).st_mode)
    except OSError:
        socket_ok = False
    try:
        with open('/proc/sys/fs/binfmt_misc/WSLInterop', encoding='utf-8') as handle:
            enabled = handle.readline().strip() == 'enabled'
    except OSError:
        enabled = False
    check('Windows', 'interop enabled', socket_ok and enabled, 'explicit Windows invocation; never Windows PATH')
    path_ok = all(p.startswith('/') and not p.lower().startswith('/mnt/') and '.exe' not in p.lower()
                  for p in path.split(':'))
    check('Windows', 'PATH isolated', path_ok, path)

    manager = package_manager(env)
    if bwrap is None:
        missing.append('bwrap')
    commands = install_commands(manager, missing, env)
    check('Toolchain', 'package manager', manager is not None,
          manager or 'not detected; install native tools with the distro\'s own package tool')
    check('Toolchain', 'missing native tools', not missing,
          ', '.join(missing) if missing else 'none; all default native tools present')
    notes = []
    if commands:
        notes.append('Manual toolchain commands (review and run yourself; nothing was installed by this preset):')
        notes.extend('  ' + command for command in commands)
    warning = WARNING if fstype.lower() in ('9p', 'drvfs') else None
    lines = ['WSL Native Mode — startup environment check']
    section = None
    for item in checks:
        if item['section'] != section:
            section = item['section']
            lines.append(section + ':')
        lines.append(('✓ ' if item['ok'] else '✗ ') + item['label'] + ': ' + item['detail'])
    for note in notes:
        lines.extend(['', note])
    if warning:
        lines.extend(['', warning])
    failures = [item for item in checks if not item['ok'] and not
                (item['section'] == 'Workspace' and item['label'] == 'ext4 native workspace' and warning)]
    return {'defaultWorkspace': target, 'workspace': actual_cwd, 'canonicalWorkspace': canonical_cwd,
            'filesystem': fstype, 'checks': checks, 'warning': warning, 'notes': notes,
            'toolchain': {'manager': manager, 'missing': missing, 'versions': versions,
                          'commands': commands},
            'text': '\n'.join(lines), 'ready': not failures}
