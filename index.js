/**
 * Host half of the WSL Standard preset bundle.
 *
 * The bundle contributes no host-plane plugin of its own: everything it adds
 * is a preset declaration row in `cordis.patch.yml`, mounted per session inside
 * the preset's own scope. This module exists so the package is a well-formed
 * plugin too, which keeps plugin_manager's install diagnostics meaningful.
 */
export function apply() {}
