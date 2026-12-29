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
FS_PATCH_MISMATCH = 'FS_PATCH_MISMATCH'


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


SYSTEM_WORKSPACE_ROOTS = (
    '/proc', '/sys', '/dev', '/run', '/init', '/boot', '/etc', '/usr', '/bin', '/sbin',
    '/lib', '/lib32', '/lib64', '/var/lib', '/opt',
)
PROTECTED_ADDITIONAL_ROOTS = SYSTEM_WORKSPACE_ROOTS + ('/tmp',)


def under(path, root):
    """Whether `path` is `root` or lies beneath it, comparing components."""
    return path == root or path.startswith('/' if root == '/' else root + '/')


def checked_roots(workspace_root, additional_roots, include_tmp):
    """Canonicalize the policy's writable roots on the Linux side.

    The workspace is a boundary, so it may be a symlink or not-yet-created and
    is resolved through its deepest existing ancestor. Each ADDITIONAL grant is
    a narrow authorization: it must already exist, be a directory, be spelled
    as its own physical path (no symlink alias), and not be a system,
    pseudo-filesystem or ephemeral root. A bad grant is an error, never a
    silent drop or a wider fallback.
    """
    if not isinstance(additional_roots, list):
        raise FsFailure('additional writable roots must be a list', FS_IO_ERROR)
    if not isinstance(workspace_root, str) or not workspace_root.startswith('/') or '\x00' in workspace_root:
        raise FsFailure('workspace root must be an absolute Linux path', FS_IO_ERROR)
    if workspace_root == '/' or any(under(workspace_root, protected)
                                    for protected in SYSTEM_WORKSPACE_ROOTS):
        raise FsFailure('workspace root cannot be the filesystem root or a system directory: %s'
                        % workspace_root, FS_IO_ERROR)
    canonical_workspace = resolve_identity(workspace_root)
    if canonical_workspace == '/' or any(under(canonical_workspace, protected)
                                         for protected in SYSTEM_WORKSPACE_ROOTS):
        raise FsFailure('workspace resolves over a protected system root: %s -> %s'
                        % (workspace_root, canonical_workspace), FS_IO_ERROR)
    roots = []
    if include_tmp:
        roots.append(resolve_identity('/tmp'))
    roots.append(canonical_workspace)
    for root in additional_roots:
        if not isinstance(root, str) or not root.startswith('/') or '\\' in root or '\x00' in root:
            raise FsFailure('additional writable root must be an absolute Linux path: %r' % (root,), FS_IO_ERROR)
        if os.path.normpath(root) != root:
            raise FsFailure('additional writable root must be normalized: %s' % root, FS_IO_ERROR)
        try:
            physical = os.path.realpath(root, strict=True)
        except (FileNotFoundError, NotADirectoryError):
            raise FsFailure('additional writable root does not exist: %s' % root, FS_IO_ERROR)
        except OSError as exc:
            raise FsFailure('cannot inspect additional writable root %s: %s' % (root, exc), error_code_of(exc))
        if physical != root:
            raise FsFailure(
                'additional writable root is a symlink alias; use the physical path %s' % physical,
                FS_IO_ERROR,
            )
        if not os.path.isdir(physical):
            raise FsFailure('additional writable root is not a directory: %s' % root, FS_IO_ERROR)
        if physical == '/' or any(under(physical, protected) for protected in PROTECTED_ADDITIONAL_ROOTS):
            raise FsFailure('additional writable root is protected: %s' % root, FS_IO_ERROR)
        if physical not in roots:
            roots.append(physical)
    return {'roots': roots}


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


def trim_whitespace(value, leading):
    """Trim trailing whitespace, and leading whitespace when requested."""
    start = 0
    end = len(value)
    if leading:
        while start < end and value[start].isspace():
            start += 1
    while end > start and value[end - 1].isspace():
        end -= 1
    return value[start:end]


def normalize_punctuation(value):
    """Normalize the same punctuation classes as the installed text matcher."""
    value = trim_whitespace(value, True)
    out = []
    for char in value:
        code = ord(char)
        if 0x2010 <= code <= 0x2015 or code == 0x2212:
            out.append('-')
        elif 0x2018 <= code <= 0x201B:
            out.append("'")
        elif 0x201C <= code <= 0x201F:
            out.append('"')
        elif code == 0x00A0 or 0x2002 <= code <= 0x200A or code in (0x202F, 0x205F, 0x3000):
            out.append(' ')
        else:
            out.append(char)
    return ''.join(out)


MATCH_PASSES = (
    lambda value: value,
    lambda value: trim_whitespace(value, False),
    lambda value: trim_whitespace(value, True),
    normalize_punctuation,
)


def seek_sequence(lines, pattern, start, eof):
    """Find the first line range matching one hunk pattern, as the host does."""
    if not pattern:
        return start
    if len(pattern) > len(lines):
        return None
    last = len(lines) - len(pattern)
    first = last if eof else start
    for normalize in MATCH_PASSES:
        expected = [normalize(line) for line in pattern]
        for index in range(first, last + 1):
            if all(normalize(lines[index + offset]) == line for offset, line in enumerate(expected)):
                return index
    return None


def apply_hunks(before, hunks, display):
    """Apply parsed patch hunks to LF-normalized text, mirroring the host."""
    if not isinstance(hunks, list):
        raise FsFailure('invalid patch hunks', FS_IO_ERROR)
    original = before.split('\n')
    if original and original[-1] == '':
        original.pop()
    replacements = []
    line_index = 0
    for hunk in hunks:
        if not isinstance(hunk, dict):
            raise FsFailure('invalid patch hunk', FS_IO_ERROR)
        context = hunk.get('context')
        if context is not None:
            found = seek_sequence(original, [context], line_index, False)
            if found is None:
                raise FsFailure('cannot patch "%s": hunk at patch line %s (context) does not match'
                                % (display, hunk.get('lineNumber')), FS_PATCH_MISMATCH)
            line_index = found + 1
        old_lines = list(hunk.get('oldLines') or [])
        new_lines = list(hunk.get('newLines') or [])
        if not old_lines:
            start = len(original) - 1 if original and original[-1] == '' else len(original)
            replacements.append((start, 0, new_lines))
            continue
        pattern = old_lines
        found = seek_sequence(original, pattern, line_index, bool(hunk.get('isEndOfFile')))
        if found is None and pattern and pattern[-1] == '':
            pattern = pattern[:-1]
            if new_lines and new_lines[-1] == '':
                new_lines = new_lines[:-1]
            found = seek_sequence(original, pattern, line_index, bool(hunk.get('isEndOfFile')))
        if found is None:
            raise FsFailure('cannot patch "%s": hunk at patch line %s (oldLines) does not match'
                            % (display, hunk.get('lineNumber')), FS_PATCH_MISMATCH)
        replacements.append((found, len(pattern), new_lines))
        line_index = found + len(pattern)
    replacements.sort(key=lambda item: item[0])
    lines = original
    for start, old_length, new_lines in reversed(replacements):
        lines = lines[:start] + new_lines + lines[start + old_length:]
    if not lines or lines[-1] != '':
        lines.append('')
    return '\n'.join(lines)


def patch_text(target, display, hunks, expected, roots):
    """Apply an apply_patch update with version guard and root fence."""
    target = enforce_roots(target, roots)
    existing = probe(target)
    if existing is None:
        raise FsFailure('cannot patch "%s": file changed since it was read' % display, FS_STALE_VERSION)
    if existing['type'] != 'file':
        raise FsFailure('cannot patch "%s": not a regular file' % display, FS_NOT_REGULAR_FILE)
    if expected is not None:
        if not isinstance(expected, dict) or expected.get('version') != existing['version']:
            raise FsFailure('cannot patch "%s": file changed since it was read' % display, FS_STALE_VERSION)
    raw = read_text(target, display)
    original = decode_text(raw, display)
    ending = detect_line_endings(original)
    normalized = original.replace('\r\n', '\n')
    after = apply_hunks(normalized, hunks, display)
    content = restore_line_endings(after, ending).encode('utf-8')
    atomic_write(target, content, existing['mode'], False, display, roots, expected)
    return {'info': probe(target), 'before': normalized, 'after': after}


def delete_file(target, display, expected, roots):
    """Delete one regular file after the root fence and version guard."""
    target = enforce_roots(target, roots)
    existing = probe(target)
    if existing is None:
        raise FsFailure('cannot delete "%s": file changed since it was read' % display, FS_STALE_VERSION)
    if existing['type'] != 'file':
        raise FsFailure('cannot delete "%s": not a regular file' % display, FS_NOT_REGULAR_FILE)
    if expected is not None:
        if not isinstance(expected, dict) or expected.get('version') != existing['version']:
            raise FsFailure('cannot delete "%s": file changed since it was read' % display, FS_STALE_VERSION)
    before = None
    try:
        raw = read_text(target, display)
        if len(raw) <= 1024 * 1024:
            before = decode_text(raw, display)
    except FsFailure:
        before = None
    if enforce_roots(target, roots) != target:
        raise FsFailure('target identity changed before deletion', FS_SANDBOX_DENIED)
    try:
        os.unlink(target)
    except OSError as exc:
        raise FsFailure('cannot delete "%s": %s' % (display, exc), error_code_of(exc))
    return {'before': before}


def move_file(source, source_display, destination, destination_display, options, roots):
    """Move one text file, optionally applying hunks, with both paths fenced."""
    if not isinstance(options, dict):
        raise FsFailure('invalid move options', FS_IO_ERROR)
    source = enforce_roots(source, roots)
    destination = enforce_roots(destination, roots)
    source_info = probe(source)
    if source_info is None:
        raise FsFailure('cannot move "%s": file changed since it was read' % source_display, FS_STALE_VERSION)
    if source_info['type'] != 'file':
        raise FsFailure('cannot move "%s": not a regular file' % source_display, FS_NOT_REGULAR_FILE)
    expected_source = options.get('expectedSource')
    if expected_source is not None:
        if not isinstance(expected_source, dict) or expected_source.get('version') != source_info['version']:
            raise FsFailure('cannot move "%s": file changed since it was read' % source_display, FS_STALE_VERSION)
    existing = probe(destination)
    if existing is not None and existing['type'] != 'file':
        raise FsFailure('cannot move to "%s": not a regular file' % destination_display, FS_NOT_REGULAR_FILE)
    expected_destination = options.get('expectedDestination')
    create_if_absent = False
    if expected_destination is not None:
        if not isinstance(expected_destination, dict):
            raise FsFailure('invalid move destination intent', FS_IO_ERROR)
        kind = expected_destination.get('kind')
        if kind == 'createIfAbsent':
            if existing is not None:
                raise FsFailure('cannot overwrite existing "%s" without reading it first' % destination_display,
                                FS_NOT_OBSERVED)
            create_if_absent = True
        elif kind == 'replaceIfVersion':
            if existing is None or existing['version'] != expected_destination.get('version'):
                raise FsFailure('cannot move to "%s": file changed since it was read' % destination_display,
                                FS_STALE_VERSION)
        elif kind is not None:
            raise FsFailure('invalid move destination intent kind', FS_IO_ERROR)
    raw = read_text(source, source_display)
    original = decode_text(raw, source_display)
    ending = detect_line_endings(original)
    normalized = original.replace('\r\n', '\n')
    hunks = options.get('hunks')
    after = apply_hunks(normalized, hunks, source_display) if hunks is not None else normalized
    content = restore_line_endings(after, ending).encode('utf-8')
    destination_before = None
    if existing is not None:
        try:
            destination_before = decode_text(read_text(destination, destination_display), destination_display)
        except FsFailure:
            destination_before = None
    atomic_write(destination, content, source_info['mode'], create_if_absent,
                 destination_display, roots, expected_destination)
    destination_info = probe(destination)
    outcome = {
        'operation': 'update' if existing is not None else 'create',
        'version': destination_info['version'] if destination_info is not None
                   else 'missing:' + destination,
        'before': destination_before,
        'after': after,
    }
    source_before = normalized if len(raw) <= 1024 * 1024 else None
    try:
        if enforce_roots(source, roots) != source:
            raise FsFailure('source identity changed before deletion', FS_SANDBOX_DENIED)
        os.unlink(source)
    except FsFailure as failure:
        return {'sourceBefore': source_before, 'destination': outcome, 'sourceDeleted': False,
                'sourceFailure': {'code': failure.code, 'message': str(failure)}}
    except OSError as exc:
        failure = FsFailure('cannot remove source "%s": %s' % (source_display, exc), error_code_of(exc))
        return {'sourceBefore': source_before, 'destination': outcome, 'sourceDeleted': False,
                'sourceFailure': {'code': failure.code, 'message': str(failure)}}
    return {'sourceBefore': source_before, 'destination': outcome, 'sourceDeleted': True}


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
    if op == 'checkRoots':
        return checked_roots(
            request.get('workspaceRoot'),
            request.get('additionalRoots', []),
            request.get('includeTmp', True) is True,
        )
    if op == 'patch':
        return patch_text(request['target'], display, request.get('hunks'),
                          request.get('expected'), request.get('allowedRoots'))
    if op == 'delete':
        return delete_file(request['target'], display, request.get('expected'), request.get('allowedRoots'))
    if op == 'move':
        return move_file(request['target'], display, request['destination'],
                         request.get('displayDest') or request['destination'], request.get('options'),
                         request.get('allowedRoots'))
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
