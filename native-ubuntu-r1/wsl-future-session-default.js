import { resolveWslConfig, hostWorkdir, workerArgv, SETTING_KEYS } from '../wsl-settings.js'
// Optional, not mounted by this bundle. Reviewed through rc.5 creation-only seam.
// Keep the stock session-controller row and its client half. Never patch a
// prototype, registry, Agent, header, workspace, existing worker, or old revision.
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { win32 as path } from 'node:path'
import { randomUUID } from 'node:crypto'
import os from 'node:os'

export const inject = ['sessionController', 'agentPresets', 'agents', 'wslHostSubprocess']
export const PRESET = 'standard-wsl'
const defaults = resolveWslConfig()
export const DEFAULT_LINUX_CWD = defaults.defaultWorkdir
export const DEFAULT_HOST_CWD = hostWorkdir(defaults)
export const WORKER_PATH = defaults.workerPath
export const GENERATION_MODULE = 'dsh-standard-wsl-roy/native/subprocess'
const GENERATION_URL = new URL('./wsl-native-subprocess.js', import.meta.url).href
const PACKAGE = '@deepseek-ai/dsh-api-session-controller'
// Stock controller versions this router has been reviewed against. The seam it
// patches is structural, not a public API: `create(request)` arity 1 delegating
// to `this.commands.create`, `inspect(sessionId, signal)` arity 2, and the raw
// controller owning the prototype `create` the wrapper replaces. 0.2.1-rc.2 was
// re-reviewed and still holds all three. rc.5 preserves them too (verified with
// its packed Cordis/Gateway invocation); an unreviewed version fails closed.
const REVIEWED_VERSIONS = ['0.2.0-rc.2', '0.2.1-rc.2', '0.2.1-rc.3', '0.2.1-rc.5']

/** Verify/create ONLY the fixed Linux default before any Host mkdir(). */
export async function initializeNativeDefault(host, signal, config = defaults) {
  if (typeof host?.spawn !== 'function') throw new Error('WSL session default: host transport unavailable')
  signal?.throwIfAborted()
  const timeout = AbortSignal.timeout(45000)
  const callSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  const request = { protocol: 1, operation: 'environment', defaultWorkdir: config.defaultWorkdir,
    cwd: config.defaultWorkdir, initialize: true, env: {} }
  const argv = workerArgv(config)
  const handle = host.spawn({ argv, cwd: process.cwd(), graceMs: 3000,
    stdio: { stdin: { data: JSON.stringify(request) + '\n' }, stdout: { maxBytes: 1048576 }, stderr: { maxBytes: 65536 } },
    signal: callSignal, env: { WSLENV: '' } })
  const result = await handle.done
  callSignal.throwIfAborted()
  const output = handle.collected.stdout?.readFrom(0)
  const errorOutput = handle.collected.stderr?.readFrom(0)
  if (!output || !errorOutput || output.lossy || errorOutput.lossy) {
    throw new Error('WSL session default: initializer output unavailable or lossy')
  }
  let reply
  try { reply = JSON.parse(output.text.trim()) }
  catch { throw new Error('WSL session default: invalid initializer JSON: ' + errorOutput.text.slice(0, 300)) }
  if (result.exitCode !== 0 || result.signal || reply.type !== 'environment' ||
      reply.report?.ready !== true || reply.report?.defaultWorkspace !== config.defaultWorkdir ||
      reply.report?.workspace !== config.defaultWorkdir || reply.report?.filesystem !== 'ext4') {
    throw new Error('WSL session default: native verification failed: ' + String(reply.error ?? reply.report?.text ?? result.exitCode))
  }
  return reply.report
}

/** Install only on an unwrapped raw controller; exported for offline tests. */
export function installFutureSessionDefault(raw, {
  Controller, ApiSessionNotFound, presets, generationModule = GENERATION_MODULE,
  defaultCwd = DEFAULT_HOST_CWD, initializeDefault, onRestoreConflict = () => {},
}) {
  if (typeof Controller !== 'function' || !(raw instanceof Controller) ||
      typeof ApiSessionNotFound !== 'function' ||
      typeof Controller.prototype.create !== 'function' || Controller.prototype.create.length !== 1 ||
      typeof Controller.prototype.inspect !== 'function' || Controller.prototype.inspect.length !== 2 ||
      raw.create !== Controller.prototype.create ||
      typeof raw.commands?.create !== 'function' ||
      typeof presets?.resolve !== 'function' || typeof presets?.compositionInventory !== 'function' ||
      typeof initializeDefault !== 'function') {
    throw new Error('WSL session default: pinned controller/registry contract drift')
  }
  if (!Object.isExtensible(raw) || Object.hasOwn(raw, 'create')) {
    throw new Error('WSL session default: controller already wrapped or not extensible')
  }
  const previous = Controller.prototype.create
  let installed = true
  async function create(request) {
    // The Gateway supplies its invocation-traced receiver. Do not bind this
    // function or the previous method to the installing plugin's Context.
    if (!installed || request.workspaceId !== undefined || request.cwd !== undefined) {
      return Reflect.apply(previous, this, [request])
    }
    const selected = await presets.resolve(request.agentPreset)
    if (selected.id !== PRESET) return Reflect.apply(previous, this, [request])
    // Create also means idempotent adoption. Preserve attached/cold identities,
    // including a previously defaulted Linux cwd, without starting any Agent.
    if (request.sessionId !== undefined) {
      try {
        const existing = await this.inspect(request.sessionId, this.ctx?.invocation?.signal)
        if (typeof existing?.meta?.cwd !== 'string') {
          throw new Error('WSL session default: existing session has no recorded cwd')
        }
        return Reflect.apply(previous, this, [{ ...request, cwd: existing.meta.cwd }])
      } catch (error) {
        if (!(error instanceof ApiSessionNotFound)) throw error
      }
    }
    if (selected.broken !== undefined) throw new Error('WSL session default: preset invalid: ' + selected.broken)
    // A router loaded before declaration replacement must not route the old
    // revision. Inspect only current registration metadata, not retained Agents.
    const inventory = await presets.compositionInventory()
    const definition = inventory.find(row => row.id === PRESET)
    if (!definition || definition.broken !== undefined) {
      throw new Error('WSL session default: current WSL composition unavailable')
    }
    const ready = definition.rows.some(row => (row.moduleName === generationModule || row.moduleName === GENERATION_URL) && row.enabled === true)
    if (!ready || !installed) return Reflect.apply(previous, this, [request])
    await initializeDefault(this.ctx?.invocation?.signal)
    if (!installed) throw new Error('WSL session default: router disposed during native initialization')
    // Supplying the resolved identity removes a selectedDefault race. UNC is
    // intentional: the stock controller first mkdir()s cwd on the Windows Host.
    return Reflect.apply(previous, this, [{ ...request, agentPreset: PRESET, cwd: defaultCwd }])
  }
  Object.defineProperty(raw, 'create', { value: create, writable: true, configurable: true, enumerable: false })
  return () => {
    if (!installed) return
    installed = false
    if (Object.getOwnPropertyDescriptor(raw, 'create')?.value !== create) {
      onRestoreConflict('WSL session default: create changed by another owner; not restoring over it')
      return
    }
    delete raw.create
  }
}

/** Read-only baseline of existing live identities and their retained provider. */
export function captureRetainedSessions(ctx, symbols) {
  const original = value => value?.[symbols.original] ?? value
  const baseline = ctx.agents.list().map(agent => {
    const provider = original(ctx.agentPresets.serviceFor(agent, 'subprocess'))
    return { agent, cwd: agent.session.header.cwd,
      preset: ctx.agentPresets.composedPreset(agent.ctx),
      provider, workerPath: provider?.config?.workerPath }
  })
  const capturedAt = new Date().toISOString()
  const identity = before => ({ sessionId: before.agent.id, cwd: before.cwd ?? null,
    preset: before.preset ?? null, workerPath: before.workerPath ?? null,
    providerClass: before.provider?.constructor?.name ?? null })
  function snapshot() {
    const observations = baseline.map(before => {
      if (ctx.agents.get(before.agent.id) !== before.agent) {
        return { sessionId: before.agent.id, status: 'no-longer-live', before: identity(before) }
      }
      const provider = original(ctx.agentPresets.serviceFor(before.agent, 'subprocess'))
      const after = { agent: before.agent, cwd: before.agent.session.header.cwd,
        preset: ctx.agentPresets.composedPreset(before.agent.ctx), provider, workerPath: provider?.config?.workerPath }
      const unchanged = after.cwd === before.cwd && after.preset === before.preset &&
        provider === before.provider && after.workerPath === before.workerPath
      return { sessionId: before.agent.id, status: unchanged ? 'unchanged' : 'changed',
        providerIdentityUnchanged: provider === before.provider, before: identity(before), after: identity(after) }
    })
    const surviving = observations.filter(item => item.status !== 'no-longer-live').length
    const failures = observations.filter(item => item.status === 'changed').map(item => item.sessionId)
    return { format: 'dsh-wsl-retained-session-audit-v1', capturedAt, checkedAt: new Date().toISOString(),
      counts: { captured: baseline.length, surviving, unchanged: surviving - failures.length },
      failures, observations }
  }
  function validateRetainedSessions() {
    const result = snapshot()
    if (result.failures.length) throw new Error('WSL activation changed retained session identities/providers: ' + result.failures.join(', '))
    return result.counts
  }
  validateRetainedSessions.snapshot = snapshot
  return validateRetainedSessions
}

// Machine-independent evidence root: the running host's DSH home, never a
// hardcoded user path (this package installs on any Windows account).
const DSH_HOME = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
  ? process.env.DSH_HOME
  : path.join(os.homedir(), '.dsh')
const BACKUP_ROOT = path.join(DSH_HOME, 'preset-backups')
/** Optional evidence only. Canonical containment, fresh wx files, no overwrites. */
export async function createEvidenceWriter(evidencePath, filesystem = { realpath, writeFile }) {
  if (evidencePath === undefined) return undefined
  const within = (root, value) => {
    const relative = path.relative(root, value)
    return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
  }
  if (typeof evidencePath !== 'string' || !path.isAbsolute(evidencePath) ||
      path.extname(evidencePath).toLowerCase() !== '.json' || !within(BACKUP_ROOT, path.resolve(evidencePath))) {
    throw new Error('WSL audit evidencePath must be an absolute .json path below preset-backups')
  }
  const canonicalRoot = await filesystem.realpath(BACKUP_ROOT)
  const canonicalDirectory = await filesystem.realpath(path.dirname(evidencePath))
  if (!within(canonicalRoot, canonicalDirectory)) {
    throw new Error('WSL audit evidence directory must be a real backup subdirectory, not an escaping link')
  }
  const prefix = path.basename(evidencePath, path.extname(evidencePath))
  if (!/^[a-zA-Z0-9_-]+$/.test(prefix)) throw new Error('WSL audit evidence filename must use letters, digits, dash or underscore')
  let writes = Promise.resolve()
  return function persistEvidence(snapshot, phase) {
    if (typeof phase !== 'string' || !/^[a-z0-9-]+$/.test(phase)) throw new Error('WSL audit evidence phase invalid')
    const destination = path.join(canonicalDirectory, `${prefix}-${phase}-${Date.now()}-${randomUUID()}.json`)
    const serialized = JSON.stringify({ ...snapshot, phase }, null, 2) + '\n'
    const job = writes.then(() => filesystem.writeFile(destination, serialized, { encoding: 'utf8', flag: 'wx' }))
    writes = job.catch(() => {})
    return job.then(() => destination)
  }
}

/** Load ABI identity from the running installation, not another checkout. */
export async function apply(ctx, config = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      Object.keys(config).some(key => key !== 'evidencePath' && !SETTING_KEYS.includes(key))) throw new Error('WSL session default: unknown configuration key')
  const nativeConfig = resolveWslConfig(config)
  const persistEvidence = await createEvidenceWriter(config.evidencePath)
  const { harnessPackage, harnessPackageUrl } = await import('./wsl-native-harness.js')
  const namespace = await harnessPackage(PACKAGE)
  const url = await harnessPackageUrl(PACKAGE)
  if (!url) throw new Error('WSL session default: controller package URL unavailable')
  const entry = new URL(url)
  if (entry.protocol !== 'file:' || !entry.pathname.endsWith('/@deepseek-ai/dsh-api-session-controller/lib/index.js')) {
    throw new Error('WSL session default: controller entry path drift')
  }
  const metadata = JSON.parse(await readFile(new URL('../package.json', entry), 'utf8'))
  if (metadata.name !== PACKAGE || !REVIEWED_VERSIONS.includes(metadata.version)) {
    throw new Error(`WSL session default requires ${PACKAGE}@[${REVIEWED_VERSIONS.join(', ')}]; got ${metadata.name}@${metadata.version}`)
  }
  const { symbols } = await harnessPackage('@deepseek-ai/cordis')
  const traced = ctx.sessionController
  const raw = traced[symbols.original]
  if (!raw || raw === traced) throw new Error('WSL session default: raw stock controller tracing identity unavailable')
  const validateRetainedSessions = captureRetainedSessions(ctx, symbols)
  ctx.on('app-boot/config-reload', async () => {
    try {
      const snapshot = validateRetainedSessions.snapshot()
      if (persistEvidence) ctx.logger.info('WSL retained-session evidence: ' + await persistEvidence(snapshot, 'config-reload'))
      if (snapshot.failures.length) throw new Error('WSL activation changed retained session identities/providers: ' + snapshot.failures.join(', '))
      const result = snapshot.counts
      ctx.logger.info(`WSL retained-session audit: ${result.unchanged}/${result.surviving} surviving Agents unchanged (${result.captured} captured)`)
    } catch (error) { ctx.logger.error(error) }
  })
  ctx.effect(() => installFutureSessionDefault(raw, {
    Controller: namespace.SessionController,
    ApiSessionNotFound: namespace.ApiSessionNotFound,
    // Resolve through the call's own Context, never force the installer's scope.
    presets: {
      resolve: id => ctx.agentPresets.resolve(id),
      compositionInventory: () => ctx.agentPresets.compositionInventory(),
    },
    defaultCwd: hostWorkdir(nativeConfig),
    initializeDefault: signal => initializeNativeDefault(ctx.wslHostSubprocess, signal, nativeConfig),
    onRestoreConflict: message => ctx.logger.warn(message),
  }), 'wsl.future-session-default()')
  if (persistEvidence) ctx.logger.info('WSL retained-session baseline evidence: ' + await persistEvidence(validateRetainedSessions.snapshot(), 'router-install'))
}
