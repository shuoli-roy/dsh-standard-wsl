import { resolveWslConfig } from '../wsl-settings.js';
// The HOST policy supplies the session's explicit mode event and any host-level
// extra grants. The top-level `wsl-policy-settings` service supplies the
// supported user configuration (a profile patch cannot target this row's
// nested config). This service translates all of them into the WSL execution
// world and owns the preset default mode plus its configured writable roots.
import { harnessPackage } from './wsl-native-harness.js';
import { resolveWslPolicy } from './wsl-native-roots.js';
import { effectivePolicySettings } from './wsl-native-policy-settings.js';

const { Service } = await harnessPackage('@deepseek-ai/cordis');
const { default: z } = await harnessPackage('@deepseek-ai/schemastery');

export class WslNativePolicy extends Service {
  static inject = ['wslHostSubprocess'];
  static Config = z.object({
    distro: z.string().required(false),
    defaultWorkdir: z.string().required(false),
    // Preset deployment default. An explicit session permission
    // (`sandbox/mode` event) always outranks it and is never overwritten here.
    defaultMode: z.union(['workspace-write', 'read-only', 'danger-full-access']).default('workspace-write'),
    // Narrow grants for `workspace-write`; each entry may be a Linux path or a
    // Windows path (drive or this distro's UNC spelling). Physical validation
    // happens inside the distro, immediately before a write or confinement.
    windowsWritableRoots: z.array(z.string()).default([]),
  });
  constructor(ctx, config) {
    super(ctx, 'sandboxPolicy');
    this.config = resolveWslConfig(config);
    this.host = ctx.wslHostSubprocess.policy;
    this.ownerContext = ctx;
    // Execution-token modes registered through THIS wrapper. The host policy is
    // still told about them (delegation below), but keeping the mode here lets
    // resolve() honor an inherited escalation even when the host deployment
    // default happens to equal the escalated mode.
    this.executionModes = new Map();
    // Fail at activation for a malformed nested fallback. The live
    // `wsl-policy-settings` service is read lazily by every resolve() so a
    // service that becomes available after this constructor is never ignored.
    this.readSettings();
  }
  readSettings() {
    return effectivePolicySettings({
      service: this.ownerContext.get?.('wslPolicySettings'),
      fallbackDefaultMode: this.config.defaultMode,
      fallbackRoots: this.config.windowsWritableRoots,
      distro: this.config.distro,
    });
  }
  get defaultMode() { return this.readSettings().defaultMode; }
  get workspaceRoot() { return this.config.defaultWorkdir; }
  overrideOf(session) { return this.host.overrideOf(session); }
  /**
   * DSH 0.4.0 exposes transient execution-token escalations on the policy
   * service. Delegate to the HOST policy so an approved PTC/program escalation
   * is recorded against the same token the host resolves, and the WSL resolver
   * below translates the resulting mode into this execution world.
   */
  registerExecutionMode(token, mode) {
    if (typeof this.host.registerExecutionMode !== 'function') {
      throw new Error('wsl-native-policy: the host sandboxPolicy does not support registerExecutionMode')
    }
    const releaseHost = this.host.registerExecutionMode(token, mode)
    this.executionModes.set(token, mode)
    return () => {
      this.executionModes.delete(token)
      releaseHost()
    }
  }
  /**
   * DSH 0.4.0 lets a plugin grant one Session an additional writable root for
   * future operations. The host owns the per-Session registration store; the
   * WSL resolver merges the roots the host resolve() returns (translated into
   * the distro) so a grant made through either service is enforced here too.
   */
  registerWritableRoot(session, directory) {
    if (typeof this.host.registerWritableRoot !== 'function') {
      throw new Error('wsl-native-policy: the host sandboxPolicy does not support registerWritableRoot')
    }
    return this.host.registerWritableRoot(session, directory)
  }
  resolve(request = {}) {
    const settings = this.readSettings();
    const hostPolicy = this.host.resolve(request)
    // A mode inherited from an enclosing execution token (0.4.0 `parent`)
    // outranks the Session's explicit mode in the host policy. The WSL
    // resolver owns the preset default, so only carry a parent mode through
    // when one was actually registered; otherwise a host deployment default
    // (for example read-only) would replace the preset default
    // (workspace-write). A host-registered token this wrapper did not see is
    // detected by comparing the host's answer with and without `parent`.
    let inheritedMode
    if (request.mode === undefined && request.parent !== undefined) {
      inheritedMode = this.executionModes.get(request.parent)
      if (inheritedMode === undefined) {
        const withoutParent = this.host.resolve({ ...request, parent: undefined })
        if (hostPolicy.mode !== withoutParent.mode) inheritedMode = hostPolicy.mode
      }
    }
    const effectiveRequest = inheritedMode === undefined ? request : { ...request, mode: inheritedMode }
    return resolveWslPolicy(hostPolicy, effectiveRequest, {
      distro: this.config.distro,
      defaultWorkdir: this.config.defaultWorkdir,
      defaultMode: settings.defaultMode,
      configuredRoots: settings.configuredRoots,
    }, session => this.host.overrideOf(session));
  }
}
export default WslNativePolicy;
