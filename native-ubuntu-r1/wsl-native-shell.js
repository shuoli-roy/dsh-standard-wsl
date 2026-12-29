import { resolveWslConfig, effectiveCwd } from '../wsl-settings.js';
// Linux-native shell. Windows interop is a separate unconfined capability.
import { LocalBashExecutor, SandboxUnavailableError } from './wsl-native-harness.js';
import { toLinuxPath } from './wsl-native-path.js';
// The verifier and profile builder live in the sandbox module; the profile is
// built from the policy's workspace root plus every additional writable root.
import { bwrapProfileArgs, classifyDenial, classifyRunnerFailure, confinedArgv } from './wsl-native-sandbox.js';
import { ROOT_CHECK_SCRIPT } from './wsl-native-profile.js';

export class WslBashExecutor extends LocalBashExecutor {
  static inject = ['subprocess', 'sandboxPolicy'];
  constructor(ctx, config = {}) {
    // rc.3 LocalBashExecutor owns volatile budget/cwd handles; never replace them.
    super(ctx, config);
    this.nativeConfig = resolveWslConfig({ ...config, cwd: config.cwd?.get ? config.cwd.get() : config.cwd });
  }
  get distro() { return this.nativeConfig.distro; }
  get sandboxMode() { return this.ctx.sandboxPolicy.defaultMode; }
  resolve(request) {
    const resolved = super.resolve({ ...request, workdir: request.workdir ?? this.nativeConfig.cwd });
    const policy = resolved.sandboxPolicy ?? this.ctx.sandboxPolicy.resolve();
    if (!['read-only', 'workspace-write', 'danger-full-access'].includes(policy.mode)) throw new SandboxUnavailableError('read-only', 'Unknown WSL sandbox mode');
    return { ...resolved, workdir: toLinuxPath(resolved.workdir, this.distro), sandboxPolicy: {
      ...policy, workspaceRoot: toLinuxPath(policy.workspaceRoot, this.distro)
    } };
  }
  /**
   * Validate and canonicalize additional writable roots in the distro BEFORE
   * bwrap binds them. The checks run every call: a symlink alias, a missing or
   * non-directory path, a protected root, or a read-only mount fails closed
   * with a precise message instead of a generic mount failure. The returned
   * policy carries the physical Linux roots, so the bind, the verifier and the
   * filesystem fence all agree on the same directories.
   */
  async canonicalPolicy(policy, signal) {
    const extras = policy?.additionalWritableRoots ?? [];
    // The workspace itself is validated even with no extra grants: a symlinked
    // workspace must not resolve to /etc, /usr, /var/lib or another system root.
    if (policy?.mode !== 'workspace-write') return policy;
    const request = JSON.stringify({ workspaceRoot: policy.workspaceRoot, additionalWritableRoots: extras });
    const timeout = AbortSignal.timeout(20000);
    const handle = this.ctx.subprocess.spawn({
      argv: ['/usr/bin/python3', '-I', '-B', '-c', ROOT_CHECK_SCRIPT, request],
      cwd: '/', stdio: { stdin: 'ignore', stdout: { maxBytes: 65536 }, stderr: { maxBytes: 65536 } },
      graceMs: 3000, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, env: {},
    });
    const result = await handle.done;
    const stdout = handle.collected.stdout.readFrom(0);
    const stderr = handle.collected.stderr.readFrom(0);
    if (result.exitCode !== 0 || stdout.lossy) {
      throw new SandboxUnavailableError(policy.mode, 'WSL additional writable root preflight failed: ' +
        (stderr.text || stdout.text || 'no diagnostic'));
    }
    let data;
    try { data = JSON.parse(stdout.text.trim()); }
    catch { throw new SandboxUnavailableError(policy.mode, 'WSL additional writable root preflight returned invalid JSON'); }
    if (data?.ok !== true) {
      throw new SandboxUnavailableError(policy.mode, 'WSL additional writable root rejected: ' + String(data?.error ?? 'unknown error'));
    }
    return { ...policy, workspaceRoot: data.workspaceRoot, additionalWritableRoots: data.additionalWritableRoots };
  }
  async probeEnforceable(signal, policy, root) {
    const timeout = AbortSignal.timeout(20000);
    const handle = this.ctx.subprocess.spawn({ argv: confinedArgv(policy, root, ['/bin/true']),
      cwd: '/', stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
      graceMs: 3000, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, env: {} });
    const result = await handle.done;
    if (result.exitCode !== 0) throw new SandboxUnavailableError(policy.mode, 'WSL bubblewrap namespace/mount probe failed: ' + handle.collected.stderr.readFrom(0).text);
  }
  async assertEnforceable(signal, policy = { mode: 'read-only' }, root = '/') {
    const effective = await this.canonicalPolicy(policy, signal);
    await this.probeEnforceable(signal, effective, effective.mode === 'workspace-write' ? effective.workspaceRoot : root);
  }
  async execute(spec) {
    // Validate grants before any process is spawned, then run the command under
    // exactly the canonical policy that passed validation.
    const policy = await this.canonicalPolicy(spec.sandboxPolicy, spec.signal);
    const mode = policy?.mode;
    if (!['read-only', 'workspace-write', 'danger-full-access'].includes(mode)) throw new SandboxUnavailableError('read-only', 'Missing or invalid WSL per-call sandbox policy');
    const proc = await this.executeArgv({ ...spec, sandboxPolicy: policy }, async signal => {
      const bash = ['/bin/bash', '--noprofile', '--norc', '-c', spec.command];
      if (mode === 'danger-full-access') return bash;
      const root = policy.workspaceRoot;
      await this.probeEnforceable(signal, policy, root);
      return confinedArgv(policy, root, bash);
    }, process => { process.sandbox = { mode, denied: false, ...(mode === 'danger-full-access' ? {} : { enforcement: 'full' }) }; });
    const result = proc.result;
    proc.result = async () => ({ ...await result(), sandbox: proc.sandbox ?? { mode, denied: false } });
    return proc;
  }
  onProcessDone(proc, stderr, providerFailed) {
    if (!proc.sandbox || proc.sandbox.mode === 'danger-full-access') return;
    proc.sandbox = { ...proc.sandbox,
      denied: !providerFailed && classifyDenial(proc.exitCode, stderr),
      ...(providerFailed || classifyRunnerFailure(proc.exitCode, stderr) !== undefined ? { runnerFailed: true } : {}) };
  }
}
export default WslBashExecutor;
