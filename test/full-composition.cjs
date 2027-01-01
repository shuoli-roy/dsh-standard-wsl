'use strict'

// Full preset composition check for dsh-standard-wsl 2.4.0 on DSH 0.4.0-rc.2.
//
// Unlike test/runtime-check.cjs (which mounts only the WSL providers plus the
// stock bash/fs/search rows), this boots the REAL Cordis Loader and the real
// agent-preset registry/declaration, installs DSH's real profile package
// resolution interception, and mounts every row of the WSL preset from the
// installed bundle's own baseUrl. It verifies the complete row set, the
// `!!js` skill-directory expression, and the real `cordisInspect` provider.
//
// This check builds an isolated temporary profile that lists the current
// checkout as its only bundle. It exercises the real profile loader,
// compatibility check, profile package resolution table and the same
// `baseUrl` the live Loader uses, without reading or writing the user's
// installed profile (which may still carry the previous bundle name). The only
// host stubs are the non-focus services (agents, jobs, goals, web, schedule,
// subagents, commands, session projections, ...); SystemPrompt, Tools, Skills,
// CordisInspect, the WSL providers and every preset row are real.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  createSuite, ensureElectron, installRoot, parsePatch, pathToFileURL, walkRows,
} = require('./support.cjs')

ensureElectron()

const WORK = path.resolve(__dirname, '..')
const suite = createSuite('dsh-standard-wsl full composition')
const install = installRoot()

/**
 * Copy only the files the Host composition needs into a throwaway profile
 * package directory. Tests and release archives stay in the checkout.
 */
function copyBundleForProfile(source, target) {
  fs.cpSync(source, target, {
    recursive: true,
    filter(src) {
      const relative = path.relative(source, src)
      if (relative === '') return true
      const parts = relative.replaceAll('\\', '/').split('/')
      // Keep the bundle's own top-level files and the three support
      // directories its exports/patch refer to. Everything else (release
      // archives, tests, docs, scripts, src) stays in the checkout.
      if (['native-ubuntu-r1', 'locale', 'examples'].includes(parts[0])) return true
      return parts.length === 1 && !fs.statSync(src).isDirectory()
    },
  })
}

;(async () => {
  const patch = parsePatch(path.join(WORK, 'cordis.patch.yml'), install.root)
  const insert = patch[0].insert
  const settingsRow = insert.find(row => row.id === 'wsl-policy-settings')
  const presetRow = insert.find(row => row.id === 'preset-wsl-standard')
  const expectedRows = []
  walkRows(presetRow.config.plugins, row => expectedRows.push(row))

  const harness = await import(pathToFileURL(path.join(WORK, 'native-ubuntu-r1', 'wsl-native-harness.js')).href)
  const { harnessPackage } = harness
  const { Context } = await harnessPackage('@deepseek-ai/cordis')
  // `FiberState` is a const enum in cordis and has no runtime export; ACTIVE is 2.
  const FIBER_ACTIVE = 2
  const ctx = new Context()

  // DSH's real profile package resolution: bare @deepseek-ai/* specifiers used
  // by rows resolve to the running installation, not a stale global dsh copy.
  const appBoot = await harnessPackage('@deepseek-ai/dsh-app-boot')
  const installAnchor = path.join(install.root, 'package.json')
  const composeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-standard-wsl-compose-'))
  const profileDir = path.join(composeHome, 'profiles', 'desktop')
  const bundleBase = path.join(profileDir, 'node_modules', 'dsh-standard-wsl')
  let profile
  try {
    fs.mkdirSync(bundleBase, { recursive: true })
    copyBundleForProfile(WORK, bundleBase)
    fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-standard-wsl-compose',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: ['dsh-standard-wsl'] } },
    }, undefined, 2) + '\n')
    profile = appBoot.loadProfileDirectory('dsh', profileDir, installAnchor)
  } catch (error) {
    fs.rmSync(composeHome, { recursive: true, force: true })
    throw error
  }
  process.once('exit', () => {
    try { fs.rmSync(composeHome, { recursive: true, force: true }) } catch { /* best-effort temp cleanup */ }
  })
  const resolution = await appBoot.createRuntimeResolution({
    installAnchor,
    profile,
    home: composeHome,
  })
  await ctx.plugin(appBoot.PluginPackages, { resolution })

  // Real Loader with the group builtin app-boot installs for compositions.
  const loaderMod = await harnessPackage('@deepseek-ai/cordis-plugin-loader')
  await ctx.plugin(loaderMod.Loader, {})
  const loader = ctx.get('loader')
  const groupMod = await harnessPackage('@deepseek-ai/cordis-plugin-group')
  loader.builtins.group = groupMod.default ?? groupMod.Group

  // Real core services used by the preset rows.
  const projectionDefinitions = []
  ctx.provide('sessionProjections', {
    async register(definition) {
      projectionDefinitions.push(definition)
      return { definition, stateOf: () => null, read: () => null, view: () => null }
    },
  })
  ctx.provide('agents', {
    list: () => [], get: () => undefined,
    turnBoundaryOf: () => ({ lastTurn: 0, openTurnStartSeq: null }),
  })
  const systemPrompt = await harnessPackage('@deepseek-ai/dsh-system-prompt')
  await ctx.plugin(systemPrompt.default, { personaPrefix: '' })
  const toolsMod = await harnessPackage('@deepseek-ai/dsh-tools')
  await ctx.plugin(toolsMod.ToolsService, {})
  const skillMod = await harnessPackage('@deepseek-ai/dsh-skill')
  await ctx.plugin(skillMod.default, {})
  const runnerMod = await harnessPackage('@deepseek-ai/dsh-cordis-host-runner')
  await ctx.plugin(runnerMod.DynamicCordisRunnerService, {})

  // The preset's non-focus host services. These mirror the 0.4.0 service
  // contracts enough for every row to activate and register its tools/commands.
  const hostPolicy = {
    defaultMode: 'read-only', workspaceRoot: 'C:\\host-fallback', additionalWritableRoots: undefined,
    overrideOf() { return undefined },
    registerExecutionMode() { return () => {} },
    registerWritableRoot() { return () => {} },
    resolve(request = {}) {
      const session = request.session
      return {
        mode: request.mode ?? 'read-only',
        workspaceRoot: session?.header?.cwd ?? this.workspaceRoot,
        ...(session === undefined ? {} : { sessionId: session.id }),
      }
    },
  }
  const hostSubprocess = {
    resolveExecutable: async name => `C:\\Windows\\System32\\${name}`,
    terminalEnvironment: async () => ({ platform: 'windows', defaultShell: 'powershell.exe' }),
    spawn() { throw new Error('host spawn is not expected during composition') },
    spawnTerminal() { throw new Error('host spawnTerminal is not expected during composition') },
  }
  const hostFsType = stat => stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other'
  const hostFs = {
    async resolve(value, options = {}) {
      const absolute = path.isAbsolute(value) ? value : path.resolve(options.cwd ?? process.cwd(), value)
      return { targetKey: absolute, displayPath: value }
    },
    async stat(target) {
      try {
        const stat = fs.statSync(target.targetKey)
        return { version: `${stat.mtimeMs}:${stat.size}`, type: hostFsType(stat), size: stat.size }
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
        throw error
      }
    },
    async lstat(value, options = {}) {
      try {
        const absolute = path.isAbsolute(value) ? value : path.resolve(options.cwd ?? process.cwd(), value)
        const stat = fs.lstatSync(absolute)
        return { version: `${stat.mtimeMs}:${stat.size}`, type: stat.isSymbolicLink() ? 'symlink' : hostFsType(stat), size: stat.size }
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
        throw error
      }
    },
    async readText(target) { return fs.readFileSync(target.targetKey, 'utf8') },
    async readBytes(target, signal, maxBytes) { return fs.readFileSync(target.targetKey).subarray(0, maxBytes) },
    async readByteRange(target, range) { return fs.readFileSync(target.targetKey).subarray(range.offset, range.offset + range.length) },
    async listDir(target) {
      return fs.readdirSync(target.targetKey).sort().map(name => {
        const child = path.join(target.targetKey, name)
        const stat = fs.statSync(child)
        return {
          name, type: hostFsType(stat), size: stat.size,
          target: { targetKey: child, displayPath: path.join(target.displayPath, name) },
        }
      })
    },
    processPath: target => target.targetKey,
    processPathFromHostPath: value => path.isAbsolute(value) ? value : undefined,
    sandboxMode: undefined,
  }
  const subagentProvider = name => ({
    name, inheritsParentContext: name === 'fork', continuable: true,
    capabilities: { agentOptions: true, depthLimit: true, agentPreset: true },
  })
  const registeredCommands = []
  const hostServices = {
    subprocess: hostSubprocess,
    sandboxPolicy: hostPolicy,
    fs: hostFs,
    workingDirectory: { ensure: async () => 'C:\\proj', get: () => 'C:\\proj', host: () => undefined },
    shellEnv: { collect: () => ({ DSH_HOME: 'C:\\Users\\u\\.dsh', DSH_SHELL: '1' }) },
    commands: {
      register(definition) { registeredCommands.push(definition.name); return () => {} },
      list: () => [], find: () => undefined, execute: async () => undefined,
    },
    jobs: {
      attachController: () => () => {}, events: { subscribe: () => () => {} },
      list: () => [], read: () => ({ text: '', chunks: [] }), get: () => undefined,
    },
    goals: {
      get: () => undefined,
      create() { throw new Error('goal creation is not expected during composition') },
      edit() {}, pause() {}, resume() {}, complete() {}, block() {}, clear() {},
    },
    userQuestions: { ask: async () => ({ answers: [] }) },
    web: { searchReady: () => false, fetchReady: () => false, search: async () => [], fetch: async () => ({}) },
    schedule: {
      deliveryLimits: () => ({ newSessionIntervalSeconds: 60 }),
      create: async () => ({}), list: () => [], view: () => undefined, edit: async () => ({}),
    },
    subagents: {
      getProvider: name => (name === 'spawn' || name === 'fork') ? subagentProvider(name) : undefined,
      resolveMaxDepth: () => 1, maxActiveSubagents: 8,
      namesOf: () => ({ self: 'root', parent: undefined }), rootOf: agent => agent,
      listDescendants: () => [], capacityOf: () => ({ capacity: 8, running: 0 }),
      resolveName: async () => 'root', sendMessage: async () => 'msg',
    },
    llm: {
      stream() { throw new Error('LLM streaming is not expected during composition') },
      resolveModelInfo: async () => ({}), fileRequestText: () => '',
      listProviders: () => [], listModels: async () => [],
    },
    tokenMeter: { measure: () => ({ tokens: 0 }), estimateMessage: () => 0 },
    sessions: { flush: async () => true },
    compaction: { compactNow: async () => ({}) },
    approval: { request: async () => 'allowed-once' },
  }
  for (const [name, value] of Object.entries(hostServices)) ctx.provide(name, value)

  // Capture the real registrations for assertions.
  const implOf = name => {
    const store = ctx.reflect.store
    for (const key of Object.getOwnPropertySymbols(store)) if (store[key]?.name === name) return store[key].value
    return undefined
  }
  const toolsImpl = implOf('tools')
  const toolNames = []
  const originalRegister = toolsImpl.register.bind(toolsImpl)
  toolsImpl.register = tool => { toolNames.push(tool.name); return originalRegister(tool) }
  const skillsImpl = implOf('skills')
  const skillProviders = []
  const originalRegisterProvider = skillsImpl.registerProvider.bind(skillsImpl)
  skillsImpl.registerProvider = create => originalRegisterProvider(control => {
    const provider = create(control)
    skillProviders.push(provider)
    return provider
  })

  // The bundle's top-level rows and its preset declaration, exactly as the
  // installed patch declares them.
  const hostMod = await import(pathToFileURL(path.join(WORK, 'wsl-host-transport.js')).href)
  await ctx.plugin(hostMod.default, {})
  const settingsMod = await import(pathToFileURL(path.join(WORK, 'native-ubuntu-r1', 'wsl-native-settings.js')).href)
  await ctx.plugin(settingsMod.default, settingsRow.config)
  const registryMod = await harnessPackage('@deepseek-ai/dsh-agent-preset-registry')
  await ctx.plugin(registryMod.default ?? registryMod.AgentPresetRegistry, { default: 'standard-wsl' })

  const presetMod = await harnessPackage('@deepseek-ai/dsh-agent-preset')
  const presetContext = ctx.extend({ baseUrl: pathToFileURL(bundleBase.endsWith(path.sep) ? bundleBase : bundleBase + path.sep).href })
  const presetFiber = presetContext.plugin(presetMod.default, presetRow.config)
  await presetFiber

  try {
    const roster = await ctx.agentPresets.list()
    const preset = roster.find(entry => entry.id === 'standard-wsl')
    const record = ctx.get('agentPresets').definitions.get('standard-wsl')
    assert.ok(record?.generation !== undefined, `the preset did not mount: ${JSON.stringify(preset)}`)
    const tree = record.generation.mount.tree
    const entries = new Map([...tree.entries()].map(entry => [entry.options.id, entry]))

    suite.test('the isolated temp profile loaded this checkout as a compatible rc.2 bundle', () => {
      assert.deepEqual(profile.skippedBundles, [], `profile skipped bundles: ${JSON.stringify(profile.skippedBundles)}`)
      const layer = profile.layers.find(candidate => candidate.packageName === 'dsh-standard-wsl')
      assert.ok(layer, 'dsh-standard-wsl is not a loaded profile layer')
      assert.equal(path.resolve(layer.packageDir), path.resolve(bundleBase))
    })

    suite.test('the real profile package table maps preset rows to the running 0.4.0 installation', () => {
      const progress = resolution.entries.find(entry => entry.name === '@deepseek-ai/dsh-progress-updates')
      assert.ok(progress, '@deepseek-ai/dsh-progress-updates is absent from the runtime resolution')
      assert.ok(progress.packageDir.replaceAll('\\', '/').includes('/resources/app.asar/dsh/node_modules/@deepseek-ai/'))
    })

    suite.test('every declared row is present and active; only the two disabled rows are inactive', () => {
      assert.ok(preset, 'standard-wsl is missing from the roster')
      assert.equal(preset.broken, undefined, `preset reported broken rows: ${preset.broken}`)
      for (const row of expectedRows) {
        const entry = entries.get(row.id)
        assert.ok(entry, `preset row ${row.id} was not mounted`)
        if (row.disabled === true) {
          assert.equal(entry.fiber, undefined, `disabled row ${row.id} should not have a fiber`)
        } else {
          assert.equal(entry.fiber?.state, FIBER_ACTIVE, `row ${row.id} is not active`)
        }
      }
      assert.equal(expectedRows.length, 37)
      assert.ok([...tree.entries()].length >= expectedRows.length)
    })

    suite.test('stock tools and the full WSL tool row set are registered', () => {
      for (const name of [
        'bash', 'read', 'write', 'edit', 'apply_patch', 'glob', 'grep', 'load_workspace_dependencies',
        'cordis_inspect', 'present', 'skill', 'list_agents', 'wait_agent', 'send_message', 'subagent', 'subagent_fork',
        'list_subagent_models', 'job_output', 'job_list', 'job_kill', 'schedule_create', 'ask_user_question',
        'todo_write', 'get_goal', 'create_goal', 'update_goal',
      ]) assert.ok(toolNames.includes(name), `${name} was not registered`)
      // web_search/web_fetch are registered through the Agent-visible web tool
      // set only when the configured provider reports ready; the stub web
      // service reports not-ready, so their absence is expected here.
    })

    suite.test('tool-cordis receives the real cordisInspect provider', async () => {
      const inspect = ctx.get('cordisInspect')
      assert.ok(inspect, 'the real cordis-host-runner did not provide cordisInspect')
      assert.ok(inspect.list().length > 0, 'cordisInspect has no host providers')
      assert.ok(toolNames.includes('cordis_inspect'))
    })

    suite.test('skill-filesystem evaluates the !!js customSkillDirs in the Loader and discovers both bundled skills', async () => {
      const provider = skillProviders.find(candidate => candidate.name === 'filesystem')
      assert.ok(provider, 'skill-filesystem did not register its provider')
      assert.equal(provider.customSkillDirs.length, 1)
      const skillsDir = provider.customSkillDirs[0]
      assert.ok(typeof skillsDir === 'string' && fs.existsSync(skillsDir), `customSkillDirs did not resolve to an existing directory: ${skillsDir}`)
      assert.ok(skillsDir.endsWith(path.join('dsh-agent-preset', 'skills')), `unexpected skills dir: ${skillsDir}`)
      const listed = await provider.list({ cwd: path.join(WORK, 'test'), signal: AbortSignal.timeout(20000) })
      const candidates = Array.isArray(listed) ? listed : listed.candidates
      for (const name of ['dsh-doc', 'dsh-upgrade-plugin']) {
        const candidate = candidates.find(entry => entry.name === name)
        assert.ok(candidate, `${name} was not discovered from the resolved custom skill directory`)
        assert.equal(candidate.source, 'custom')
        assert.ok(candidate.path.replaceAll('\\', '/').includes('/dsh-agent-preset/skills/'))
      }
    })

    suite.test('commands, projections and the composition audit are clean', () => {
      for (const name of ['wsl-environment', 'wsl-path', 'wsl-doctor', 'goal', 'plan', 'compact']) {
        assert.ok(registeredCommands.includes(name), `command ${name} was not registered`)
      }
      assert.ok(projectionDefinitions.length >= 8)
      const inspections = ctx.agentPresets.inspectCompositions()
      assert.equal(inspections.length, 1)
      assert.equal(inspections[0].id, 'standard-wsl')
      assert.deepEqual(inspections[0].leakedServices, [])
      assert.ok(inspections[0].modules.length >= 32, `expected at least 32 composed modules, got ${inspections[0].modules.length}`)
    })
    await suite.run()
  } finally {
    await presetFiber.dispose()
  }
})().catch(error => {
  console.error(error)
  process.exit(1)
})
