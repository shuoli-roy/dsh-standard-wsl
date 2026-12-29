#!/usr/bin/python3
"""Linux execution/PTY worker. JSON/base64 transport only; never shell-parse argv.

Managed range: process spawn owns one Linux process group; PTY spawn owns one
Linux session and all groups still in that session. A deliberately daemonized
process that leaves the session is outside this documented range. Controller
EOF initiates TERM->KILL cleanup instead of abandoning Linux children.
"""
import base64
import errno
import fcntl
import json
import os
import pwd
import re
import selectors
import shutil
import signal
import socket
import stat
import importlib.util
import struct
import subprocess
import sys
import tempfile
import termios
import time

PROTOCOL = 1
MAX_PACKET = 32 * 1024 * 1024
SYSTEM_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
WIN_MOUNT = re.compile(r'^/mnt/[a-z](?:/|$)', re.I)
BLOCKED_KEYS = {'WSLENV', 'WSL_INTEROP', 'COMSPEC', 'SYSTEMROOT', 'WINDIR', 'APPDATA',
                'LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PATHEXT',
                'PYTHONHOME', 'PYTHONPATH', 'NODE_PATH', 'BASH_ENV', 'ENV',
                'LD_PRELOAD', 'LD_AUDIT', 'NPM_CONFIG_PREFIX', 'npm_config_prefix'}


_outbound = None


def emit(value):
    global _outbound
    payload = (json.dumps(value, ensure_ascii=True, separators=(',', ':')) + '\n').encode('ascii')
    if _outbound is not None:
        _outbound.extend(payload)
        return
    while payload:
        n = os.write(1, payload)
        payload = payload[n:]


def native_path(value, home):
    runtime = home + '/.local/share/dsh/wsl-native'
    managed = [runtime + '/python/bin', runtime + '/node/node_modules/.bin']
    candidates = (value or '').split(':') + [p for p in managed if os.path.isdir(p)] + SYSTEM_PATH.split(':')
    paths = []
    for part in candidates:
        if not part.startswith('/') or WIN_MOUNT.match(part) or part.lower().endswith('.exe'):
            continue
        real = os.path.realpath(part)
        if WIN_MOUNT.match(real):
            continue
        if part not in paths:
            paths.append(part)
    return ':'.join(paths)


def trusted_interop():
    """Discover only this launch's ancestors, never arbitrary /run/WSL sockets.

    env -i can discard the inherited value; root-owned WSL relay /proc/environ
    may be unreadable. Its PID-named socket is still process-scoped evidence.
    Recompute for every worker launch; never cache across sessions.
    """
    try:
        parent = os.lstat('/run/WSL')
        if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != 0 or parent.st_mode & 0o022:
            return None
        ancestors = []
        pid = os.getpid()
        for _ in range(64):
            if pid <= 0 or pid in ancestors:
                break
            ancestors.append(pid)
            with open('/proc/%d/stat' % pid, encoding='ascii') as source:
                raw = source.read()
            pid = int(raw[raw.rfind(')') + 2:].split()[1])
        inherited = os.environ.get('WSL_INTEROP', '')
        candidates = ['/run/WSL/%d_interop' % pid for pid in ancestors]
        if inherited in candidates:
            candidates.remove(inherited)
            candidates.insert(0, inherited)
        for candidate in candidates:
            try:
                info = os.lstat(candidate)
                if stat.S_ISSOCK(info.st_mode) and info.st_uid in (0, os.getuid()):
                    return candidate
            except OSError:
                continue
    except (OSError, ValueError, IndexError):
        pass
    return None


# A Bash capability, not a Windows directory on PATH. A confined profile unsets
# WSL_INTEROP and masks the endpoint, so this function also fails explicitly there.
EXPLORER_FUNCTION = ('() { if [ -z "${WSL_INTEROP:-}" ]; then '
                     'printf "%s\\n" "Windows interop is unavailable or disabled in this sandbox" >&2; '
                     'return 126; fi; /mnt/c/Windows/explorer.exe "$@"; }')


def environment(overrides):
    user = pwd.getpwuid(os.getuid())
    result = {'HOME': user.pw_dir, 'USER': user.pw_name, 'LOGNAME': user.pw_name,
              'SHELL': '/bin/bash', 'PATH': native_path('', user.pw_dir),
              'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8', 'TMPDIR': '/tmp',
              'DSH_EXECUTION_ENVIRONMENT': 'wsl-native'}
    for key, value in (overrides or {}).items():
        if not isinstance(key, str) or not isinstance(value, str) or '\0' in key + value or '=' in key:
            raise ValueError('environment entries must be NUL-free strings')
        if key.upper() in BLOCKED_KEYS or key in BLOCKED_KEYS or key.startswith('BASH_FUNC_'):
            continue
        if key.upper() in {'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP'}:
            continue
        if key.upper() == 'PATH':
            result['PATH'] = native_path(value, user.pw_dir)
            continue
        result[key] = value
    # Windows host locations remain diagnostic metadata, not execution defaults.
    if result.get('DSH_HOME', '').startswith('/mnt/'):
        result['DSH_HOST_HOME'] = result.pop('DSH_HOME')
    result['DSH_HOME'] = user.pw_dir + '/.dsh'
    interop = trusted_interop()
    if interop:
        result['WSL_INTEROP'] = interop
        result['BASH_FUNC_explorer.exe%%'] = EXPLORER_FUNCTION
    return result


def resolve_executable(command, env):
    if not isinstance(command, str) or not command or '\0' in command:
        raise ValueError('invalid executable')
    if re.match(r'^[a-z]:', command, re.I) or '\\' in command:
        raise ValueError('Use an absolute Linux spelling for an explicit Windows application: ' + command)
    if command.lower().endswith('.exe'):
        if not env.get('WSL_INTEROP'):
            raise ValueError('Windows interop is unavailable for this process')
        # Only explorer has a bare-name capability. Arbitrary Windows apps need
        # an explicit absolute /mnt/... path; no Windows search directory enters PATH.
        found = '/mnt/c/Windows/explorer.exe' if command.lower() == 'explorer.exe' else command
        if not found.startswith('/'):
            raise ValueError('Windows application requires an explicit absolute path: ' + command)
        if not os.path.isfile(found) or not os.access(found, os.X_OK):
            raise FileNotFoundError(errno.ENOENT, 'Windows application not found', command)
        return os.path.abspath(found)
    if command.lower().endswith(('.cmd', '.bat', '.com')):
        raise ValueError('Windows command scripts require an explicit command interpreter: ' + command)
    if '/' in command and not command.startswith('/'):
        raise ValueError('relative executable paths containing separators are ambiguous')
    found = command if command.startswith('/') else shutil.which(command, path=env['PATH'])
    if not found or not os.path.isfile(found) or not os.access(found, os.X_OK):
        raise FileNotFoundError(errno.ENOENT, 'Linux executable not found', command)
    real = os.path.realpath(found)
    if WIN_MOUNT.match(real) or real.lower().endswith(('.exe', '.cmd', '.bat', '.com')):
        raise ValueError('executable resolves into a Windows filesystem: ' + real)
    # Verify the referent, but preserve the executable's absolute invocation
    # spelling. Python needs its venv/bin/python path to find pyvenv.cfg.
    return os.path.abspath(found)


def process_facts():
    for entry in os.scandir('/proc'):
        if not entry.name.isdecimal():
            continue
        try:
            raw = open(entry.path + '/stat', encoding='ascii').read()
            tail = raw[raw.rfind(')') + 2:].split()
            yield int(entry.name), tail[0], int(tail[2]), int(tail[3])
        except (OSError, ValueError, IndexError):
            pass


def active_members(pid, terminal):
    return [(p, state, group) for p, state, group, session in process_facts()
            if state not in ('Z', 'X') and (session == pid if terminal else group == pid)]


def group_signal(pid, terminal, sig):
    groups = {g for _, _, g in active_members(pid, terminal)} | {pid}
    for group in groups:
        try:
            os.killpg(group, sig)
        except ProcessLookupError:
            pass


def foreground(master):
    try:
        group = os.tcgetpgrp(master)
        if group <= 0:
            return None
        waiting = False
        for pid, state, pgrp, _ in process_facts():
            if pgrp != group or state in ('Z', 'X'):
                continue
            try:
                wchan = open('/proc/%d/wchan' % pid, encoding='ascii').read().strip()
                waiting = waiting or wchan in {'n_tty_read', 'tty_read'}
            except OSError:
                pass
        return {'processGroupId': group, 'inputWaiting': waiting}
    except OSError:
        return None


def serve(request, initial_packets=b''):
    global _outbound
    if request.get('protocol') != PROTOCOL:
        raise ValueError('unsupported execution protocol')
    env = environment(request.get('env'))
    if request.get('operation') == 'environment':
        # -I excludes the script directory; load only this immutable generation's
        # adjacent module by exact path, not caller cwd/PYTHONPATH.
        filename = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'wsl-native-environment.py')
        spec = importlib.util.spec_from_file_location('dsh_native_environment', filename)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        initialize = request.get('initialize', False)
        if not isinstance(initialize, bool):
            raise ValueError('initialize must be a boolean')
        report = module.startup_report(request.get('defaultWorkdir'), request.get('cwd'), initialize, env)
        emit({'type': 'environment', 'report': report})
        return
    if request.get('operation') == 'resolve':
        emit({'type': 'resolved', 'path': resolve_executable(request['command'], env)})
        return
    argv = request.get('argv')
    if not isinstance(argv, list) or not argv or any(not isinstance(a, str) or '\0' in a for a in argv):
        raise ValueError('argv must be a non-empty NUL-free string array')
    # Verify executable world before launching. Shell script/arguments are never
    # sent through wsl.exe's command-line expansion; they arrive in this JSON.
    argv[0] = resolve_executable(argv[0], env)
    if os.path.realpath(argv[0]) == '/usr/bin/bwrap':
        # Provider-generated facts, not request-controlled assertions. The trusted
        # in-namespace verifier compares these before execing the user command.
        env['DSH_SANDBOX_OUTER_PID_NS'] = os.readlink('/proc/self/ns/pid')
        env['DSH_SANDBOX_OUTER_MNT_NS'] = os.readlink('/proc/self/ns/mnt')
    cwd = request.get('cwd')
    if not isinstance(cwd, str) or not cwd.startswith('/') or '\0' in cwd:
        raise ValueError('cwd must be an absolute Linux directory')
    if not os.path.isdir(cwd):
        raise FileNotFoundError(errno.ENOENT, 'Linux cwd does not exist', cwd)
    terminal = request.get('mode') == 'terminal'
    grace = max(1, min(int(request.get('graceMs', 3000)), 2147483647)) / 1000
    master = slave = control_parent = control_child = None
    fd3_guard = None
    spills = {}
    spill_limits = {}
    spill_used = {}
    for stream, limit in request.get('spill', {}).items():
        if stream not in ('stdout', 'stderr'):
            continue
        fd, filename = tempfile.mkstemp(prefix='dsh-native-' + stream + '-', suffix='.log')
        spills[stream] = (os.fdopen(fd, 'wb', buffering=0), filename)
        spill_limits[stream] = max(0, int(limit))
        spill_used[stream] = 0
    if terminal:
        cols, rows = int(request['cols']), int(request['rows'])
        if not 2 <= cols <= 10000 or not 1 <= rows <= 10000:
            raise ValueError('invalid terminal dimensions')
        env['TERM'] = request.get('terminalType', 'xterm-256color')
        master, slave = os.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
        def terminal_setup():
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)
        child = subprocess.Popen(argv, cwd=cwd, env=env, stdin=slave, stdout=slave,
                                 stderr=slave, preexec_fn=terminal_setup, close_fds=True)
        os.close(slave)
        slave = None
        inputs = {'stdin': master}
        outputs = {'terminal': master}
    else:
        use_control = request.get('control') is True
        extra = {}
        if use_control:
            # Keep fd 3 in pass_fds while assigning the socket before exec.
            fd3_guard = os.open('/dev/null', os.O_RDONLY)
            if fd3_guard != 3:
                os.dup2(fd3_guard, 3)
            control_parent, control_child = socket.socketpair()
            child_fd = control_child.fileno()
            def control_setup():
                os.dup2(child_fd, 3)
            extra = {'pass_fds': (3, child_fd), 'preexec_fn': control_setup}
        child = subprocess.Popen(argv, cwd=cwd, env=env,
                                 stdin=subprocess.DEVNULL if request.get('stdin') == 'ignore' else subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 start_new_session=True, **extra)
        if control_child is not None:
            control_child.close()
            control_child = None
        if fd3_guard is not None:
            os.close(fd3_guard)
            fd3_guard = None
        inputs = {}
        if child.stdin is not None:
            inputs['stdin'] = child.stdin.fileno()
        if control_parent is not None:
            inputs['control'] = control_parent.fileno()
        outputs = {'stdout': child.stdout.fileno(), 'stderr': child.stderr.fileno()}
        if control_parent is not None:
            outputs['control'] = control_parent.fileno()
    selector = selectors.DefaultSelector()
    _outbound = bytearray()
    os.set_blocking(1, False)
    exit_queued = False
    fd_names = {fd: name for name, fd in outputs.items()}
    pending = {name: bytearray() for name in inputs}
    pending_eof = set()
    rpc_buffer = bytearray(initial_packets)
    host_open = True
    stopping_at = None
    killed = False
    primary_exit_at = None
    activity_rev = 0
    last_activity = None
    pid = child.pid
    for fd in set(inputs.values()) | set(outputs.values()) | {0}:
        os.set_blocking(fd, False)
    selector.register(0, selectors.EVENT_READ, 'rpc')
    for fd, name in fd_names.items():
        selector.register(fd, selectors.EVENT_READ, name)
    emit({'type': 'ready', 'protocol': PROTOCOL, 'pid': pid,
          'spill': {name: info[1] for name, info in spills.items()}})

    def update_interest(fd):
        events = selectors.EVENT_READ if fd in fd_names and len(_outbound) < 1024 * 1024 else 0
        if any(data and inputs.get(name) == fd for name, data in pending.items()):
            events |= selectors.EVENT_WRITE
        try:
            selector.get_key(fd)
            if events:
                selector.modify(fd, events, fd_names.get(fd, 'input'))
            else:
                selector.unregister(fd)
        except KeyError:
            if events:
                selector.register(fd, events, fd_names.get(fd, 'input'))

    def begin_stop():
        nonlocal stopping_at
        if stopping_at is None:
            stopping_at = time.monotonic()
            group_signal(pid, terminal, signal.SIGTERM)

    def dispatch(packet):
        nonlocal activity_rev, last_activity
        kind = packet.get('type')
        ident = packet.get('id')
        try:
            value = None
            if kind in ('stdin', 'control'):
                if kind not in inputs:
                    raise ValueError('input stream is not available')
                data = base64.b64decode(packet.get('data', ''), validate=True)
                if len(data) + len(pending[kind]) > MAX_PACKET:
                    raise ValueError('input queue exceeds byte limit')
                pending[kind].extend(data)
                update_interest(inputs[kind])
            elif kind == 'eof':
                name = packet.get('stream', 'stdin')
                pending_eof.add(name)
            elif kind == 'terminate':
                begin_stop()
            elif kind == 'resize' and terminal:
                cols, rows = int(packet['cols']), int(packet['rows'])
                if not 2 <= cols <= 10000 or not 1 <= rows <= 10000:
                    raise ValueError('invalid terminal dimensions')
                fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
            elif kind == 'foreground' and terminal:
                value = foreground(master)
            elif kind == 'activity' and terminal:
                fg = foreground(master)
                state = 'unknown'
                if fg and fg['processGroupId'] != pid:
                    state = 'busy'
                elif fg and fg['inputWaiting']:
                    state = 'idle'
                if state != last_activity:
                    activity_rev += 1
                    last_activity = state
                value = {'state': state, 'revision': activity_rev}
            elif kind == 'signal' and terminal:
                sig = packet.get('signal')
                if sig not in ('SIGINT', 'SIGTERM', 'SIGKILL', 'SIGTSTP', 'SIGHUP'):
                    raise ValueError('unsupported foreground signal')
                fg = foreground(master)
                if not fg:
                    raise ProcessLookupError('terminal has no foreground process group')
                os.killpg(fg['processGroupId'], getattr(signal, sig))
                value = fg['processGroupId']
            else:
                raise ValueError('unsupported worker request: ' + str(kind))
            if ident is not None:
                emit({'type': 'reply', 'id': ident, 'value': value})
        except Exception as exc:
            if ident is not None:
                emit({'type': 'reply', 'id': ident, 'error': str(exc)})
            else:
                emit({'type': 'error', 'error': str(exc)})
                begin_stop()

    try:
        while b'\n' in rpc_buffer:
            line, _, rest = rpc_buffer.partition(b'\n')
            rpc_buffer = bytearray(rest)
            if line:
                dispatch(json.loads(line))
        while True:
            if exit_queued and not _outbound:
                break
            for fd in set(fd_names) | set(inputs.values()):
                update_interest(fd)
            try:
                selector.get_key(1)
                if not _outbound:
                    selector.unregister(1)
            except KeyError:
                if _outbound:
                    selector.register(1, selectors.EVENT_WRITE, 'transport')
            now = time.monotonic()
            code = child.poll()
            if code is not None and primary_exit_at is None:
                primary_exit_at = now
                # The top-level command exiting cannot strand descendants.
                if active_members(pid, terminal):
                    begin_stop()
            if stopping_at is not None and not killed and now - stopping_at >= grace:
                group_signal(pid, terminal, signal.SIGKILL)
                killed = True
            for name in list(pending_eof):
                if name not in inputs or pending.get(name):
                    continue
                fd = inputs.pop(name)
                pending_eof.remove(name)
                if name == 'control' and control_parent is not None:
                    control_parent.shutdown(socket.SHUT_WR)
                elif not terminal:
                    update_interest(fd)
                    child.stdin.close()
            if code is not None and not fd_names and not active_members(pid, terminal) and not exit_queued:
                emit({'type': 'exit', 'exitCode': code if code >= 0 else None,
                      'signal': signal.Signals(-code).name if code < 0 else None})
                exit_queued = True
                continue
            for key, events in selector.select(0.05):
                fd = key.fd
                if key.data == 'transport':
                    try:
                        n = os.write(1, _outbound[:65536])
                        del _outbound[:n]
                    except BlockingIOError:
                        pass
                    continue
                if key.data == 'rpc':
                    try:
                        chunk = os.read(0, 65536)
                    except BlockingIOError:
                        continue
                    if not chunk:
                        host_open = False
                        selector.unregister(0)
                        begin_stop()
                    else:
                        rpc_buffer.extend(chunk)
                        if len(rpc_buffer) > MAX_PACKET:
                            raise ValueError('transport packet exceeds byte limit')
                        while b'\n' in rpc_buffer:
                            line, _, rest = rpc_buffer.partition(b'\n')
                            rpc_buffer = bytearray(rest)
                            if line:
                                dispatch(json.loads(line))
                    continue
                if events & selectors.EVENT_WRITE:
                    for name, data in pending.items():
                        if inputs.get(name) != fd or not data:
                            continue
                        try:
                            n = os.write(fd, data[:65536])
                            del data[:n]
                        except BlockingIOError:
                            pass
                        except OSError:
                            data.clear()
                            inputs.pop(name, None)
                    update_interest(fd)
                if events & selectors.EVENT_READ and fd in fd_names:
                    name = fd_names[fd]
                    try:
                        data = os.read(fd, 32768)
                    except BlockingIOError:
                        continue
                    except OSError as exc:
                        if terminal and exc.errno == errno.EIO:
                            data = b''
                        else:
                            raise
                    if data:
                        if name in spills:
                            remain = spill_limits[name] - spill_used[name]
                            if remain > 0:
                                piece = data[:remain]
                                spills[name][0].write(piece)
                                spill_used[name] += len(piece)
                        emit({'type': 'output', 'stream': name, 'data': base64.b64encode(data).decode('ascii')})
                    else:
                        fd_names.pop(fd, None)
                        for stream, input_fd in list(inputs.items()):
                            if input_fd == fd:
                                inputs.pop(stream)
                                pending[stream].clear()
                        try:
                            selector.unregister(fd)
                        except KeyError:
                            pass
            if stopping_at is not None and time.monotonic() - stopping_at > grace + 15:
                raise RuntimeError('Linux managed process range did not quiesce after SIGKILL')
        child.wait()
    finally:
        _outbound = None
        os.set_blocking(1, True)
        group_signal(pid, terminal, signal.SIGKILL)
        child.wait(timeout=5)
        selector.close()
        for stream, info in spills.items():
            info[0].close()
        if master is not None:
            os.close(master)
        if control_parent is not None:
            control_parent.close()


def main():
    try:
        raw = bytearray()
        while b'\n' not in raw:
            chunk = os.read(0, 65536)
            if not chunk or len(raw) + len(chunk) > MAX_PACKET:
                raise ValueError('missing or oversized worker start packet')
            raw.extend(chunk)
        first, _, rest = raw.partition(b'\n')
        serve(json.loads(first), rest)
        return 0
    except Exception as exc:
        try:
            emit({'type': 'error', 'error': str(exc), 'errno': getattr(exc, 'errno', None)})
        except OSError:
            pass
        return 125


if __name__ == '__main__':
    sys.exit(main())
