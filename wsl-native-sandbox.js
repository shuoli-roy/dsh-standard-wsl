// Linux-side confinement for the WSL execution world.
//
// THE PROBLEM THIS SOLVES
//
// The Windows host's sandbox runner is the ACL restricted-token runner, and it
// confines a Windows process. Wrapping `wsl.exe` in it does not confine what
// happens AFTER `wsl.exe`: the command runs in the Linux kernel, on a different
// filesystem namespace, where a Windows ACL grant means nothing. So the host
// provider cannot express the DSH file policy for a WSL command, and the
// executor must enforce it on the side where the file effects actually occur.
//
// HOW IT ENFORCES
//
// `bubblewrap` inside the distro. The profile is the OFFICIAL Linux profile —
// the same mount set `@deepseek-ai/dsh-sandbox-local` builds for its `bwrap`
// rung — so `workspace-write` means exactly what it means for a native Linux
// harness: the workspace root is writable, `/tmp` is a fresh ephemeral tmpfs,
// and everything else in the system is mounted read-only.
//
//   read-only        --ro-bind / /  --dev /dev  --unshare-pid  --proc /proc  --die-with-parent
//   workspace-write   ...plus  --tmpfs /tmp  --bind <workspace> <workspace>
//   danger-full-access  no confinement at all
//
// FAIL-CLOSED
//
// An unavailable backend never degrades to unconfined execution. `assertAvailable`
// probes the distro for a working `bwrap` once per executor, and `confine`
// refuses to build a profile for anything it cannot express, so a command runs
// confined or does not run. Only `danger-full-access` executes unwrapped, which
// is the one mode whose meaning IS "no confinement".
//
// VERIFIED, NOT ASSUMED
//
// `wsl-sandbox.test.mjs` pins the profile builder against the official
// `bwrapProfileArgs` source and exercises every real mount against a live
// distro, including the denial path. The constants below are copied from the
// installed package rather than guessed:
//
//   - profile           packages/sandbox/sandbox-local/src/profiles.ts
//   - DENIAL_SIGNATURES packages/sandbox/sandbox-local/src/index.ts
//   - RUNNER_FAILURE_RULES  same file
//   - STATIC_ENFORCEMENT    same file

// Resolved from the OFFICIAL dsh installation this preset runs under — see
// `./wsl-harness.js`. Sharing the host's own module instance is the point: the
// error class this file throws has to be the class the seam classifies.
import { SandboxUnavailableError } from './wsl-native-harness.js'
import { PathTranslationError, toLinuxPath } from './wsl-native-path.js'

/** The runner this executor wraps commands in, as seen from inside the distro. */
const BWRAP = 'bwrap'

/**
 * What a working backend looks like from inside the distro.
 *
 * The probe EXECUTES `bwrap --version` rather than merely looking for the
 * binary: a present-but-unrunnable `bwrap` (a broken package, a missing loader)
 * would pass a path lookup and then fail at the first confined command, which
 * is exactly the half-working state fail-closed has to catch.
 */
const PROBE_ARGV = [BWRAP, '--version']

/**
 * The denial dialect of the `bwrap` rung — copied verbatim from the installed
 * `DENIAL_SIGNATURES.bwrap`, and confirmed against a live WSL2 denial.
 */
const BWRAP_DENIAL_SIGNATURES = ['read-only file system']

/**
 * The enforcement completeness the `bwrap` rung claims — copied verbatim from
 * the installed `STATIC_ENFORCEMENT.bwrap`. Bubblewrap governs every promised
 * file effect by construction, and it is the sole Linux candidate here because
 * no probe arbitrates a chain of one.
 */
const BWRAP_ENFORCEMENT = 'full'

/**
 * The signature of a `bwrap` runner-side failure — `bwrap: ` at the start of
 * the runner's own diagnostic, copied from the installed
 * `RUNNER_FAILURE_RULES.bwrap`. Used only for the receipt's `runnerFailed`
 * fact, never as the fail-closed decision (see {@link classifyRunnerFailure}).
 */
const RUNNER_FAILURE_SIGNATURE = 'bwrap: '

/**
 * Build the bwrap profile arguments for one file-effect policy.
 *
 * A faithful copy of the installed `bwrapProfileArgs` (see the module comment
 * for its path). `verify-sandbox-e2e.mjs` compares this output against the
 * official profile for the same policies, so a change upstream that this copy
 * does not follow is a test failure rather than a silent divergence.
 *
 * @param policy - the resolved file-effect policy.
 * @param linuxWorkspaceRoot - the workspace root as the distro spells it.
 * @returns profile arguments, before the `--` separator and the command argv.
 */
function bwrapProfileArgs(policy, linuxWorkspaceRoot) {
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
    args.push('--tmpfs', '/tmp')
    args.push('--bind', linuxWorkspaceRoot, linuxWorkspaceRoot)
  }
  return args
}

/**
 * Whether one settled failure matches a case-insensitive stderr signature.
 * @param exitCode - the settled exit code; null means signal termination.
 * @param stderr - the collected stderr text.
 * @param signatures - the substrings that identify the dialect.
 * @returns true when this is a non-zero exit whose stderr matches.
 */
function matchesSignature(exitCode, stderr, signatures) {
  if (exitCode === null || exitCode === 0) return false
  const lowered = stderr.toLowerCase()
  return signatures.some((signature) => lowered.includes(signature.toLowerCase()))
}

/**
 * Attribute a spawn rejection to the runner executable.
 *
 * `ENOENT`/`EACCES` on argv[0] means `bwrap` could not be started, so the
 * command never ran. The attribution is deliberately narrow — the error path
 * must equal the configured runner program — because the exit-status route
 * cannot make this distinction: a confined command may legitimately print
 * `bwrap: ` or "no such file or directory" on its way to a non-zero exit, and
 * guessing from stderr text alone would turn a real command result into a
 * sandbox failure. A runner that is present but broken is caught by the
 * availability probe instead, which EXECUTES `bwrap --version`.
 * @param error - the spawn rejection.
 * @param runner - argv[0], the executable that establishes confinement.
 * @returns true when the rejection names that executable.
 */
function isRunnerSpawnFailure(error, runner) {
  if (typeof error !== 'object' || error === null) return false
  const { code, path } = error
  if (code !== 'ENOENT' && code !== 'EACCES') return false
  return path === undefined || path === runner
}

/**
 * Whether one settled command was denied by the file policy.
 * @param exitCode - the settled exit code.
 * @param stderr - the collected stderr text.
 * @returns true when the refusal came from the read-only mount.
 */
function classifyDenial(exitCode, stderr) {
  return matchesSignature(exitCode, stderr, BWRAP_DENIAL_SIGNATURES)
}

/**
 * The fatal `bwrap` line in one settled result, or undefined.
 *
 * Kept for the receipt's `runnerFailed` fact: a positive match means the RUNNER
 * failed, so the command never ran. The executor deliberately does NOT use this
 * to fail a call closed — a confined command may legitimately print `bwrap: `
 * on its way to a non-zero exit, so the fail-closed decision is made from the
 * availability probe and from spawn-level ENOENT attribution
 * ({@link isRunnerSpawnFailure}), never from stderr text.
 * @param exitCode - the settled exit code.
 * @param stderr - the collected stderr text.
 * @returns the offending line, or undefined when the evidence is insufficient.
 */
function classifyRunnerFailure(exitCode, stderr) {
  if (exitCode === null || exitCode === 0) return undefined
  for (const line of stderr.split(/\r?\n/)) {
    if (line.toLowerCase().includes(RUNNER_FAILURE_SIGNATURE)) return line
  }
  return undefined
}

/**
 * Raised when a path-valued input cannot be expressed inside the distro.
 * @param error - the translator's failure.
 * @param mode - the mode being confined.
 * @returns the fail-closed error to throw.
 */
function fromPathError(error, mode) {
  if (!(error instanceof PathTranslationError)) throw error
  return new SandboxUnavailableError(mode, error.message)
}

export {
  BWRAP,
  BWRAP_DENIAL_SIGNATURES,
  BWRAP_ENFORCEMENT,
  PROBE_ARGV,
  RUNNER_FAILURE_SIGNATURE,
  bwrapProfileArgs,
  classifyDenial,
  classifyRunnerFailure,
  fromPathError,
  isRunnerSpawnFailure,
  matchesSignature,
  SandboxUnavailableError,
  toLinuxPath,
}
