#!/usr/bin/env python3
"""In-distro filesystem helper for the wsl-standard preset's ctx.fs provider.

It runs INSIDE the WSL distro, over the pipe carrier the shell executor uses
(`base64`-decoded bytes on stdin), so no shell ever parses anything it reads and
no argument it receives goes through `wsl.exe`'s own `$` expansion.

Protocol: one request object on stdin as JSON; one response object on stdout as
JSON, prefixed with a marker line so the Linux stdout cannot be confused with the
host-side transport protocol. Every error becomes a structured code in the
response rather than a Python traceback.

The semantics below — version identity, literal edit, line-ending restoration,
and atomic publication — are ported from the installed
`@deepseek-ai/dsh-fs-local@0.1.2-rc.1` (`packages/fs/fs-local`), with the same
error-code vocabulary from `@deepseek-ai/dsh-fs`.
"""

import json
import os
import stat as statmod
import sys
import tempfile

MARKER = 'DSHFS1 '
MAX_STDIN_BYTES = 256 * 1024 * 1024

# Error codes are the seam's vocabulary; `dsh-fs` owns them.
FS_NOT_FOUND = 'FS_NOT_FOUND'
FS_NOT_REGULAR_FILE = 'FS_NOT_REGULAR_FILE'
FS_NOT_DIRECTORY = 'FS_NOT_DIRECTORY'
FS_NOT_TEXT = 'FS_NOT_TEXT'
FS_TOO_LARGE = 'FS_TOO_LARGE'
FS_NOT_OBSERVED = 'FS_NOT_OBSERVED'
FS_PERMISSION_DENIED = 'FS_PERMISSION_DENIED'
FS_IO_ERROR = 'FS_IO_ERROR'
FS_ABORTED = 'FS_ABORTED'
FS_STALE_VERSION = 'FS_STALE_VERSION'
FS_EDIT_NOT_FOUND = 'FS_EDIT_NOT_FOUND'
FS_EDIT_NOT_UNIQUE = 'FS_EDIT_NOT_UNIQUE'


class FsFailure(Exception):
    """A structured failure carrying one of the seam's error codes."""

    def __init__(self, message, code):
        super().__init__(message)
        self.code = code


def error_code_of(exc):
    """Map an OSError to the seam's vocabulary."""
    if isinstance(exc, FileNotFoundError):
        return FS_NOT_FOUND
    if isinstance(exc, NotADirectoryError):
        return FS_NOT_FOUND
    if isinstance(exc, IsADirectoryError):
        return FS_NOT_REGULAR_FILE
    if isinstance(exc, PermissionError):
        return FS_PERMISSION_DENIED
    return FS_IO_ERROR


def version_of(st):
    """Opaque version token from high-resolution identity and freshness metadata.

    Mirrors the installed `versionOf`: dev/ino/size/mtime/ctime, in nanoseconds.
    """
    return '%d:%d:%d:%d:%d' % (
        st.st_dev,
        st.st_ino,
        st.st_size,
        st.st_mtime_ns,
        st.st_ctime_ns,
    )


def type_of(st, follow=True):
    """The seam's three-way type vocabulary."""
    mode = st.st_mode
    if statmod.S_ISREG(mode):
        return 'file'
    if statmod.S_ISDIR(mode):
        return 'directory'
    if not follow and statmod.S_ISLNK(mode):
        return 'symlink'
    return 'other'


def probe(target, follow=True):
    """Probe one path: metadata, or None when it (or a parent) does not exist."""
    try:
        st = os.stat(target, follow_symlinks=follow)
    except (FileNotFoundError, NotADirectoryError):
        return None
    except OSError as exc:
        raise FsFailure(str(exc), error_code_of(exc))
    return {
        'version': version_of(st),
        'mode': statmod.S_IMODE(st.st_mode),
        'type': type_of(st, follow),
        'size': st.st_size,
    }


def resolve_identity(target):
    """Resolve a target to its realpath identity.

    A missing target resolves the deepest EXISTING ancestor and re-appends the
    missing suffix, so identity survives a symlinked ancestor and is stable
    before and after creation.
    """
    try:
        return os.path.realpath(target, strict=True)
    except (FileNotFoundError, NotADirectoryError):
        pass
    except OSError as exc:
        raise FsFailure(str(exc), error_code_of(exc))
    # realpath also follows a dangling final symlink, so aliases keep the same
    # identity before the referent is created. strict=True above fails loudly on
    # loops and permission errors; only absent components reach this fallback.
    return os.path.realpath(target, strict=False)


def read_text(target, display, max_bytes=None, offset=None, length=None):
    """Whole regular UTF-8 text, rejecting binaries and invalid UTF-8."""
    try:
        with os.fdopen(os.open(target, os.O_RDONLY | os.O_NONBLOCK), 'rb') as handle:
            info = os.fstat(handle.fileno())
            if not statmod.S_ISREG(info.st_mode):
                raise FsFailure('cannot read "%s": not a regular file' % display, FS_NOT_REGULAR_FILE)
            if max_bytes is not None:
                if info.st_size > max_bytes:
                    raise FsFailure('content exceeds %d-byte limit' % max_bytes, FS_TOO_LARGE)
                # One sentinel byte catches growth after fstat without buffering
                # unbounded data; never transfer that byte to the caller.
                chunks = []
                total = 0
                while True:
                    chunk = handle.read(min(1024 * 1024, max_bytes + 1 - total))
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        raise FsFailure('content exceeds %d-byte limit' % max_bytes, FS_TOO_LARGE)
                    chunks.append(chunk)
                raw = b''.join(chunks)
            elif offset is not None:
                handle.seek(offset)
                chunks = []
                remaining = length
                while remaining:
                    chunk = handle.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    chunks.append(chunk)
                    remaining -= len(chunk)
                raw = b''.join(chunks)
            else:
                raw = handle.read()
    except FsFailure:
        raise
    except OSError as exc:
        if isinstance(exc, FileNotFoundError):
            raise FsFailure('cannot read "%s": not found' % display, FS_NOT_FOUND)
        if isinstance(exc, IsADirectoryError):
            raise FsFailure('cannot read "%s": not a regular file' % display, FS_NOT_REGULAR_FILE)
        raise FsFailure('cannot read "%s": %s' % (display, exc), error_code_of(exc))
    return raw


def decode_text(raw, display):
    """Strict UTF-8 decoding with the seam's binary/NUL guard."""
    if b'\x00' in raw[:8192]:
        raise FsFailure('cannot read "%s": binary file' % display, FS_NOT_TEXT)
    try:
        return raw.decode('utf-8')
    except UnicodeDecodeError:
        raise FsFailure('cannot read "%s": invalid UTF-8 text' % display, FS_NOT_TEXT)


def detect_line_endings(raw):
    """The dominant line ending, mirroring the installed detector."""
    crlf = raw.count('\r\n')
    lf = raw.count('\n') - crlf
    if crlf > lf:
        return '\r\n'
    if lf > 0:
        return '\n'
    return None


def restore_line_endings(content, ending):
    """Re-apply the file's dominant ending to an edit's result."""
    if ending is None:
        return content
    normalized = content.replace('\r\n', '\n')
    if ending == '\r\n':
        return normalized.replace('\n', '\r\n')
    return normalized


def apply_literal_edit(content, old, new, replace_all, display):
    """Literal search/replace, refusing an absent or ambiguous match."""
    count = content.count(old)
    if count == 0:
        raise FsFailure('cannot edit "%s": the old string was not found' % display, FS_EDIT_NOT_FOUND)
    if count > 1 and not replace_all:
        raise FsFailure(
            'cannot edit "%s": the old string is not unique (%d matches); provide more context or set replaceAll'
            % (display, count),
            FS_EDIT_NOT_UNIQUE,
        )
    if replace_all:
        return content.replace(old, new)
    return content.replace(old, new, 1)


def enforce_roots(target, roots):
    """Trusted policy fence, repeated at publication; not a kernel sandbox."""
    canonical = resolve_identity(target)
    if roots is not None:
        if not isinstance(roots, list) or not roots:
            raise FsFailure('no writable roots', 'FS_SANDBOX_DENIED')
        canonical_roots = [resolve_identity(root) for root in roots]
        # Bridge sends canonical roots, not aliases. Do not silently authorize
        # a new referent if a previously checked root was swapped to a symlink.
        if canonical_roots != roots:
            raise FsFailure('writable root identity changed', 'FS_SANDBOX_DENIED')
        if not any(os.path.commonpath([canonical, root]) == root for root in canonical_roots):
            raise FsFailure('symlink target lies outside writable roots', 'FS_SANDBOX_DENIED')
    return canonical


def atomic_write(target, content_bytes, mode, create_if_absent, display, roots=None, expected=None):
    """Publish content atomically through a temp file in the TARGET directory.

    Same-directory staging is what makes `os.replace` a same-filesystem, atomic
    rename: a reader sees either the old bytes or the new bytes, never a partial
    file. `createIfAbsent` publishes with a hard link instead, so a concurrent
    creator wins and this write is rejected rather than clobbering it.

    `os.link` PUBLISHES WITHOUT CONSUMING the staging file — unlike
    `os.replace` — so the link path must unlink the staging file itself. Leaving
    that to the failure-only cleanup below would strand one full-size temp file
    per successful create.
    """
    target = enforce_roots(target, roots)
    directory = os.path.dirname(target) or '.'
    try:
        os.makedirs(directory, exist_ok=True)
    except OSError as exc:
        raise FsFailure('cannot write "%s": %s' % (display, exc), error_code_of(exc))
    handle, temp_path = tempfile.mkstemp(prefix='.%s.' % os.path.basename(target), suffix='.tmp', dir=directory)
    published = False
    removed = False
    try:
        # Private staging remains 0600 while bytes are written. The final mode
        # preserves existing chmod or follows ordinary Linux 0666 & umask for
        # new files. This helper is a one-shot, single-threaded process, so the
        # momentary umask query cannot race another thread's file creation.
        final_mode = mode
        if final_mode is None:
            current_umask = os.umask(0)
            os.umask(current_umask)
            final_mode = 0o666 & ~current_umask
        written = 0
        while written < len(content_bytes):
            written += os.write(handle, content_bytes[written:])
        # Mandatory: never publish if applying the intended permissions fails.
        os.fchmod(handle, final_mode)
        os.fsync(handle)
        os.close(handle)
        handle = None
        if enforce_roots(target, roots) != target:
            raise FsFailure('target identity changed before publication', 'FS_SANDBOX_DENIED')
        current = probe(target)
        validate_expected(expected, current, display)
        if create_if_absent:
            try:
                os.link(temp_path, target)
                published = True
            except FileExistsError:
                raise FsFailure(
                    'cannot overwrite existing "%s" without reading it first' % display,
                    FS_NOT_OBSERVED,
                )
            except OSError as exc:
                raise FsFailure('cannot write "%s": %s' % (display, exc), error_code_of(exc))
            # The link added a name; the staging name must still go away.
            try:
                os.unlink(temp_path)
                removed = True
            except OSError:
                # On Windows the link is copy+rename and may have consumed it;
                # anything else is retried by the cleanup below.
                removed = not os.path.exists(temp_path)
        else:
            try:
                os.replace(temp_path, target)
                published = True
                removed = True
            except OSError as exc:
                raise FsFailure('cannot write "%s": %s' % (display, exc), error_code_of(exc))
        # Flush the directory entry so the publication survives a crash.
        try:
            dir_fd = os.open(directory, os.O_RDONLY)
            try:
                os.fsync(dir_fd)
            finally:
                os.close(dir_fd)
        except OSError:
            pass
    finally:
        if handle is not None:
            try:
                os.close(handle)
            except OSError:
                pass
        # Never leave private staging debris behind, on any path.
        if not removed:
            try:
                os.unlink(temp_path)
            except OSError:
                pass


def list_dir(target, display):
    """List direct children in stable name order; contents are never read."""
    info = probe(target)
    if info is None:
        raise FsFailure('cannot list "%s": not found' % display, FS_NOT_FOUND)
    if info['type'] != 'directory':
        raise FsFailure('cannot list "%s": not a directory' % display, FS_NOT_DIRECTORY)
    try:
        names = sorted(os.listdir(target))
    except OSError as exc:
        raise FsFailure('cannot list "%s": %s' % (display, exc), error_code_of(exc))
    entries = []
    for name in names:
        child = os.path.join(target, name)
        child_info = probe(child)
        entry = {'name': name, 'type': child_info['type'] if child_info else 'other'}
        if child_info is not None:
            entry['version'] = child_info['version']
            if child_info['type'] == 'file':
                entry['size'] = child_info['size']
        # Listings expose referent metadata and the same canonical identity as
        # resolve(). Symlink identity itself remains available through lstat().
        # Never substitute an unresolved alias after a resolution error.
        entry['targetKey'] = resolve_identity(child)
        entries.append(entry)
    return {'entries': entries}


def validate_expected(expected, existing, display):
    if expected is None:
        return
    if not isinstance(expected, dict):
        raise FsFailure('invalid expected intent', FS_IO_ERROR)
    kind = expected.get('kind', 'replaceIfVersion')
    if kind == 'createIfAbsent':
        if existing is not None:
            raise FsFailure('cannot overwrite existing "%s" without reading it first' % display, FS_NOT_OBSERVED)
    elif kind == 'replaceIfVersion':
        if not isinstance(expected.get('version'), str) or not expected['version']:
            raise FsFailure('invalid expected version', FS_IO_ERROR)
        if existing is None or existing['version'] != expected['version']:
            raise FsFailure('cannot write "%s": file changed since it was read' % display, FS_STALE_VERSION)
    else:
        raise FsFailure('invalid expected intent kind', FS_IO_ERROR)


def nonnegative_integer(value, label):
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 9007199254740991:
        raise FsFailure('%s must be a non-negative safe integer' % label, FS_IO_ERROR)
    return value


def handle(request):
    """Dispatch one request object."""
    op = request.get('op')
    display = request.get('display') or request.get('path') or ''
    if op in ('write', 'edit'):
        request = dict(request)
        request['target'] = enforce_roots(request['target'], request.get('allowedRoots'))
    if op == 'resolve':
        target = request['path']
        try:
            return {'targetKey': resolve_identity(target)}
        except FsFailure:
            raise
    if op == 'stat':
        info = probe(request['target'])
        return {'info': info}
    if op == 'lstat':
        info = probe(request['target'], follow=False)
        return {'info': info}
    if op == 'list':
        return list_dir(request['target'], display)
    if op == 'read':
        raw = read_text(request['target'], display)
        return {'text': decode_text(raw, display), 'bytes': len(raw)}
    if op == 'readBytes':
        cap = nonnegative_integer(request.get('maxBytes'), 'maxBytes')
        raw = read_text(request['target'], display, max_bytes=cap)
        return {'base64': __import__('base64').b64encode(raw).decode('ascii')}
    if op == 'readByteRange':
        offset = nonnegative_integer(request.get('offset'), 'offset')
        length = nonnegative_integer(request.get('length'), 'length')
        raw = read_text(request['target'], display, offset=offset, length=length)
        return {'base64': __import__('base64').b64encode(raw).decode('ascii')}
    if op == 'write':
        content = request['content'].encode('utf-8')
        expected = request.get('expected')
        existing = probe(request['target'])
        if existing is not None and existing['type'] != 'file':
            raise FsFailure('cannot write "%s": not a regular file' % display, FS_NOT_REGULAR_FILE)
        if expected is not None and (not isinstance(expected, dict) or 'kind' not in expected):
            raise FsFailure('write expected intent requires kind', FS_IO_ERROR)
        validate_expected(expected, existing, display)
        mode = existing['mode'] if existing is not None else None
        atomic_write(request['target'], content, mode, expected is not None and expected['kind'] == 'createIfAbsent', display, request.get('allowedRoots'), expected)
        after = probe(request['target'])
        return {'operation': 'update' if existing is not None else 'create', 'info': after}
    if op == 'edit':
        target = request['target']
        existing = probe(target)
        if existing is None:
            raise FsFailure('cannot edit "%s": file changed since it was read' % display, FS_STALE_VERSION)
        if existing['type'] != 'file':
            raise FsFailure('cannot edit "%s": not a regular file' % display, FS_NOT_REGULAR_FILE)
        expected = request.get('expected')
        if expected is not None and (not isinstance(expected, dict) or 'kind' in expected):
            raise FsFailure('edit expected requires only a version guard', FS_IO_ERROR)
        validate_expected(expected, existing, display)
        raw = read_text(target, display)
        original = decode_text(raw, display)
        ending = detect_line_endings(original)
        edited = apply_literal_edit(original, request['oldString'], request['newString'], bool(request.get('replaceAll')), display)
        content = restore_line_endings(edited, ending).encode('utf-8')
        atomic_write(target, content, existing['mode'], False, display, request.get('allowedRoots'), expected)
        after = probe(target)
        return {'info': after, 'before': original, 'after': edited}
    raise FsFailure('unknown op "%s"' % op, FS_IO_ERROR)


def main():
    """Read one request from stdin, dispatch it, print one response.

    The request arrives after a marker line, so the JSON may contain any
    character including quotes and newlines: a naive line-split would corrupt a
    multi-line `oldString`, which is exactly the kind of file this backend has
    to edit correctly.
    """
    raw = sys.stdin.buffer.read(MAX_STDIN_BYTES + 1)
    if len(raw) > MAX_STDIN_BYTES:
        sys.stdout.write(MARKER + json.dumps({'ok': False, 'code': FS_TOO_LARGE, 'message': 'request too large'}))
        return 0
    marker = b'DSHFS_REQUEST '
    index = raw.find(marker)
    if index < 0:
        sys.stdout.write(MARKER + json.dumps({'ok': False, 'code': FS_IO_ERROR, 'message': 'no request marker on stdin'}))
        return 0
    payload = raw[index + len(marker):]
    # Carrier marker is a prefix, not a line: JSON newlines must not be dropped.
    try:
        request = json.loads(payload.decode('utf-8'))
    except Exception as exc:  # noqa: BLE001 - any parse failure is a bad request
        sys.stdout.write(MARKER + json.dumps({'ok': False, 'code': FS_IO_ERROR, 'message': 'bad request: %s' % exc}))
        return 0
    try:
        result = handle(request)
        sys.stdout.write(MARKER + json.dumps({'ok': True, 'data': result}))
        return 0
    except FsFailure as failure:
        sys.stdout.write(MARKER + json.dumps({'ok': False, 'code': failure.code, 'message': str(failure)}))
        return 0
    except OSError as exc:
        sys.stdout.write(MARKER + json.dumps({'ok': False, 'code': error_code_of(exc), 'message': str(exc)}))
        return 0
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        sys.stdout.write(MARKER + json.dumps({'ok': False, 'code': FS_IO_ERROR, 'message': 'invalid request: %s' % exc}))
        return 0


if __name__ == '__main__':
    sys.exit(main())
