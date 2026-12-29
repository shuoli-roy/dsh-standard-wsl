// NOT MOUNTED — kept for reference only. Do not add this as a loader row without
// also preserving the terminal package's CLIENT half.
//
// This subclass routes `standard-wsl` GUI terminals to the preset's Linux PTY and
// was verified working. But it was mounted by disabling the stock row
//   - id: terminal-controller      (@deepseek-ai/dsh-api-terminal-controller)
// and replacing it with this local file. That also removed the package's
// CLIENT half (lib/client.js), which is the only provider of the client service
// `webTerminals` that @deepseek-ai/dsh-client-ui-sidebar-terminal waits for.
// Result: `web boot: ... pending (waiting for service: webTerminals)` and the
// application refused to start.
//
// Consequence: with the stock row restored, GUI terminals for standard-wsl use
// the host (Windows) backend again — the same behaviour this preset had before
// the Native upgrade. Model-facing bash / files / search / runtime are unaffected.
//
// Any future attempt MUST keep a provider for `webTerminals` (i.e. keep the
// package's client half in the loader/client graph) while overriding only the
// host-side execution routing.
//
// The subclass itself is a pinned implementation seam, not a public API.
import { readFile } from 'node:fs/promises'
import { harnessPackage, harnessPackageUrl } from './wsl-native-harness.js'
import { toLinuxPath } from './wsl-native-path.js'

const PACKAGE = '@deepseek-ai/dsh-api-terminal-controller'
const VERSION = '0.2.0-rc.2'
const namespace = await harnessPackage(PACKAGE)
const resolvedUrl = await harnessPackageUrl(PACKAGE)
if (!resolvedUrl) throw new Error('WSL terminal controller: package resolution URL unavailable')
const entryUrl = new URL(resolvedUrl)
if (entryUrl.protocol !== 'file:' || !entryUrl.pathname.endsWith('/@deepseek-ai/dsh-api-terminal-controller/lib/index.js')) {
  throw new Error('WSL terminal controller: installed package entry pathname drift')
}
const metadata = JSON.parse(await readFile(new URL('../package.json', entryUrl), 'utf8'))
if (metadata.name !== PACKAGE || metadata.version !== VERSION) {
  throw new Error(`WSL terminal controller requires ${PACKAGE}@${VERSION}; found ${metadata.name}@${metadata.version}`)
}
const { TerminalController } = namespace
const methods = { execution: 1, environment: 2, shells: 2, create: 3, spawn: 4, list: 1, owner: 1,
  retain: 3, follow: 4, write: 4, resize: 5, rename: 3, close: 2 }
if (typeof TerminalController !== 'function' || !TerminalController.Config ||
    !Array.isArray(TerminalController.inject) ||
    !['subprocess', 'sandboxPolicy', 'typert'].every(key => TerminalController.inject.includes(key)) ||
    Object.entries(methods).some(([name, arity]) => typeof TerminalController.prototype[name] !== 'function' || TerminalController.prototype[name].length !== arity)) {
  throw new Error('WSL terminal controller: installed implementation contract drift (class, Config, inject or method shape)')
}
const PRESET = 'standard-wsl'
const REVISION = 'native-r4'
const DEFAULT_CWD = process.env.DSH_WSL_WORKDIR // Unmounted historical adapter; no machine-specific fallback.
const isBash = path => path === '/bin/bash' || path === '/usr/bin/bash'

export class WslTerminalController extends TerminalController {
  // Inherit the ENTIRE stock Config and all remote metadata; no partial schema.
  static inject = [...TerminalController.inject, 'agentPresets']
  nativePending = new WeakSet()

  constructor(ctx, config) {
    super(ctx, config)
    if (!(this.owners instanceof Map) || !this.lifetime?.signal || this.config !== config) {
      throw new Error('WSL terminal controller: installed instance contract drift')
    }
    const presets = ctx.get('agentPresets')
    if (typeof presets?.composedPreset !== 'function' || typeof presets?.serviceFor !== 'function') {
      throw new Error('WSL terminal controller requires the agentPresets composition service')
    }
  }

  isWsl(agent) {
    const composed = this.ctx.get('agentPresets').composedPreset(agent.ctx)
    this.lastComposedPreset = composed
    this.lastComparedPreset = PRESET
    return composed === PRESET
  }

  /** Revision marker: lets a live check prove which module revision is bound. */
  get revision() { return REVISION }

  execution(agent) {
    if (!this.isWsl(agent)) return super.execution(agent)
    const subprocess = this.ctx.get('agentPresets').serviceFor(agent, 'subprocess')
    if (!subprocess || typeof subprocess.resolveExecutable !== 'function' || typeof subprocess.spawnTerminal !== 'function') {
      throw new Error('WSL Native terminal unavailable: preset standard-wsl has no native preset subprocess provider; refusing Windows fallback')
    }
    // Preserve the actual policy object. GUI terminals are USER-operated and
    // intentionally unsandboxed in stock create/spawn; policy is only cwd data.
    const sandboxPolicy = agent.ctx.get('sandboxPolicy') ?? this.ctx.get('sandboxPolicy')
    if (!sandboxPolicy) throw new Error('WSL Native terminal requires the actual sandboxPolicy provider')
    return { subprocess, sandboxPolicy }
  }

  environment(agent, signal) {
    if (!this.isWsl(agent)) return super.environment(agent, signal)
    const environment = super.environment(agent, signal)
    return { ...environment, cwd: toLinuxPath(agent.session.header.cwd ?? DEFAULT_CWD) }
  }

  async shells(agent, signal) {
    if (!this.isWsl(agent)) return super.shells(agent, signal)
    signal.throwIfAborted()
    const { subprocess } = this.execution(agent)
    const path = await subprocess.resolveExecutable('/bin/bash', undefined, signal)
    if (!isBash(path)) throw new Error(`WSL Native terminal resolved a noncanonical bash executable: ${path}`)
    return [{ path, name: 'bash', args: ['--noprofile', '--norc', '-i'] }]
  }

  async create(agent, request, signal) {
    if (!this.isWsl(agent)) return super.create(agent, request, signal)
    signal.throwIfAborted()
    // Validate before inherited idempotence: an old Windows choice must NEVER
    // return an existing terminal, even if its identity matches the request.
    if (request.shellPath !== undefined && !isBash(request.shellPath)) {
      throw new Error(`WSL Native terminal rejects stale/noncanonical shell selection: ${request.shellPath}; refresh shell selection and choose bash`)
    }
    this.execution(agent) // Fail closed even when stock create would reuse an id.
    this.requireNativeRecords(agent)
    const [profile] = await this.shells(agent, signal)
    // Recheck after async discovery: a pre-upgrade Windows allocation could
    // have committed while executable resolution was in flight.
    this.requireNativeRecords(agent)
    // Always supply canonical discovered path, bypassing stock config.shell for
    // this preset only. Stock spawn re-verifies via our shells override.
    // Pass the EXACT Agent: its identity, effects and ownership remain intact.
    const result = super.create(agent, { ...request, shellPath: profile.path }, signal)
    const pending = this.owners.get(agent.id)?.pending.get(request.id)
    if (pending) this.nativePending.add(pending)
    return result
  }

  requireNativeRecords(agent) {
    const owner = this.owners.get(agent.id)
    if (owner && (!(owner.terminals instanceof Map) || !(owner.allocations instanceof Map) || !(owner.pending instanceof Map))) {
      throw new Error('WSL terminal controller: installed owner record contract drift')
    }
    const stale = super.list(agent.id).filter(info => !isBash(info.shell?.path))
    if (stale.length) {
      const details = stale.map(info => `${info.id} (${info.state}, ${info.shell?.path ?? 'unknown shell'})`).join('; ')
      throw new Error(`WSL Native activation blocked by retained non-Linux terminals: ${details}. No processes were killed. Save work and explicitly close these terminals, then create a NEW terminal identity.`)
    }
    const unknownPending = [...(owner?.pending ?? [])].filter(([, promise]) => !this.nativePending.has(promise)).map(([id]) => id)
    if (unknownPending.length) {
      throw new Error(`WSL Native activation blocked by pre-existing terminal allocations: ${unknownPending.join(', ')}. No processes were killed. Wait for allocation to settle, then explicitly close any Windows terminals and use a NEW identity.`)
    }
  }
}
export default WslTerminalController
