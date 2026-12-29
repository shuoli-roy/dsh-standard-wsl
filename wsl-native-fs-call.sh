#!/bin/bash
# In-distro carrier for the wsl-standard ctx.fs provider.
#
# Invoked as ONE ordinary argv element by `wsl.exe`:
#
#   wsl.exe -d <distro> --cd / <this script>
#
# so nothing in this file's own command line is re-parsed by a shell. Two base64
# payloads arrive on stdin as marker-prefixed lines — the helper script and the
# JSON request. Base64 is what makes them safe here: it is inert at the `wsl.exe`
# argv boundary (which expands `$` in its own arguments), inert at the shell, and
# a payload on stdin is not subject to the command-line length limit.
#
# The helper receives the request as raw bytes after a marker line, so a request
# containing quotes, newlines, or any other character survives intact — a
# multi-line `oldString` must not be corrupted by shell quoting.
# Bridge starts this file through /usr/bin/env -i and absolute /bin/bash.
# Guard direct/manual invocation too: no Windows PATH, PYTHONPATH, TMPDIR,
# BASH_ENV or WSLENV reaches the Python helper.
if [ "${DSH_FS_CLEAN:-}" != 1 ]; then
  native_user="$(/usr/bin/id -un)" || exit 1
  native_home="$(/usr/bin/getent passwd "$native_user" | /usr/bin/cut -d: -f6)"
  [ -n "$native_home" ] || exit 1
  exec /usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin "HOME=$native_home" \
    "USER=$native_user" "LOGNAME=$native_user" LANG=C.UTF-8 DSH_FS_CLEAN=1 \
    /bin/bash --noprofile --norc "$0" "$@"
fi
set -u
# Preserve inherited Linux umask for final regular-file creation permissions.
# mktemp creates the carrier directory privately (0700), and the Python helper
# keeps staging files 0600 until their final permissions are applied.

emit() {
  printf '%s%s' 'DSHFS1 ' "$1"
}

work="$(/usr/bin/mktemp -d /tmp/dshfs.XXXXXXXX)" || {
  emit '{"ok":false,"code":"FS_IO_ERROR","message":"cannot create a temp dir"}'
  exit 0
}
trap 'rm -rf "$work"' EXIT

helper_b64=''
request_b64=''
while IFS= read -r line; do
  case "$line" in
    'DSHFS_HELPER '*) helper_b64="${line#DSHFS_HELPER }" ;;
    'DSHFS_REQUEST '*) request_b64="${line#DSHFS_REQUEST }" ;;
  esac
done

if [ -z "$helper_b64" ]; then
  emit '{"ok":false,"code":"FS_IO_ERROR","message":"no helper payload on stdin"}'
  exit 0
fi
if [ -z "$request_b64" ]; then
  emit '{"ok":false,"code":"FS_IO_ERROR","message":"no request payload on stdin"}'
  exit 0
fi

# Each decode writes the PLAIN payload to its destination: `base64 -d` is the
# decoding step, and its output must not be fed to another decoder.
printf '%s' "$helper_b64" | base64 -d >"$work/helper.py" 2>/dev/null || {
  emit '{"ok":false,"code":"FS_IO_ERROR","message":"cannot decode the helper"}'
  exit 0
}
printf '%s' "$request_b64" | base64 -d >"$work/request.json" 2>/dev/null || {
  emit '{"ok":false,"code":"FS_IO_ERROR","message":"cannot decode the request"}'
  exit 0
}

# Hand the helper the marker line followed by the raw request bytes.
{
  printf 'DSHFS_REQUEST '
  cat "$work/request.json"
} | /usr/bin/python3 -I "$work/helper.py"
