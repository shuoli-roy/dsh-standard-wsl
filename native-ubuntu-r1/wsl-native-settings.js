// Top-level policy settings service for the WSL preset.
//
// The preset's `wsl-native-policy` row lives INSIDE the `@deepseek-ai/dsh-agent-preset`
// declaration, so a profile `cordis.patch.yml` cannot target it by row id
// (the loader reports `entry "wsl-native-policy" not found`). This host-level
// service is the supported configuration surface: a profile can override the
// top-level row `wsl-policy-settings` by id, and the isolated preset policy
// reads the resulting values through Context lookup.
//
// The class deliberately does no WSL discovery or filesystem I/O; it only
// carries validated configuration. Launch-environment fallbacks are provided
// for automated or per-machine setups:
//   DSH_WSL_DEFAULT_MODE       workspace-write | read-only | danger-full-access
//   DSH_WSL_WRITABLE_ROOTS     JSON array, or ';'-separated absolute paths
// Environment values are used only when the row config leaves the field unset.

import { harnessPackage } from './wsl-native-harness.js';

const { Service } = await harnessPackage('@deepseek-ai/cordis');
const { default: z } = await harnessPackage('@deepseek-ai/schemastery');

/** Parse the environment fallback for writable roots. */
function rootsFromEnvironment(value) {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  const text = value.trim();
  if (text.startsWith('[')) {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed) || parsed.some(entry => typeof entry !== 'string')) {
      throw new Error('DSH_WSL_WRITABLE_ROOTS must be a JSON string array');
    }
    return parsed;
  }
  return text.split(';').map(entry => entry.trim()).filter(entry => entry.length > 0);
}

/** Parse the environment fallback for the default mode. */
function modeFromEnvironment(value) {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

export class WslPolicySettings extends Service {
  static Config = z.object({
    // Undefined means "leave the preset default in force".
    defaultMode: z.string().required(false),
    // Undefined means "no additional roots configured".
    windowsWritableRoots: z.array(z.string()).required(false),
  });

  constructor(ctx, config = {}) {
    super(ctx, 'wslPolicySettings');
    const environmentRoots = rootsFromEnvironment(process.env.DSH_WSL_WRITABLE_ROOTS);
    const environmentMode = modeFromEnvironment(process.env.DSH_WSL_DEFAULT_MODE);
    this.defaultMode = config.defaultMode ?? environmentMode;
    this.windowsWritableRoots = config.windowsWritableRoots ?? environmentRoots;
  }
}

export default WslPolicySettings;
