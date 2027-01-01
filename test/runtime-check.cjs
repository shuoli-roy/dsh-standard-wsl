'use strict'

// Runtime/integration checks for dsh-standard-wsl on DSH 0.4.0-rc.2.
//
// These load the bundle's plain-JavaScript modules through the same Electron
// runtime the host uses, then mount the WSL-native providers and the stock
// 0.4.0 bash / fs / subagent-control tools in a small Cordis harness. Only the
// Windows->WSL process spawn and the in-distro Python helper are stubbed at
// their transport boundary; path translation, policy resolution, tool schemas,
// registration and error mapping are the real code.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const {
  createSuite, ensureElectron, installRoot, pathToFileURL,
} = require('./support.cjs')

ensureElectron()

const WORK = path.resolve(__dirname, '..')
const suite = createSuite('dsh-standard-wsl runtime checks')
const install = installRoot()

;(async () => {
const moduleUrl = (...parts) => pathToFileURL(path.join(WORK, ...parts)).href
const harness = await import(moduleUrl('native-ubuntu-r1', 'wsl-native-harness.js'))
const { harnessPackage } = harness
const { Context } = await harnessPackage('@deepseek-ai/cordis')

suite.test('profile scripts use the packed Desktop SDK even below an older CLI', async () => {
  if (process.env.DSH_WSL_HARNESS_ROOT?.trim()) return
  const previous = process.argv[1]
  try {
    process.argv[1] = path.join(process.env.DSH_PROFILE_DIR || WORK, 'node_modules', 'dsh-standard-wsl', 'test', 'check.cjs')
    const expected = pathToFileURL(path.join(path.dirname(install.root), 'dsh-app-boot', 'lib', 'index.js')).href
    for (const h of [harness, await import(moduleUrl('wsl-native-harness.js'))]) {
      await h.harnessPackage('@deepseek-ai/dsh-app-boot')
      assert.equal(h.harnessPackageUrl('@deepseek-ai/dsh-app-boot'), expected)
    }
  } finally { process.argv[1] = previous }
})

const HOST_CWD = '\\\\wsl.localhost\\Ubuntu\\home\\u\\proj'
const ENV = {
  DSH_HOME: 'C:\\Users\\u\\.dsh',
  DSH_SHELL: '1',
  DSH_PROFILE_DIR: 'C:\\Users\\u\\.dsh\\profiles\\desktop',
  DSH_INSTALL_DIR: 'D:\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh',
  DSH_NODE_EXECUTABLE: 'D:\\DeepSeek Harness\\DeepSeek Harness.exe',
  DSH_WEB_URL: 'http://127.0.0.1:9631',
}

suite.test('every bundled JS module imports under DSH 0.4.0-rc.2 (the browser client is checked separately; unmounted legacy adapters import or fail closed)', async () => {
  const files = fs.readdirSync(WORK).filter(name => name.endsWith('.js')).map(name => [name])
  for (const name of fs.readdirSync(path.join(WORK, 'native-ubuntu-r1')).filter(name => name.endsWith('.js'))) {
    files.push(['native-ubuntu-r1', name])
  }
  for (const parts of files) {
    if (parts.length === 1 && parts[0] === 'client.js') {
      // client.js is a browser module wrapped in window.__ModuleLoader__.load;
      // it is loaded and exercised by the dedicated browser check below and
      // test/client-check.cjs, not imported as a Node ESM module.
      continue
    }
    if (parts.length === 1 && parts[0] === 'wsl-native-terminal.js') {
      await assert.rejects(import(moduleUrl(...parts)), /API terminal controller|terminal controller|dsh-api-terminal-controller/i,
        'the reference-only terminal adapter should fail closed on its 0.2.0-rc.2 pin')
      continue
    }
    const mod = await import(moduleUrl(...parts))
    assert.ok(mod && Object.keys(mod).length > 0, `${parts.join('/')} exported nothing`)
  }
})

suite.test('browser client registers as dsh-standard-wsl with only slots and locale as top-level services', () => {
  const source = fs.readFileSync(path.join(WORK, 'client.js'), 'utf8')
  let registration
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { registration = value } } },
    queueMicrotask, setTimeout, clearTimeout, setInterval, clearInterval,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(registration, 'client.js did not call window.__ModuleLoader__.load')
  assert.equal(registration.id, 'dsh-standard-wsl')
  assert.equal(typeof registration.factory, 'function')
  const fakeReact = { createElement: () => null }
  const exported = registration.factory(name => {
    assert.equal(name, 'react', 'client.js may require only react at module load')
    return fakeReact
  })
  assert.deepEqual(Array.from(exported.inject), ['slots', 'locale'])
  assert.equal(typeof exported.apply, 'function')
})

suite.test('pure path and environment helpers match the 0.4.0 shell environment', async () => {
  const pathMod = await import(moduleUrl('native-ubuntu-r1', 'wsl-native-path.js'))
  assert.equal(pathMod.toLinuxPath('\\\\wsl.localhost\\Ubuntu\\home\\u\\proj', 'Ubuntu'), '/home/u/proj')
  assert.equal(pathMod.toLinuxPath('D:\\proj\\sub', 'Ubuntu'), '/mnt/d/proj/sub')
  assert.equal(pathMod.toLinuxPath('/already/linux', 'Ubuntu'), '/already/linux')
  assert.equal(pathMod.toWindowsPath('/mnt/c/Users/u', 'Ubuntu'), 'C:\\Users\\u')
  assert.equal(pathMod.toWindowsPath('/home/u/proj', 'Ubuntu'), '\\\\wsl.localhost\\Ubuntu\\home\\u\\proj')
  const localized = pathMod.localizeDshPaths(ENV, 'Ubuntu')
  assert.equal(localized.DSH_HOME, '/mnt/c/Users/u/.dsh')
  assert.equal(localized.DSH_PROFILE_DIR, '/mnt/c/Users/u/.dsh/profiles/desktop')
  assert.equal(localized.DSH_INSTALL_DIR, '/mnt/d/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh')
  assert.equal(localized.DSH_NODE_EXECUTABLE, '/mnt/d/DeepSeek Harness/DeepSeek Harness.exe')
  assert.equal(localized.DSH_WEB_URL, ENV.DSH_WEB_URL)
  assert.equal(localized.DSH_SHELL, '1')
  // A failed translation for another distro must not be silently reinterpreted.
  assert.throws(() => pathMod.toLinuxPath('\\\\wsl.localhost\\Debian\\home\\u', 'Ubuntu'), /Debian/)
})

suite.test('boundary text rewrites the working-directory context to Linux spelling', async () => {
  const boundary = await import(moduleUrl('native-ubuntu-r1', 'wsl-native-boundary-text.js'))
  const assembly = {
    contexts: [
      { name: 'working-directory:current', text: `Current working directory: ${JSON.stringify(HOST_CWD)}.`, interpolate: false },
      { name: 'sandbox:policy', text: 'policy' },
    ],
  }
  const rewritten = boundary.rewriteWorkingDirectoryContexts(assembly, HOST_CWD, 'Ubuntu')
  assert.equal(rewritten.contexts[0].text, 'Current working directory: "/home/u/proj".')
  assert.equal(rewritten.contexts[0].interpolate, false)
  assert.equal(rewritten.contexts[1], assembly.contexts[1])
  assert.match(boundary.renderBoundaryContext({ mode: 'workspace-write', workspaceRoot: '/home/u/proj' }, {
    hostCwd: HOST_CWD, linuxCwd: '/home/u/proj', distro: 'Ubuntu',
  }), /Model-visible working directory: "\/home\/u\/proj"/)
})

/** Build a Cordis harness with the WSL providers and the stock 0.4.0 tools. */
async function createHarness() {
  const ctx = new Context()
  const session = { id: 's1', header: { cwd: HOST_CWD } }
  const overrides = new Map()
  const tokens = new Map()
  const sessionRoots = new Map()
  const hostPolicy = {
    defaultMode: 'read-only',
    workspaceRoot: 'C:\\host-fallback',
    additionalWritableRoots: undefined,
    setOverride(target, mode) { overrides.set(target, mode) },
    clearOverride(target) { overrides.delete(target) },
    overrideOf(target) { return overrides.get(target) },
    registerExecutionMode(token, mode) {
      tokens.set(token, mode)
      return () => tokens.delete(token)
    },
    registerWritableRoot(target, directory) {
      const map = sessionRoots.get(target) ?? new Map()
      const key = Symbol('root')
      map.set(key, directory)
      sessionRoots.set(target, map)
      return () => {
        map.delete(key)
        if (map.size === 0) sessionRoots.delete(target)
      }
    },
    resolve(request = {}) {
      const target = request.session
      const registrations = target === undefined ? undefined : sessionRoots.get(target)
      const added = registrations === undefined || registrations.size === 0 ? undefined : [...registrations.values()]
      const parentMode = request.parent === undefined ? undefined : tokens.get(request.parent)
      const mode = request.mode ?? parentMode ?? (target === undefined ? undefined : overrides.get(target)) ?? this.defaultMode
      return {
        mode,
        workspaceRoot: target?.header?.cwd ?? this.workspaceRoot,
        ...(added === undefined ? {} : { additionalWritableRoots: added }),
        ...(target === undefined ? {} : { sessionId: target.id }),
      }
    },
  }
  const settingsService = { defaultMode: 'workspace-write', windowsWritableRoots: [] }
  const wslHost = {
    policy: hostPolicy,
    spawn() { throw new Error('host transport must not be used: the WSL subprocess is mocked at its seam') },
  }
  ctx.provide('wslHostSubprocess', wslHost)
  ctx.provide('wslPolicySettings', settingsService)
  const policyMod = await import(moduleUrl('native-ubuntu-r1', 'wsl-native-policy.js'))
  await ctx.plugin(policyMod.default, {
    distro: 'Ubuntu', user: 'u', home: '/home/u', defaultWorkdir: '/home/u/.dsh/workspaces',
    defaultMode: 'workspace-write', windowsWritableRoots: [],
  })
  const policy = ctx.get('sandboxPolicy')

  // WSL identity for resolveWslConfig() in the shell/fs/search providers.
  process.env.DSH_WSL_DISTRO = 'Ubuntu'
  process.env.DSH_WSL_USER = 'u'
  process.env.DSH_WSL_HOME = '/home/u'
  process.env.DSH_WSL_WORKDIR = '/home/u/.dsh/workspaces'

  let lastSpawn
  let rgStdout = ''
  const subprocess = {
    async resolveExecutable(name) { return `/usr/bin/${name}` },
    spawn(spec) {
      lastSpawn = spec
      return {
        collected: {
          stdout: { readFrom: () => ({ text: rgStdout, nextOffset: rgStdout.length, lossy: false }) },
          stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
        },
        done: Promise.resolve({ exitCode: 0, signal: null }),
      }
    },
  }
  ctx.provide('subprocess', subprocess)

  const shellMod = await import(moduleUrl('native-ubuntu-r1', 'wsl-native-shell.js'))
  await ctx.plugin(shellMod.default, { cwd: '/home/u/.dsh/workspaces', timeoutMs: 60000 })
  const shell = ctx.get('shell')

  const fsMod = await import(moduleUrl('native-ubuntu-r1', 'wsl-native-fs.js'))
  await ctx.plugin(fsMod.default, {
    distro: 'Ubuntu', user: 'u', home: '/home/u', defaultWorkdir: '/home/u/.dsh/workspaces',
    native: true, hostTransport: 'wslHostSubprocess',
  })
  const wslFs = ctx.get('fs')

  // Virtual in-distro helper: only the Python helper behind WslFsBridge is faked.
  const virtualFiles = new Map()
  const helperCalls = []
  wslFs.bridge.call = async request => {
    helperCalls.push(request)
    switch (request.op) {
      case 'resolve': return { targetKey: request.path }
      case 'checkRoots': return { roots: ['/home/u/proj', '/tmp'] }
      case 'stat': {
        const file = virtualFiles.get(request.target)
        return { info: file === undefined ? null : { version: file.version, type: 'file', size: file.content.length, mode: 420 } }
      }
      case 'write': {
        const existing = virtualFiles.get(request.target)
        const version = `v${virtualFiles.size + 1}`
        virtualFiles.set(request.target, { content: request.content, version })
        return { operation: existing === undefined ? 'create' : 'update', info: { version, type: 'file', size: request.content.length, mode: 420 } }
      }
      default: throw new Error(`unexpected helper op ${request.op}`)
    }
  }

  const registered = new Map()
  const sections = []
  ctx.provide('tools', {
    register(tool) { registered.set(tool.name, tool); return () => registered.delete(tool.name) },
    get(name) { return registered.get(name) },
    getAll() { return [...registered.values()] },
    include() { return () => {} },
    restrict() { return () => {} },
  })
  ctx.provide('systemPrompt', {
    section(def) { sections.push(def); return () => {} },
    context(def) { sections.push(def); return () => {} },
    getSectionOrder() { return 1000 },
    getContextOrder() { return 100 },
  })
  ctx.provide('shellEnv', { collect() { return ENV } })
  ctx.provide('workingDirectory', {
    ensure() { return Promise.resolve(session.header.cwd) },
    get() { return session.header.cwd },
  })
  const approvalRequests = []
  let approvalOutcome = 'allowed-once'
  ctx.provide('approval', {
    async request(request) { approvalRequests.push(request); return approvalOutcome },
  })
  ctx.provide('agents', { list() { return [] }, get() { return undefined } })
  ctx.provide('subagents', {
    namesOf() { return { self: 'root', parent: undefined } },
    rootOf(agent) { return agent },
    listDescendants() { return [] },
    capacityOf() { return { capacity: 8, running: 0 } },
    resolveName() { throw new Error('not used') },
    sendMessage() { throw new Error('not used') },
  })

  const bashMod = await harnessPackage('@deepseek-ai/dsh-tool-bash')
  await ctx.plugin(bashMod, {})
  const toolFsMod = await harnessPackage('@deepseek-ai/dsh-tool-fs')
  await ctx.plugin(toolFsMod, { applyPatch: true })
  const searchMod = await import(moduleUrl('native-ubuntu-r1', 'wsl-native-search.js'))
  await ctx.plugin(searchMod, { sampleOverCapGlobResults: false })
  const controlMod = await harnessPackage('@deepseek-ai/dsh-tool-subagent-control')
  await ctx.plugin(controlMod, { interrupt: false })

  return {
    ctx, policy, shell, wslFs, session, hostPolicy, settingsService,
    subprocess, registered, sections, approvalRequests, helperCalls, virtualFiles,
    setRgStdout(value) { rgStdout = value },
    get lastSpawn() { return lastSpawn },
    resetLastSpawn() { lastSpawn = undefined },
    setApprovalOutcome(value) { approvalOutcome = value },
    execFor(name) {
      return {
        agent: { id: 'a1', session },
        signal: new AbortController().signal,
        callId: `call-${name}`,
        rootCallId: `call-${name}`,
        token: Symbol(`token-${name}`),
        parent: undefined,
        host: undefined,
        name,
      }
    },
  }
}

const h = await createHarness()

suite.test('WslNativePolicy delegates 0.4.0 escalation/writable-root APIs and keeps WSL precedence', () => {
  const { policy, hostPolicy, session, settingsService } = h
  assert.equal(policy.constructor.name, 'WslNativePolicy')
  assert.equal(policy.defaultMode, 'workspace-write')
  assert.equal(policy.workspaceRoot, '/home/u/.dsh/workspaces')

  // Default: preset default wins over the host deployment default (read-only).
  let result = policy.resolve({ session })
  assert.equal(result.mode, 'workspace-write')
  assert.equal(result.workspaceRoot, '/home/u/proj')
  assert.equal(result.sessionId, 's1')
  assert.equal(result.additionalWritableRoots, undefined)

  // Explicit session permission always outranks the preset default.
  hostPolicy.setOverride(session, 'read-only')
  result = policy.resolve({ session })
  assert.equal(result.mode, 'read-only')
  assert.equal(result.additionalWritableRoots, undefined)
  hostPolicy.clearOverride(session)

  // 0.4.0 parent-token escalation (registerExecutionMode delegate).
  const token = Symbol('ptc-execution')
  const release = policy.registerExecutionMode(token, 'danger-full-access')
  assert.equal(policy.resolve({ session, parent: token }).mode, 'danger-full-access')
  release()
  assert.equal(policy.resolve({ session, parent: token }).mode, 'workspace-write')

  // Even when the host deployment default equals the escalated mode, the
  // preset default still governs a call without a parent token and the
  // registered parent mode still reaches a nested call.
  hostPolicy.defaultMode = 'danger-full-access'
  assert.equal(policy.resolve({ session }).mode, 'workspace-write')
  const sameAsHostDefault = Symbol('same-as-host-default')
  const releaseSame = policy.registerExecutionMode(sameAsHostDefault, 'danger-full-access')
  assert.equal(policy.resolve({ session, parent: sameAsHostDefault }).mode, 'danger-full-access')
  releaseSame()
  hostPolicy.defaultMode = 'read-only'

  // 0.4.0 per-session writable root registration (registerWritableRoot delegate),
  // translated from its Windows spelling into the distro.
  const releaseRoot = policy.registerWritableRoot(session, 'D:\\another')
  result = policy.resolve({ session })
  assert.deepEqual(result.additionalWritableRoots, ['/mnt/d/another'])
  releaseRoot()
  assert.equal(policy.resolve({ session }).additionalWritableRoots, undefined)

  // The preset's own top-level settings merge with host roots.
  settingsService.windowsWritableRoots = ['C:\\extra']
  result = policy.resolve({ session })
  assert.deepEqual(result.additionalWritableRoots, ['/mnt/c/extra'])
  assert.equal(policy.resolve({ session }).mode, 'workspace-write')
  settingsService.windowsWritableRoots = []
})

suite.test('WslBashExecutor resolves host spellings through the current shell base class', () => {
  const { shell, policy, session } = h
  assert.equal(shell.constructor.name, 'WslBashExecutor')
  assert.equal(shell.sandboxMode, 'workspace-write')
  const unc = shell.resolve({ command: 'pwd', workdir: HOST_CWD })
  assert.equal(unc.workdir, '/home/u/proj')
  assert.equal(unc.timeoutMs, 60000)
  const drive = shell.resolve({ command: 'pwd', workdir: 'D:\\proj' })
  assert.equal(drive.workdir, '/mnt/d/proj')
  const fallback = shell.resolve({ command: 'pwd' })
  assert.equal(fallback.workdir, '/home/u/.dsh/workspaces')
  const withPolicy = shell.resolve({ command: 'pwd', workdir: HOST_CWD, sandboxPolicy: policy.resolve({ session }) })
  assert.equal(withPolicy.sandboxPolicy.mode, 'workspace-write')
  assert.equal(withPolicy.sandboxPolicy.workspaceRoot, '/home/u/proj')
})

suite.test('stock dsh-tool-bash registers and executes through the WSL shell seam', async () => {
  const { registered, shell, session, approvalRequests } = h
  const bash = registered.get('bash')
  assert.ok(bash, 'bash tool was not registered')
  assert.ok(registered.has('bash'))
  assert.ok(h.sections.some(section => section.name === 'tool:bash'))

  let seenSpec
  const originalExecute = shell.execute
  shell.execute = async spec => {
    seenSpec = spec
    return {
      result: async () => ({
        exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: spec.timeoutMs,
        stdout: { text: 'linux-out\n', truncated: false }, stderr: { text: '', truncated: false },
        sandbox: { mode: spec.sandboxPolicy?.mode ?? 'workspace-write', denied: false },
      }),
    }
  }
  try {
    const exec = h.execFor('bash')
    const value = await bash.execute({ command: 'pwd', description: 'Show current directory' }, exec)
    assert.equal(value.kind, 'foreground')
    assert.equal(value.cwd, '/home/u/proj')
    assert.equal(value.sandbox.mode, 'workspace-write')
    assert.equal(seenSpec.workdir, '/home/u/proj')
    assert.equal(seenSpec.sandboxPolicy.workspaceRoot, '/home/u/proj')
    assert.equal(seenSpec.timeoutMs, 60000)
    // The stock tool collected the host shellEnv snapshot; the WSL subprocess
    // test below proves the new 0.4.0 path values are localized before exec.
    assert.deepEqual(Object.keys(seenSpec.dshEnv).sort(), Object.keys(ENV).sort())
    const rendered = bash.output.render({ command: 'pwd' }, value)
    assert.equal(rendered[0].text, 'linux-out\n')

    // A relative workdir resolves against the Session's host cwd, then translates.
    await bash.execute({ command: 'ls', description: 'List directory', workdir: 'sub/dir' }, exec)
    assert.equal(seenSpec.workdir, '/home/u/proj/sub/dir')

    // Escalation is wired: a widening request goes through ctx.approval and the
    // granted mode reaches the WSL executor's per-call policy.
    assert.equal(approvalRequests.length, 0)
    const escalated = await bash.execute({
      command: 'pwd', description: 'Show current directory',
      sandbox_permissions: 'danger-full-access', justification: 'Inspect a directory outside the workspace.',
    }, exec)
    assert.equal(escalated.sandbox.mode, 'danger-full-access')
    assert.equal(seenSpec.sandboxPolicy.mode, 'danger-full-access')
    assert.equal(approvalRequests.length, 1)
    assert.match(approvalRequests[0].reason, /escalate sandbox to danger-full-access/)

    // Rejected escalation stays denied before execution.
    h.setApprovalOutcome('rejected')
    const before = approvalRequests.length
    await assert.rejects(
      bash.execute({
        command: 'pwd', description: 'Show current directory',
        sandbox_permissions: 'danger-full-access', justification: 'Inspect a directory outside the workspace.',
      }, exec),
      error => error?.code === 'SANDBOX_ESCALATION_REJECTED',
    )
    assert.equal(approvalRequests.length, before + 1)
    h.setApprovalOutcome('allowed-once')
  } finally {
    shell.execute = originalExecute
  }
})

suite.test('stock dsh-tool-fs registers and writes through the WSL filesystem seam', async () => {
  const { registered, helperCalls, virtualFiles, approvalRequests } = h
  for (const name of ['read', 'write', 'edit', 'apply_patch']) assert.ok(registered.has(name), `${name} tool missing`)
  const write = registered.get('write')
  const exec = h.execFor('write')

  const value = await write.execute({ file_path: '/home/u/proj/a.txt', content: 'hello' }, exec)
  assert.deepEqual(value, { path: '/home/u/proj/a.txt', operation: 'create', before: null, after: 'hello' })
  const ops = helperCalls.map(call => call.op)
  assert.deepEqual(ops, ['resolve', 'checkRoots', 'resolve', 'write'])
  const writeRequest = helperCalls.find(call => call.op === 'write')
  assert.deepEqual(writeRequest.allowedRoots, ['/home/u/proj', '/tmp'])
  assert.equal(writeRequest.content, 'hello')
  assert.equal(virtualFiles.get('/home/u/proj/a.txt').content, 'hello')

  // A workspace-write denial is mapped to the shared model-facing marker and
  // the same-turn escalation hint.
  const callsBefore = helperCalls.length
  await assert.rejects(
    write.execute({ file_path: '/etc/passwd', content: 'nope' }, exec),
    error => error?.code === 'FS_SANDBOX_DENIED'
      && String(error.message).includes('[sandbox: file access denied under workspace-write mode]')
      && String(error.message).includes('[sandbox: escalation available'),
  )
  assert.ok(!helperCalls.slice(callsBefore).some(call => call.op === 'write'), 'denied write must not reach the helper write op')

  // An approved widening reaches the filesystem call and drops the workspace fence.
  const before = approvalRequests.length
  const escalated = await write.execute({
    file_path: '/mnt/c/tmp/outside.txt', content: 'approved',
    sandbox_permissions: 'danger-full-access', justification: 'Write a reviewed file outside the workspace.',
  }, exec)
  assert.equal(escalated.operation, 'create')
  assert.equal(approvalRequests.length, before + 1)
  const escalatedRequest = helperCalls.filter(call => call.op === 'write').at(-1)
  assert.equal(escalatedRequest.allowedRoots, undefined)
  assert.equal(escalatedRequest.target, '/mnt/c/tmp/outside.txt')
})

suite.test('WSL-native search registers and runs through the isolated Linux subprocess seam', async () => {
  const { registered, sections, session } = h
  assert.ok(registered.has('glob') && registered.has('grep'))
  assert.ok(sections.some(section => section.name === 'tool:glob'))
  assert.ok(sections.some(section => section.name === 'tool:grep'))

  h.setRgStdout('/home/u/proj/a.md\n/other/x.md\n')
  h.resetLastSpawn()
  const glob = registered.get('glob')
  const exec = h.execFor('glob')
  const value = await glob.execute({ pattern: '**/*.md' }, exec)
  assert.deepEqual(value, { root: '.', paths: ['a.md', '/other/x.md'] })
  assert.equal(h.lastSpawn.cwd, '/home/u/proj')
  assert.equal(h.lastSpawn.argv[0], '/usr/bin/rg')
  assert.deepEqual(h.lastSpawn.argv.slice(1, 3), ['--no-config', '--files'])
  assert.ok(h.lastSpawn.argv.includes('--glob=**/*.md'))

  // 0.4.0 tool schema: `root` is part of the glob canonical value and the
  // guidance provider gates on the current scope's tool registrations.
  const globSection = sections.find(section => section.name === 'tool:glob')
  assert.equal(typeof globSection.text, 'function')
  assert.match(globSection.text({ scope: {} }), /Use the glob tool/)

  h.setRgStdout(JSON.stringify({
    type: 'match', data: { path: { text: '/home/u/proj/a.md' }, line_number: 3, lines: { text: 'hello world\n' } },
  }) + '\n')
  h.resetLastSpawn()
  const grep = registered.get('grep')
  const grepValue = await grep.execute({ pattern: 'hello' }, exec)
  assert.deepEqual(grepValue, { matches: [{ path: 'a.md', lineNumber: 3, line: 'hello world' }] })
  assert.equal(h.lastSpawn.cwd, '/home/u/proj')
  assert.ok(h.lastSpawn.argv.includes('--json'))
})

suite.test('WslNativeSubprocess localizes the full 0.4.0 DSH_* environment into the distro', async () => {
  const ctx = new Context()
  ctx.provide('wslHostSubprocess', { policy: {}, spawn() { throw new Error('not used') } })
  const subprocessMod = await import(moduleUrl('native-ubuntu-r1', 'wsl-native-subprocess.js'))
  await ctx.plugin(subprocessMod.default, {
    distro: 'Ubuntu', user: 'u', home: '/home/u', defaultWorkdir: '/home/u/.dsh/workspaces',
  })
  const subprocess = ctx.get('subprocess')
  assert.equal(subprocess.constructor.name, 'WslNativeSubprocess')
  assert.equal(subprocess.linuxCwd(HOST_CWD), '/home/u/proj')
  assert.equal(subprocess.linuxCwd('D:\\proj\\sub'), '/mnt/d/proj/sub')
  const packet = subprocess.startPacket({
    argv: ['/bin/bash', '-c', 'pwd'], cwd: HOST_CWD,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 1024 }, stderr: { maxBytes: 1024 } },
    graceMs: 3000, env: ENV,
  }, false)
  assert.equal(packet.protocol, 1)
  assert.equal(packet.cwd, '/home/u/proj')
  assert.equal(packet.env.DSH_HOME, '/mnt/c/Users/u/.dsh')
  assert.equal(packet.env.DSH_PROFILE_DIR, '/mnt/c/Users/u/.dsh/profiles/desktop')
  assert.equal(packet.env.DSH_INSTALL_DIR, '/mnt/d/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh')
  assert.equal(packet.env.DSH_NODE_EXECUTABLE, '/mnt/d/DeepSeek Harness/DeepSeek Harness.exe')
  assert.equal(packet.env.DSH_WEB_URL, 'http://127.0.0.1:9631')
  assert.deepEqual(await subprocess.terminalEnvironment(), { platform: 'posix', defaultShell: '/bin/bash' })
})

suite.test('stock subagent-control row registers the 0.4.0 delegation tools', () => {
  const { registered, sections } = h
  for (const name of ['list_agents', 'wait_agent', 'send_message']) {
    assert.ok(registered.has(name), `${name} tool was not registered by dsh-tool-subagent-control`)
  }
  assert.equal(registered.has('interrupt_agent'), false, 'interrupt_agent must stay disabled (interrupt: false)')
  assert.ok(sections.some(section => section.name === 'subagent:identity'))
})

suite.test('optional legacy future-session-default export is retained and fail-closed', async () => {
  const mod = await import(moduleUrl('native-ubuntu-r1', 'wsl-future-session-default.js'))
  assert.equal(typeof mod.apply, 'function')
  assert.equal(typeof mod.installFutureSessionDefault, 'function')
  // Its reviewed controller seam predates 0.4.0; it must not silently install.
  assert.throws(
    () => mod.installFutureSessionDefault({}, {
      Controller: function Controller() {}, ApiSessionNotFound: function ApiSessionNotFound() {},
      presets: {}, initializeDefault: () => {},
    }),
    /pinned controller\/registry contract drift/,
  )
})

await suite.run()
})().catch(error => {
  console.error(error)
  process.exit(1)
})
