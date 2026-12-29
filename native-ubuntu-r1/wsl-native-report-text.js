// Pure startup-report rendering.
//
// The live startup plugin owns probes and checks; this module only turns a
// report's ordered checks into text. Keeping it pure lets tests assert that a
// section heading appears once even when checks are grouped defensively, and
// that a later `Grants` section still renders its additional roots.

/** Heading shared by `/wsl-environment` and the model-visible startup report. */
export const REPORT_HEADER = 'WSL Native Mode — startup environment check'

/**
 * Render one startup report.
 * @param report - `{ checks, notes?, warning?, policyWarning? }`.
 * @returns the complete text, with one heading per section.
 */
export function renderReportText(report) {
  const lines = [REPORT_HEADER]
  const seen = new Set()
  let section
  for (const item of report.checks ?? []) {
    if (item.section !== section) {
      section = item.section
      if (seen.has(section)) {
        // Defensive: a future check appended out of order must not create a
        // second heading with the same name. Mark it as a continuation so the
        // items keep a visible section without duplicating the heading.
        lines.push(section + ' (continued):')
      } else {
        seen.add(section)
        lines.push(section + ':')
      }
    }
    lines.push((item.ok ? '✓ ' : '✗ ') + item.label + ': ' + item.detail)
  }
  for (const note of report.notes ?? []) lines.push('', note)
  if (report.warning) lines.push('', report.warning)
  if (report.policyWarning) lines.push('', report.policyWarning)
  return lines.join('\n')
}
