#!/bin/bash
# The command carrier for the wsl-standard shell executor.
#
# `wsl.exe` expands `$VAR`, `$(...)`, and here-strings in ITS OWN argv before the
# distro sees anything, so a command string that travelled as an argv element
# arrived rewritten: `printf '%s' '$HOME'` became `printf '%s' '/home/...'`.
# The command therefore does NOT travel as an argument. It travels in the
# environment, base64-encoded — base64 is inert at the `wsl.exe` boundary and at
# every shell, and an environment VALUE is not re-parsed the way a command line
# is — and this script hands the decoded bytes to a login bash, so expansion
# happens only where the command itself asks for it.
#
# It is invoked as the SINGLE command word of `wsl.exe`:
#
#   wsl.exe -d <distro> --cd <dir> [-- bwrap <profile> --] <this script>
#
# `wsl.exe` runs no shell, so this path is exec'd directly, and `--cd` decides
# the working directory before it starts.
#
# It creates NOTHING: process substitution hands bash a `/dev/fd/N` path, so
# there is no staging file to clean up and nothing that can fail under the
# `read-only` profile, where every writable area is intentionally unavailable.
set -u

if [ -z "${DSH_CMD_B64:-}" ]; then
  echo 'wsl-command: DSH_CMD_B64 is not set' >&2
  exit 125
fi

# `bash -l` runs the script FROM A FILE, which is the `bash -lc` shape being
# replaced: the bytes reach bash verbatim, `$1`/`$?` keep their bash meanings,
# the command's own stdin is this process's stdin, and `exec` makes the script's
# exit status this process's.
exec bash -l <(printf '%s' "$DSH_CMD_B64" | base64 -d)
