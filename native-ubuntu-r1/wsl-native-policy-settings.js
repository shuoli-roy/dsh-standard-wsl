// Pure effective-policy settings resolution.
//
// The top-level `wsl-policy-settings` service is the supported user override
// surface for this preset. The isolated preset may also be mounted without that
// host row, so the nested `wsl-native-policy` config remains the documented
// fallback. `WslNativePolicy` reads this helper on every `resolve()` call, which
// means a service that becomes available (or is replaced) after activation is
// never silently ignored.

import {
  DEFAULT_MODE,
  SANDBOX_MODES,
  WritableRootError,
  translateWritableRoots,
} from './wsl-native-roots.js'

/**
 * Resolve one effective policy configuration.
 * @param options - current settings service, nested fallbacks, and distro.
 * @param options.service - the live `wslPolicySettings` service, when present.
 * @param options.fallbackDefaultMode - nested `wsl-native-policy.defaultMode`.
 * @param options.fallbackRoots - nested `wsl-native-policy.windowsWritableRoots`.
 * @param options.distro - selected distro for grant translation.
 * @returns the effective mode, normalized roots, and which source supplied them.
 * @throws {WritableRootError} for an invalid mode or grant list.
 */
export function effectivePolicySettings({ service, fallbackDefaultMode, fallbackRoots, distro } = {}) {
  const defaultMode = service?.defaultMode ?? fallbackDefaultMode ?? DEFAULT_MODE
  if (!SANDBOX_MODES.includes(defaultMode)) {
    throw new WritableRootError(defaultMode, 'defaultMode must be one of ' + SANDBOX_MODES.join(', '))
  }
  const roots = service?.windowsWritableRoots ?? fallbackRoots ?? []
  const configuredRoots = translateWritableRoots(roots, {
    distro,
    subject: 'writable root entry',
  })
  return {
    defaultMode,
    configuredRoots,
    source: service === undefined || service === null ? 'nested-default' : 'wsl-policy-settings',
  }
}
