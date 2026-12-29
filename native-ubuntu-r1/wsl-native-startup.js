import { resolveWslConfig, effectiveCwd } from '../wsl-settings.js';
// Standing-revision registrations follow composition scope, not Agent lifetime.
// No Agent scans, rebinds, header rewrites, or registrations on agent.ctx.
import { harnessPackage } from './wsl-native-harness.js';
import { renderPathCommand, toLinuxPath, translatePathPair } from './wsl-native-path.js';
import { SANDBOX_CAPABILITY_SECTION, activeConfinement } from './wsl-native-boundary-text.js';
import { OFFICE_PROBE, formatDoctorText, parseDoctorFlags, summarizeDoctor } from './wsl-native-doctor.js';
import { renderReportText } from './wsl-native-report-text.js';
import { WRITE_PROBE_PREFIX, summarizeWriteProbe } from './wsl-native-doctor.js';
const { default: z } = await harnessPackage('@deepseek-ai/schemastery');
const { scopeOf, scopeChainOf } = await harnessPackage('@deepseek-ai/dsh-scope');
export const name = 'wsl-native-startup';
export const inject = ['subprocess', 'shell', 'fs', 'commands', 'systemPrompt', 'agents', 'sandboxPolicy'];
export const Config = z.object({
  distro: z.string().required(false),
  defaultWorkdir: z.string().required(false),
});
const CONTEXT = 'wsl-native-environment';
export function apply(ctx, config) {
  config = resolveWslConfig(config);
  const generation = scopeOf(ctx);
  if (!generation) throw new Error('Native startup must mount inside a preset revision scope');
  const provider = ctx.subprocess;
  if (typeof provider.environmentReport !== 'function') throw new Error('Native startup requires this revision\'s Linux subprocess');
  const shell = ctx.shell;
  const reports = new WeakMap();
  const agentsByScope = new WeakMap();
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort(new Error('Native startup revision disposed')), 'wsl-native-startup.lifetime');
  const matches = agent => !lifetime.signal.aborted && agent?.ctx &&
    ctx.agents.get(agent.id) === agent && scopeChainOf(scopeOf(agent.ctx)).includes(generation);
  function stateFor(agent) {
    const key = scopeOf(agent.ctx);
    if (!key) throw new Error('Native startup Agent has no scope');
    agentsByScope.set(key, agent);
    let state = reports.get(key);
    if (!state) { state = { report: undefined, pending: undefined, initialized: false, shown: false, automatic: false, notification: undefined }; reports.set(key, state); }
    return state;
  }
  function wait(promise, signal) {
    if (!signal) return promise;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason ?? new Error('Native startup wait cancelled'));
      signal.addEventListener('abort', abort, { once: true });
      promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }
  function reportReady(report) {
    return report.checks.every(item => item.ok || item.informational ||
      (item.section === 'Workspace' && item.label === 'ext4 native workspace' && report.warning));
  }
  /**
   * Build the startup report for one Agent.
   *
   * The Linux report is a fact from the distro. This function adds the facts
   * only the host side knows: the resolved file policy (including extra
   * writable roots and whether danger-full-access was explicitly chosen), the
   * model-visible path mapping, and the two distinct terminal worlds. A policy
   * resolution error is reported as a failed check, never silently replaced by
   * a wider mode.
   */
  async function checkedReport(agent, cwd, initialize, signal) {
    const report = await provider.environmentReport(cwd, initialize, signal);
    const session = agent.session;
    const hostCwd = effectiveCwd(ctx, session, config.defaultWorkdir);
    const check = (section, label, detail, ok = true, informational = false) => {
      report.checks.push({ section, label, ok: Boolean(ok), detail: String(detail), ...(informational ? { informational: true } : {}) });
    };
    const capability = report.checks.find(item => item.section === SANDBOX_CAPABILITY_SECTION);
    if (!capability) throw new Error('Native environment report has no Sandbox capability check');
    try {
      await shell.assertEnforceable(signal, { mode: 'read-only' }, '/');
      capability.ok = true;
      capability.detail = 'bubblewrap available; read-only namespace/mount probe passed (capability only, not active confinement)';
    } catch (error) {
      signal.throwIfAborted();
      capability.ok = false;
      capability.detail = String(error.message ?? error);
    }
    // Path canonicalization: the model-facing directory is the Linux spelling.
    // The host header keeps its original spelling; it is shown for diagnosis
    // only and never presented as a Windows execution environment.
    check('Paths', 'model working directory', hostCwd !== cwd ? `${cwd} (host header: ${hostCwd})` : cwd);
    let policy;
    try {
      policy = ctx.sandboxPolicy.resolve({ session });
      check('Policy', 'resolution', 'host policy translated into the WSL execution world');
    } catch (error) {
      check('Policy', 'resolution', String(error.message ?? error), false);
    }
    if (policy === undefined) {
      policy = { mode: 'workspace-write', workspaceRoot: cwd, additionalWritableRoots: [] };
    }
    const danger = policy.mode === 'danger-full-access';
    if (danger) {
      report.policyWarning = 'Session file policy is danger-full-access because this session explicitly selected it. ' +
        'The preset default is workspace-write; no Linux file confinement is active for this session.';
    }
    check('Policy', 'file policy',
      policy.mode + (danger ? ' (explicit session choice; preset default is workspace-write)' : ''),
      !danger, danger);
    check('Policy', 'workspace root (Linux)', policy.workspaceRoot);
    const confinement = activeConfinement(policy);
    check('Confinement', 'active confinement', confinement.detail, true);
    const extras = policy.additionalWritableRoots ?? [];
    check('Grants', 'additional writable roots', extras.length ? extras.join(', ') : 'none');
    if (extras.length > 0) {
      try {
        await shell.assertEnforceable(signal, {
          mode: 'workspace-write',
          workspaceRoot: cwd,
          additionalWritableRoots: extras,
        }, cwd);
        check('Grants', 'writable-root binds', 'effective mounts verified: ' + extras.join(', '));
      } catch (error) {
        signal.throwIfAborted();
        check('Grants', 'writable-root binds', String(error.message ?? error), false);
      }
    }
    check('Terminals', 'model bash/files/search', 'Linux-native under bubblewrap');
    check('Terminals', 'GUI manual terminal', 'stock Windows backend (unchanged)');
    report.ready = reportReady(report);
    report.text = renderReportText(report);
    return report;
  }
  /**
   * Read-only Office-module probe with the configured native Python.
   * The probe imports modules and may take a moment; it never installs or
   * downloads anything.
   */
  async function officeCheck(signal) {
    if (typeof config.python !== 'string' || config.python.length === 0) {
      return { ok: false, missing: [], detail: 'configured native Python path is unavailable' }
    }
    const timeout = AbortSignal.timeout(20000);
    try {
      const handle = provider.spawn({
        argv: [config.python, '-I', '-B', '-c', OFFICE_PROBE],
        cwd: '/',
        stdio: { stdin: 'ignore', stdout: { maxBytes: 65536 }, stderr: { maxBytes: 65536 } },
        graceMs: 3000,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        env: {},
      });
      const result = await handle.done;
      const stdout = handle.collected.stdout.readFrom(0);
      const stderr = handle.collected.stderr.readFrom(0);
      if (result.exitCode !== 0) {
        return { ok: false, missing: [], detail: 'Python probe failed: ' + (stderr.text || stdout.text).slice(0, 300) };
      }
      const data = JSON.parse(stdout.text.trim());
      const missing = Array.isArray(data.missing) ? data.missing : [];
      return {
        ok: data.ok === true,
        missing,
        ...(typeof data.python === 'string' ? { python: data.python } : {}),
        detail: data.ok === true ? 'all required Office packages import' : 'missing: ' + missing.join(', '),
      };
    } catch (error) {
      return { ok: false, missing: [], detail: String(error && error.message ? error.message : error) };
    }
  }
  function pathMapping(hostPath) {
    try {
      const pair = translatePathPair(hostPath, config.distro);
      return { ok: true, linux: pair.linux, windows: pair.windows,
        detail: pair.linux + ' <-> ' + pair.windows };
    } catch (error) {
      return { ok: false, detail: String(error && error.message ? error.message : error) };
    }
  }
  function shellQuote(value) {
    return "'" + String(value).replaceAll("'", "'\\''") + "'";
  }
  /**
   * Opt-in disposable write probe. It exercises the SAME services the tools use
   * (`ctx.fs` and `ctx.shell`) under a workspace-write policy, including one
   * configured additional root, then removes its files. `danger-full-access`
   * or `read-only` returns a skip (there is no fence to exercise).
   */
  async function writeProbe(agent, signal, policy) {
    if (policy?.mode !== 'workspace-write') {
      return {
        ok: false,
        skipped: true,
        checks: [{ name: 'mode', ok: false, detail: 'write probe requires workspace-write; current mode is ' + String(policy?.mode) }],
      }
    }
    const fsService = ctx.fs;
    const workspace = policy.workspaceRoot;
    const extra = (policy.additionalWritableRoots ?? [])[0];
    const token = WRITE_PROBE_PREFIX + process.pid + '-' + Date.now().toString(36);
    const checks = [];
    const created = [];
    const record = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail: String(detail) });
    const forget = target => {
      const index = created.indexOf(target);
      if (index >= 0) created.splice(index, 1);
    };
    const resolve = pathValue => fsService.resolve(pathValue, { cwd: workspace, signal });
    const write = async (pathValue, content) => {
      const target = await resolve(pathValue);
      await fsService.writeText(target, content, undefined, signal, policy);
      created.push(target);
      return target;
    };
    const version = async target => {
      const info = await fsService.stat(target, signal);
      if (info === undefined) throw new Error('probe target disappeared');
      return { version: info.version };
    };
    const remove = async target => {
      try {
        const before = await fsService.stat(target, signal);
        if (before === undefined) return { ok: true, detail: 'already absent' };
        await fsService.deleteFile(target, undefined, signal, policy);
        const after = await fsService.stat(target, signal);
        return after === undefined
          ? { ok: true, detail: 'removed' }
          : { ok: false, detail: 'still present after delete' };
      } catch (error) {
        return { ok: false, detail: String(error && error.message ? error.message : error) };
      }
    };
    try {
      // 1. fs workspace write/read.
      const wsTarget = await write(workspace + '/' + token + '-ws.txt', 'workspace\n');
      record('fs workspace write', await fsService.readText(wsTarget, signal) === 'workspace\n', 'write + read');
      // 2. apply_patch update / move / delete in the workspace.
      const patchTarget = await write(workspace + '/' + token + '-patch.txt', 'alpha\nbeta\n');
      await fsService.patchText(patchTarget, [{ lineNumber: 1, oldLines: ['beta'], newLines: ['BETA'] }],
        await version(patchTarget), signal, policy);
      record('fs workspace apply_patch update', await fsService.readText(patchTarget, signal) === 'alpha\nBETA\n', 'hunk applied');
      const movedTarget = await resolve(workspace + '/' + token + '-moved.txt');
      await fsService.moveFile(patchTarget, movedTarget, {}, signal, policy);
      forget(patchTarget);
      created.push(movedTarget);
      record('fs workspace apply_patch move', await fsService.readText(movedTarget, signal) === 'alpha\nBETA\n', 'moved');
      await fsService.deleteFile(movedTarget, await version(movedTarget), signal, policy);
      forget(movedTarget);
      record('fs workspace apply_patch delete', await fsService.stat(movedTarget, signal) === undefined, 'deleted');

      // 3. shell workspace write under the same policy.
      const shellTarget = await resolve(workspace + '/' + token + '-shell.txt');
      created.push(shellTarget);
      const shellExecution = await shell.execute(shell.resolve({
        command: "printf 'shell-workspace\\n' > " + shellQuote(workspace + '/' + token + '-shell.txt'),
        workdir: workspace, signal, sandboxPolicy: policy,
      }));
      const shellResult = await shellExecution.result();
      record('shell workspace write', shellResult.exitCode === 0 &&
        await fsService.readText(shellTarget, signal) === 'shell-workspace\n', 'exit ' + String(shellResult.exitCode));

      // 4. one configured additional root: fs write/read, patch/move/delete, shell write.
      if (extra !== undefined) {
        const extraTarget = await write(extra + '/' + token + '-extra.txt', 'extra\n');
        record('fs additional-root write', await fsService.readText(extraTarget, signal) === 'extra\n', extra);
        await fsService.patchText(extraTarget, [{ lineNumber: 1, oldLines: ['extra'], newLines: ['EXTRA'] }],
          await version(extraTarget), signal, policy);
        record('fs additional-root apply_patch update', await fsService.readText(extraTarget, signal) === 'EXTRA\n', 'hunk applied');
        const extraMoved = await resolve(extra + '/' + token + '-extra-moved.txt');
        await fsService.moveFile(extraTarget, extraMoved, {}, signal, policy);
        forget(extraTarget);
        created.push(extraMoved);
        record('fs additional-root apply_patch move', await fsService.readText(extraMoved, signal) === 'EXTRA\n', 'moved');
        await fsService.deleteFile(extraMoved, await version(extraMoved), signal, policy);
        forget(extraMoved);
        record('fs additional-root apply_patch delete', await fsService.stat(extraMoved, signal) === undefined, 'deleted');
        const extraShellTarget = await resolve(extra + '/' + token + '-shell-extra.txt');
        created.push(extraShellTarget);
        const extraShell = await shell.execute(shell.resolve({
          command: "printf 'shell-extra\\n' > " + shellQuote(extra + '/' + token + '-shell-extra.txt'),
          workdir: extra, signal, sandboxPolicy: policy,
        }));
        const extraShellResult = await extraShell.result();
        record('shell additional-root write', extraShellResult.exitCode === 0 &&
          await fsService.readText(extraShellTarget, signal) === 'shell-extra\n',
          'exit ' + String(extraShellResult.exitCode));
      } else {
        checks.push({ name: 'additional root', ok: false, skipped: true,
          detail: 'no additional writable root configured; grant one to probe it' });
      }

      // 5. Unconfigured /mnt/c write must be refused by both services.
      const deniedShellTarget = await resolve('/mnt/c/' + token + '-shell-denied.txt');
      created.push(deniedShellTarget);
      const deniedShell = await shell.execute(shell.resolve({
        command: "printf denied > " + shellQuote('/mnt/c/' + token + '-shell-denied.txt'),
        workdir: workspace, signal, sandboxPolicy: policy,
      }));
      const deniedShellResult = await deniedShell.result();
      record('shell unconfigured /mnt/c denied', deniedShellResult.exitCode !== 0,
        'exit ' + String(deniedShellResult.exitCode));
      let deniedFs = false;
      const deniedTarget = await resolve('/mnt/c/' + token + '-fs-denied.txt');
      created.push(deniedTarget);
      try {
        await fsService.writeText(deniedTarget, 'denied\n', undefined, signal, policy);
      } catch (error) {
        deniedFs = error?.code === 'FS_SANDBOX_DENIED' || /denied|workspace-write/i.test(String(error?.message ?? error));
      }
      record('fs unconfigured /mnt/c denied', deniedFs, 'write refused before mutation');
    } catch (error) {
      record('write probe', false, String(error && error.message ? error.message : error));
    } finally {
      const cleanupFailures = [];
      for (const target of created.reverse()) {
        const result = await remove(target);
        if (!result.ok) cleanupFailures.push(result.detail);
      }
      if (cleanupFailures.length === 0) record('cleanup', true, 'temporary files removed');
      else record('cleanup', false, 'cleanup FAILED: ' + cleanupFailures.join('; '));
    }
    return summarizeWriteProbe(checks, extra !== undefined);
  }

  /** One fresh, read-only doctor report that reuses the startup report logic. */
  async function doctorReport(agent, signal, probeRequested = false) {
    const hostCwd = effectiveCwd(ctx, agent.session, config.defaultWorkdir);
    const cwd = toLinuxPath(hostCwd, config.distro);
    const report = await checkedReport(agent, cwd, false, signal);
    let policy;
    try {
      policy = ctx.sandboxPolicy.resolve({ session: agent.session });
    } catch (error) {
      report.checks.push({ section: 'Policy', label: 'resolution', ok: false,
        detail: String(error && error.message ? error.message : error) });
    }
    const office = await officeCheck(signal);
    const mapping = pathMapping(hostCwd);
    report.checks.push({ section: 'Office', label: 'python packages', ok: office.ok, detail: office.detail });
    report.checks.push({ section: 'Paths', label: 'bidirectional mapping', ok: mapping.ok, detail: mapping.detail });
    const probe = probeRequested ? await writeProbe(agent, signal, policy) : undefined;
    report.ready = reportReady(report);
    report.text = renderReportText(report);
    return { report, policy, office, mapping, probe };
  }
  async function ensure(agent, signal, refresh = false) {
    if (!matches(agent)) return undefined;
    const state = stateFor(agent);
    if (state.report && !refresh) { signal?.throwIfAborted(); return state.report; }
    if (!state.pending) {
      // One shared operation per Agent/revision. A caller's cancellation controls
      // only its own wait, never future turns or another caller's initialization.
      const sharedSignal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(45000)]);
      const cwd = toLinuxPath(effectiveCwd(ctx, agent.session, config.defaultWorkdir), config.distro);
      state.pending = checkedReport(agent, cwd, !state.initialized, sharedSignal).then(report => {
        if (!matches(agent)) return undefined;
        state.report = report; state.initialized = true;
        return report;
      }).finally(() => { state.pending = undefined; });
    }
    return wait(state.pending, signal);
  }
  function render(state) {
    if (!state?.report) return 'WSL Native environment verification is pending; do not claim that it passed.';
    const report = state.report;
    return report.text + '\n' +
      'Execution boundary: this preset\'s bash, files, search, Python and Node run inside Linux. ' +
      'Sandbox capability and active confinement are separate: capability means bubblewrap can run; active confinement is the Session policy (none under danger-full-access). ' +
      'The GUI manual terminal is the stock Windows terminal and is unchanged; never describe GUI terminal output or processes as Linux. ' +
      'Model-visible paths use Linux spelling; a host session header may still record a Windows/UNC spelling, which is diagnosis only. ' +
      'Toolchain: no automatic sudo, package install, or runtime download; if a native tool is missing, report the diagnostic and its manual command instead of using a Windows tool. ' +
      (report.warning ? 'Tell the user this filesystem warning before project work. ' : '') +
      'Use /wsl-environment to inspect the startup report without a model request; /wsl-doctor adds Office and path-mapping checks, and /wsl-path converts path spellings.';
  }
  // Registered once on the standing generation. Visibility disappears on blank
  // recomposition away and appears on joining this exact generation, naturally.
  ctx.systemPrompt.context({ name: CONTEXT, order: 90, text: context => render(reports.get(context.scope)) });
  ctx.commands.register({
    name: 'wsl-environment', description: 'Show WSL Native runtime, workspace, policy, active confinement, sandbox capability, tools and Windows interop checks.',
    handler: async invocation => {
      if (!matches(invocation.agent)) return { kind: 'error', text: 'This Agent no longer uses this WSL Native revision.' };
      const state = stateFor(invocation.agent);
      const report = state.automatic && state.report ? state.report : await ensure(invocation.agent, invocation.signal, true);
      if (!report || !matches(invocation.agent)) return { kind: 'error', text: 'WSL Native composition changed during verification.' };
      return { kind: report.ready ? 'success' : 'error', text: report.text };
    },
  });
  function unquote(value) {
    const text = String(value ?? '').trim();
    if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) ||
        (text.startsWith("'") && text.endsWith("'")))) return text.slice(1, -1).trim();
    return text;
  }
  ctx.commands.register({
    name: 'wsl-path',
    description: 'Convert an absolute Linux path to its Windows/UNC spelling, or a Windows/UNC path to Linux.',
    input: { hint: '<linux-or-windows-path>' },
    handler: invocation => {
      if (!matches(invocation.agent)) return { kind: 'error', text: 'This Agent no longer uses this WSL Native revision.' };
      try {
        return { kind: 'success', text: renderPathCommand(unquote(invocation.rawInput), config.distro) };
      } catch (error) {
        return { kind: 'error', text: String(error && error.message ? error.message : error) };
      }
    },
  });
  ctx.commands.register({
    name: 'wsl-doctor',
    description: 'WSL environment doctor: read-only by default; --probe runs an explicit one-shot write probe and cleans up its temporary files. Use --json for machine output or --check to state read-only intent.',
    input: { hint: '[--json] [--check] [--probe]' },
    handler: async invocation => {
      if (!matches(invocation.agent)) return { kind: 'error', text: 'This Agent no longer uses this WSL Native revision.' };
      let flags;
      try {
        flags = parseDoctorFlags(invocation.rawInput);
      } catch (error) {
        return { kind: 'error', text: String(error && error.message ? error.message : error) };
      }
      try {
        const { report, policy, office, mapping, probe } = await doctorReport(
          invocation.agent, invocation.signal, flags.probe);
        const summary = summarizeDoctor(report, policy, {
          distro: config.distro, user: config.user, home: config.home, office, mapping, probe,
        });
        if (flags.json) return { kind: summary.ready ? 'success' : 'error', text: JSON.stringify(summary, null, 2) };
        return { kind: summary.ready ? 'success' : 'error',
          text: formatDoctorText(report, summary, { office, mapping, probe }) };
      } catch (error) {
        return { kind: 'error', text: String(error && error.message ? error.message : error) };
      }
    },
  });
  async function initializeAndShow(agent, signal) {
    const report = await ensure(agent, signal);
    if (!report || !matches(agent)) return;
    const state = stateFor(agent);
    if (state.shown) return;
    if (state.notification) return wait(state.notification, signal);
    state.notification = (async () => {
      if (!matches(agent)) return;
      state.automatic = true;
      try {
        // Diagnostic command lifecycle only: no user/message or turn. The stock
        // command API labels lifecycle source as user, even for this auto report.
        await ctx.commands.execute(agent, '/wsl-environment', [], signal ?? lifetime.signal);
        if (matches(agent)) state.shown = true;
      } finally { state.automatic = false; }
    })().finally(() => { state.notification = undefined; });
    return state.notification;
  }
  ctx.on('agent/created', async ({ agent, signal }) => { if (matches(agent)) await initializeAndShow(agent, signal); });
  // This event has no Agent carrier; admit globally, then address exactly the
  // named live Agent and verify its CURRENT generation ancestry before work.
  ctx.on('agent-preset/selected', sessionId => {
    const agent = ctx.agents.get(sessionId);
    if (!matches(agent)) return;
    stateFor(agent);
    initializeAndShow(agent).catch(error => ctx.logger.warn(error));
  }, { global: true });
  // AgentLoop assembles/project context BEFORE pre-step. Waiting here, rather
  // than only in pre-step, makes the first post-selection model context truthful.
  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const agent = agentsByScope.get(context.scope);
    if (agent && matches(agent)) await ensure(agent, context.signal);
    const result = await next();
    if (agent && matches(agent)) {
      return { ...result, contexts: result.contexts.map(item => item.name === CONTEXT ? { ...item, text: render(reports.get(context.scope)) } : item) };
    }
    if (agent && !matches(agent)) return { ...result, contexts: result.contexts.filter(item => item.name !== CONTEXT) };
    return result;
  });
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const report = await ensure(agent, signal);
    // A completed failed diagnostic is still model-visible truth. Preserve the
    // user's step so the model can explain it; native execution stays fail-closed.
    if (!report || !matches(agent)) return { kind: 'reject' };
    return next();
  });
}
