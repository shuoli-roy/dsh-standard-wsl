// Pure helpers for the `/wsl-doctor` command.
//
// The startup plugin owns the live services and reuses its existing
// environment report; this module owns flag parsing, the read-only Office
// probe script and the stable JSON/text summary shape. Keeping it pure lets
// tests cover the machine-readable contract without loading the DSH runtime.

import { activeConfinement } from './wsl-native-boundary-text.js'

/** Prefix for disposable write-probe file names, so cleanup targets are recognizable. */
export const WRITE_PROBE_PREFIX = '.dsh-write-probe-'

/** Read-only Python probe: imports the Office modules the preset promises. */
export const OFFICE_PROBE = String.raw`import json, sys
required = [('numpy', 'numpy'), ('pandas', 'pandas'), ('docx', 'python-docx'),
            ('pptx', 'python-pptx'), ('openpyxl', 'openpyxl'), ('PIL', 'Pillow'),
            ('lxml', 'lxml'), ('xlsxwriter', 'XlsxWriter')]
missing = []
for module, distribution in required:
    try:
        __import__(module)
    except Exception:
        missing.append(distribution)
print(json.dumps({'ok': not missing, 'missing': missing, 'python': sys.executable}))
`

/**
 * Parse `/wsl-doctor` arguments. Both flags are read-only; `--check` documents
 * that intent, `--json` selects machine-readable output.
 * @param rawInput - everything after the command name.
 * @returns the selected flags.
 * @throws {Error} for an unknown argument.
 */
export function parseDoctorFlags(rawInput) {
  const flags = { json: false, check: false, probe: false }
  for (const token of String(rawInput ?? '').trim().split(/\s+/).filter(Boolean)) {
    if (token === '--json') flags.json = true
    else if (token === '--check') flags.check = true
    else if (token === '--probe') flags.probe = true
    else throw new Error('unknown /wsl-doctor argument ' + JSON.stringify(token) + '; usage: /wsl-doctor [--json] [--check] [--probe]')
  }
  return flags
}

/**
 * Fold disposable write-probe check results into one verdict.
 * @param checks - individual `{name, ok, detail}` results.
 * @param hasExtraRoot - whether an additional root was configured and probed.
 * @returns the probe summary used by the JSON/text output.
 */
export function summarizeWriteProbe(checks, hasExtraRoot) {
  const failed = checks.filter(check => check.ok !== true && check.skipped !== true)
  const cleanup = checks.find(check => check.name === 'cleanup')
  return {
    ok: failed.length === 0,
    hasExtraRoot: Boolean(hasExtraRoot),
    checks,
    cleanup: cleanup ?? null,
    ...(failed.length > 0 ? { failure: failed[0].name + ': ' + failed[0].detail } : {}),
  }
}

/** Whether an optional deep-check result should keep the doctor from being ready. */
function deepOk(value) {
  return value === undefined || value === null || value.ok !== false || value.skipped === true
}

/**
 * Build the machine-readable doctor summary from the shared startup report.
 * @param report - the `checkedReport` result.
 * @param policy - the resolved WSL policy, or undefined.
 * @param extras - distro/user/home, Office result and path mapping result.
 * @returns a JSON-safe object with stable field names.
 */
export function summarizeDoctor(report, policy, extras = {}) {
  const confinement = activeConfinement(policy)
  return {
    ready: Boolean(report?.ready) && deepOk(extras.office) && deepOk(extras.mapping) && deepOk(extras.probe),
    distro: extras.distro ?? null,
    user: extras.user ?? null,
    home: extras.home ?? null,
    workspace: report?.workspace ?? null,
    canonicalWorkspace: report?.canonicalWorkspace ?? null,
    filesystem: report?.filesystem ?? null,
    policy: {
      mode: policy?.mode ?? null,
      workspaceRoot: policy?.workspaceRoot ?? null,
      additionalWritableRoots: policy?.additionalWritableRoots ?? [],
    },
    activeConfinement: confinement.mode,
    confinementDetail: confinement.detail,
    office: extras.office ?? null,
    pathMapping: extras.mapping ?? null,
    writeProbe: extras.probe ?? null,
    toolchain: report?.toolchain ?? null,
    checks: report?.checks ?? [],
    notes: report?.notes ?? [],
    readOnly: extras.probe === undefined,
  }
}

/**
 * Human-readable doctor output: the shared report plus the deep checks.
 * @param report - the shared startup report.
 * @param summary - {@link summarizeDoctor} output.
 * @param extras - Office and mapping results.
 * @returns the complete text output.
 */
export function formatDoctorText(report, summary, extras = {}) {
  const lines = [report?.text ?? 'WSL Native environment report unavailable']
  if (extras.office !== undefined) {
    lines.push('', 'Office:', (extras.office.ok ? '✓ ' : '✗ ') + 'python packages: ' + extras.office.detail)
  }
  if (extras.mapping !== undefined) {
    lines.push('', 'Path mapping:', (extras.mapping.ok ? '✓ ' : '✗ ') + extras.mapping.detail)
  }
  if (extras.probe !== undefined) {
    lines.push('', 'Write probe:')
    if (extras.probe.skipped) {
      lines.push('  ⚠ skipped: ' + (extras.probe.checks[0]?.detail ?? 'not applicable'))
    } else {
      for (const check of extras.probe.checks) {
        if (check.skipped) lines.push('  ⚠ ' + check.name + ': ' + check.detail)
        else lines.push('  ' + (check.ok ? '✓ ' : '✗ ') + check.name + ': ' + check.detail)
      }
      const cleanup = extras.probe.checks.find(check => check.name === 'cleanup')
      if (cleanup !== undefined && cleanup.ok !== true) {
        lines.push('  ✗ cleanup FAILED: ' + cleanup.detail + '; temporary files may remain')
      }
      if (extras.probe.ok) {
        lines.push('  ✓ write probe passed; ' + (cleanup?.ok === true
          ? 'cleanup verified: temporary files were removed'
          : 'cleanup result unavailable'))
      } else {
        lines.push('  ✗ write probe FAILED')
      }
    }
    if (extras.probe.skipped) {
      lines.push('', 'Write probe not run: no files were created or changed.')
    } else {
      lines.push('', 'Write probe run: disposable files may have been created for this explicit probe; ' +
        'no install, download or persistent configuration change was made.')
    }
  } else {
    lines.push('', 'Read-only doctor: nothing was installed, downloaded or changed.')
  }
  lines.push('', 'Active confinement: ' + summary.confinementDetail)
  lines.push('Machine-readable output: /wsl-doctor --json')
  return lines.join('\n')
}
