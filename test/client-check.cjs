'use strict'

// Browser-client checks for dsh-standard-wsl 2.4.0 on DSH 0.4.0-rc.2.
//
// 1. Loads the shipped client.js exactly as the browser module table does
//    (window.__ModuleLoader__.load + require('react')), then applies it to a
//    fake Cordis-like context with fake slots/configForms/locale services.
// 2. Drives the React settings page in jsdom + React 19 with a fake ConfigForm:
//    loading/unavailable/read-only states, mode save/unset, root parsing and
//    save/unset, Host refusal and transport errors, saving-state disabling,
//    revision-conflict blocking, bilingual copy and summary view.
// 3. Loads the REAL installed rc.2 @deepseek-ai/dsh-client-ui-settings client
//    bundle, mounts its real ConfigForms service on a real Cordis Context with
//    the REAL serialized WslPolicySettings.Config schema, and exercises
//    set/unset/revision fencing and (when React + jsdom are available) the real
//    settings page against that real form.
//
// No browser process, profile, network, user settings or credentials are used.
// React, ReactDOM and jsdom are test-only dependencies found in the workspace's
// sibling test folders. When they are absent, the DOM section prints an
// explicit skip and the structural + real ConfigForms API checks still run.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { createSuite, ensureElectron, installRoot, pathToFileURL } = require('./support.cjs')

ensureElectron()

const WORK = path.resolve(__dirname, '..')
const suite = createSuite('dsh-standard-wsl client checks')
const install = installRoot()
const installedRequire = createRequire(path.join(install.root, 'package.json'))

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

function formatText(template, params) {
  if (typeof template !== 'string') return ''
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, name) => (
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  ))
}

function makeTranslator(dictionary) {
  return (key, params) => formatText(dictionary && dictionary[key] !== undefined ? dictionary[key] : key, params)
}

/**
 * Load one browser bundle through a fake window.__ModuleLoader__. The sandbox
 * carries the browser globals the shipped client/settings bundles use at module
 * evaluation and during ConfigForms writes.
 */
function loadBrowserBundle(file, resolveRequire) {
  let registration
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { registration = value } } },
    queueMicrotask, setTimeout, clearTimeout, setInterval, clearInterval,
    structuredClone, AbortController, URL, console,
  }
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file })
  assert.ok(registration, `${path.basename(file)} did not call window.__ModuleLoader__.load`)
  assert.equal(typeof registration.factory, 'function', `${path.basename(file)} has no factory`)
  const exports = registration.factory(resolveRequire)
  return { registration, exports }
}

// React-shaped hooks are enough to install the updater and build the settings
// component without rendering. DOM tests below use the real React 19 package.
const structuralReact = {
  createElement: () => null,
  useSyncExternalStore: () => undefined,
  useCallback: fn => fn,
  useEffect: () => {},
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useRef: initial => ({ current: initial }),
}

const client = loadBrowserBundle(path.join(WORK, 'client.js'), name => {
  assert.equal(name, 'react', 'client.js may require only react at module load')
  return structuralReact
})

// ---------------------------------------------------------------------------
// Fake context and fake ConfigForm
// ---------------------------------------------------------------------------

function createFakeContext(options = {}) {
  const state = {
    warnings: [],
    injectCalls: [],
    slotInjects: [],
    slotEntries: new Map(),
    localeRegistrations: [],
    dictionaries: new Map(),
    configRequests: [],
    effectLabels: [],
  }
  let language = options.language || 'zh'

  const slots = {
    inject(name, callback) {
      state.slotInjects.push(name)
      const result = callback()
      return () => { if (typeof result === 'function') result() }
    },
    register(entryOptions, component) {
      const list = state.slotEntries.get(entryOptions.name) || []
      const entry = { options: entryOptions, component }
      list.push(entry)
      state.slotEntries.set(entryOptions.name, list)
      return () => {
        const index = list.indexOf(entry)
        if (index >= 0) list.splice(index, 1)
      }
    },
  }

  const locale = {
    register(ns, dicts) {
      state.localeRegistrations.push({ ns, dicts })
      if (dicts !== null && typeof dicts === 'object') {
        for (const [lang, dictionary] of Object.entries(dicts)) state.dictionaries.set(lang, dictionary)
      }
      return () => {}
    },
    bind() {
      return (key, params) => {
        const dictionary = state.dictionaries.get(language) || {}
        const english = state.dictionaries.get('en') || {}
        return formatText(dictionary[key] !== undefined ? dictionary[key] : (english[key] !== undefined ? english[key] : key), params)
      }
    },
    getSnapshot() { return { active: language, revision: 1, locales: [] } },
    subscribe() { return () => {} },
  }
  if (options.failLocaleRegister) {
    locale.register = () => { throw new Error('fake locale registration failure') }
  }

  const withConfigForms = options.withConfigForms !== false
  const configForms = withConfigForms ? {
    get(namespace) {
      state.configRequests.push(namespace)
      if (options.failConfigFormsGet) throw new Error('fake configForms.get failure')
      return options.form
    },
  } : undefined

  const withRemote = options.withRemote !== false
  const withPluginManager = options.withPluginManager !== false
  const remote = withRemote ? {
    pluginManager: withPluginManager ? {
      listBundles: async () => ({ ok: true, value: [] }),
      updateBundle: async () => ({ ok: true, value: {} }),
    } : undefined,
  } : undefined

  function effect(fn, label) {
    state.effectLabels.push(label)
    const cleanup = fn()
    return () => { if (typeof cleanup === 'function') cleanup() }
  }
  const logger = { warn: (...args) => { state.warnings.push(args) } }
  const services = { slots, locale, effect }
  if (withConfigForms) services.configForms = configForms
  if (withRemote) services.remote = remote

  function available(dep) {
    if (dep === 'slots' || dep === 'locale') return true
    if (dep === 'configForms') return withConfigForms
    if (dep === 'remote') return withRemote
    if (dep === 'remote:pluginManager') return withRemote && withPluginManager
    return false
  }

  const ctx = {
    ...services,
    logger,
    inject(deps, callback) {
      state.injectCalls.push([...deps])
      if (options.failInject && options.failInject(deps)) {
        throw new Error('fake inject failure: ' + deps.join(', '))
      }
      if (!deps.every(available)) return { dispose() {} }
      const scope = { ...ctx, ...services, slots, locale, effect, logger }
      if (withConfigForms) scope.configForms = configForms
      if (withRemote) scope.remote = remote
      const returned = callback(scope)
      return { dispose() { if (typeof returned === 'function') returned() } }
    },
  }

  return {
    ctx,
    state,
    entries(name) { return state.slotEntries.get(name) || [] },
    getLanguage() { return language },
    setLanguage(next) { language = next },
  }
}

/** A synchronous-snapshot fake of rc.2 ConfigForm<T>. */
function createFakeForm(config = {}) {
  const state = {
    status: config.status || 'ready',
    writable: config.writable !== undefined ? config.writable : true,
    base: { defaultMode: 'workspace-write', windowsWritableRoots: [], ...(config.base || {}) },
    user: { ...(config.user || {}) },
    revision: config.revision !== undefined ? config.revision : 3,
    listeners: new Set(),
    calls: [],
    hold: null,
    rejectNext: false,
    nextError: undefined,
  }

  function build() {
    const ready = state.status === 'ready'
    const userKeys = Object.keys(state.user)
    return {
      status: state.status,
      value: ready ? { ...state.base, ...state.user } : undefined,
      base: ready ? { ...state.base } : undefined,
      user: ready && userKeys.length > 0 ? { ...state.user } : undefined,
      revision: ready ? state.revision : undefined,
      writable: state.writable === true,
    }
  }
  let cached = build()

  function refresh() {
    cached = build()
    for (const listener of [...state.listeners]) listener()
  }

  async function write(operation) {
    if (state.hold !== null) {
      const hold = state.hold
      state.hold = null
      await hold.promise
    }
    if (state.nextError !== undefined) {
      const error = state.nextError
      state.nextError = undefined
      throw error
    }
    if (state.rejectNext) {
      state.rejectNext = false
      return false
    }
    if (state.status !== 'ready' || state.writable !== true) return false
    if (operation.kind === 'set') state.user[operation.field] = operation.value
    else delete state.user[operation.field]
    state.revision += 1
    refresh()
    return true
  }

  const form = {
    getSnapshot() { return cached },
    subscribe(listener) {
      state.listeners.add(listener)
      return () => { state.listeners.delete(listener) }
    },
    async set(field, value) {
      // Real ConfigForm structuredClones write values across the browser
      // module boundary; mirror that here so recorded values are local-realm.
      const stored = value === undefined ? undefined : structuredClone(value)
      state.calls.push({ op: 'set', field, value: stored })
      return write({ kind: 'set', field, value: stored })
    },
    async unset(field) {
      state.calls.push({ op: 'unset', field })
      return write({ kind: 'unset', field })
    },
    async mutate() { throw new Error('fake form mutate is not used by this test') },
    advance(next) {
      if (Object.prototype.hasOwnProperty.call(next, 'status')) state.status = next.status
      if (Object.prototype.hasOwnProperty.call(next, 'writable')) state.writable = next.writable
      if (next.base !== undefined) state.base = { ...state.base, ...next.base }
      if (Object.prototype.hasOwnProperty.call(next, 'user')) state.user = { ...(next.user || {}) }
      if (Object.prototype.hasOwnProperty.call(next, 'revision')) state.revision = next.revision
      refresh()
    },
    externalSet(field, value) {
      state.user[field] = value
      state.revision += 1
      refresh()
    },
    holdNext() {
      let resolve
      const promise = new Promise(resolvePromise => { resolve = resolvePromise })
      state.hold = { promise, resolve }
      return () => {
        state.hold = null
        resolve()
      }
    },
    rejectNextFalse() { state.rejectNext = true },
    failNextWith(error) { state.nextError = error },
    _state: state,
  }
  return form
}

function slotEntry(ctx, name, key) {
  const entries = ctx.entries(name)
  if (key === undefined) return entries[0]
  return entries.find(entry => entry.options.key === key || entry.options.id === key)
}

// ---------------------------------------------------------------------------
// Structural checks (no DOM or React needed)
// ---------------------------------------------------------------------------

suite.test('installed DSH is the 0.4.0-rc.2 runtime', () => {
  assert.equal(install.version, '0.4.0-rc.2', `installed DSH is ${install.version}`)
})

suite.test('client.js registers module id dsh-standard-wsl and exports only slots + locale at the top level', () => {
  assert.equal(client.registration.id, 'dsh-standard-wsl')
  assert.deepEqual(Object.keys(client.exports).sort(), ['apply', 'inject'])
  assert.deepEqual(Array.from(client.exports.inject), ['slots', 'locale'])
  assert.equal(typeof client.exports.apply, 'function')
})

suite.test('apply registers locale, both Plugins settings keys and the package-scoped updater', () => {
  const form = createFakeForm({ status: 'ready', writable: true })
  const fake = createFakeContext({ form })
  const result = client.exports.apply(fake.ctx)
  assert.equal(result, undefined)
  const { state } = fake

  // Locale dictionary, English + Chinese (other locales fall back to English).
  assert.equal(state.localeRegistrations.length, 1)
  const registration = state.localeRegistrations[0]
  assert.equal(registration.ns, 'dsh-standard-wsl')
  assert.deepEqual(Object.keys(registration.dicts).sort(), ['en', 'zh'])
  assert.deepEqual(Object.keys(registration.dicts.en).sort(), Object.keys(registration.dicts.zh).sort())
  for (const [locale, dictionary] of Object.entries(registration.dicts)) {
    for (const [key, value] of Object.entries(dictionary)) {
      assert.equal(typeof value, 'string', `${locale}.${key} is not a string`)
      assert.ok(value.length > 0, `${locale}.${key} is empty`)
      assert.ok(!/[\u200B\uFEFF]/.test(value), `${locale}.${key} contains a zero-width/BOM character`)
    }
  }
  assert.match(state.localeRegistrations[0].dicts.zh.title, /WSL 策略设置/)
  assert.match(state.localeRegistrations[0].dicts.en.title, /WSL policy settings/)
  assert.ok(state.effectLabels.includes('dsh-standard-wsl: locale dictionary'))

  // Scoped dependency arrays: configForms only for settings, remotes only in the helper.
  const settingsInject = state.injectCalls.find(deps => deps.includes('configForms'))
  assert.deepEqual(settingsInject, ['configForms', 'slots', 'locale'])
  const helperInject = state.injectCalls.find(deps => deps.includes('remote:pluginManager'))
  assert.deepEqual(helperInject, ['slots', 'locale', 'remote', 'remote:pluginManager'])
  assert.deepEqual(state.configRequests, ['wsl-policy-settings'])

  // Settings entries: same component for the bundle page and the row's Configure page.
  const bundleEntry = slotEntry(fake, 'plugins.bundle.config', 'dsh-standard-wsl')
  const rowEntry = slotEntry(fake, 'plugins.row.config', 'dsh-standard-wsl#wsl-policy-settings')
  assert.ok(bundleEntry, 'plugins.bundle.config key dsh-standard-wsl was not registered')
  assert.ok(rowEntry, 'plugins.row.config key dsh-standard-wsl#wsl-policy-settings was not registered')
  assert.equal(bundleEntry.options.locale, 'dsh-standard-wsl')
  assert.equal(rowEntry.options.locale, 'dsh-standard-wsl')
  assert.equal(typeof bundleEntry.component, 'function')
  assert.equal(bundleEntry.component, rowEntry.component, 'both settings slots must render the same React component')
  assert.ok(state.slotInjects.includes('plugins.bundle.config'))
  assert.ok(state.slotInjects.includes('plugins.row.config'))

  // Updater helper registrations prove installGithubUpdater ran for this package.
  const action = slotEntry(fake, 'plugins.detail.actions', 'dsh-standard-wsl-github-update-action')
  const panel = slotEntry(fake, 'plugins.bundle.settings', 'dsh-standard-wsl-github-update-panel')
  assert.ok(action, 'updater action was not registered with the dsh-standard-wsl prefix')
  assert.ok(panel, 'updater panel was not registered with the dsh-standard-wsl prefix')
  assert.equal(typeof action.component, 'function')
  assert.equal(typeof panel.component, 'function')
  assert.ok(state.effectLabels.includes('github-updater: dsh-standard-wsl'))

  // The static source also carries the exact repo/legacy-alias arguments.
  const source = fs.readFileSync(path.join(WORK, 'client.js'), 'utf8')
  assert.match(source, /packageName: 'dsh-standard-wsl'/)
  assert.match(source, /repo: 'dsh-standard-wsl'/)
  assert.match(source, /repos: \['dsh-standard-wsl-roy'\]/)
})

suite.test('absent optional services and updater failures never block the WSL preset or settings page', () => {
  // No configForms: the settings injection waits; locale + updater still install.
  {
    const fake = createFakeContext({ withConfigForms: false, form: createFakeForm() })
    assert.doesNotThrow(() => client.exports.apply(fake.ctx))
    assert.equal(fake.entries('plugins.bundle.config').length, 0)
    assert.equal(fake.entries('plugins.row.config').length, 0)
    assert.equal(fake.state.localeRegistrations.length, 1)
    assert.ok(slotEntry(fake, 'plugins.detail.actions', 'dsh-standard-wsl-github-update-action'))
    assert.ok(slotEntry(fake, 'plugins.bundle.settings', 'dsh-standard-wsl-github-update-panel'))
    assert.ok(fake.state.injectCalls.some(deps => deps.includes('configForms')))
    assert.equal(fake.state.warnings.length, 0)
  }

  // No remote/pluginManager: the updater's own scoped inject waits; settings still registers.
  {
    const fake = createFakeContext({ withRemote: false, form: createFakeForm() })
    assert.doesNotThrow(() => client.exports.apply(fake.ctx))
    assert.equal(fake.entries('plugins.detail.actions').length, 0)
    assert.equal(fake.entries('plugins.bundle.settings').length, 0)
    assert.ok(slotEntry(fake, 'plugins.bundle.config', 'dsh-standard-wsl'))
    assert.ok(slotEntry(fake, 'plugins.row.config', 'dsh-standard-wsl#wsl-policy-settings'))
    assert.equal(fake.state.warnings.length, 0)
  }

  // A synchronous failure while installing the updater is caught and logged.
  {
    const fake = createFakeContext({
      form: createFakeForm(),
      failInject: deps => deps.includes('remote:pluginManager'),
    })
    assert.doesNotThrow(() => client.exports.apply(fake.ctx))
    assert.ok(slotEntry(fake, 'plugins.bundle.config', 'dsh-standard-wsl'))
    assert.ok(slotEntry(fake, 'plugins.row.config', 'dsh-standard-wsl#wsl-policy-settings'))
    assert.equal(fake.entries('plugins.detail.actions').length, 0)
    assert.ok(fake.state.warnings.some(args => String(args[0]).includes('updater')))
  }

  // A locale dictionary failure still leaves settings and updater working; the
  // built-in English fallback keeps the page readable.
  {
    const fake = createFakeContext({ form: createFakeForm(), failLocaleRegister: true })
    assert.doesNotThrow(() => client.exports.apply(fake.ctx))
    assert.ok(slotEntry(fake, 'plugins.bundle.config', 'dsh-standard-wsl'))
    assert.ok(slotEntry(fake, 'plugins.detail.actions', 'dsh-standard-wsl-github-update-action'))
    assert.ok(fake.state.warnings.some(args => String(args[0]).includes('locale dictionary')))
  }

  // A configForms.get failure is caught inside the scoped callback; the updater still installs.
  {
    const fake = createFakeContext({ form: createFakeForm(), failConfigFormsGet: true })
    assert.doesNotThrow(() => client.exports.apply(fake.ctx))
    assert.equal(fake.entries('plugins.bundle.config').length, 0)
    assert.ok(slotEntry(fake, 'plugins.detail.actions', 'dsh-standard-wsl-github-update-action'))
    assert.ok(fake.state.warnings.some(args => String(args[0]).includes('settings page registration failed')))
  }
})

// ---------------------------------------------------------------------------
// Real rc.2 ConfigForms helpers (no DOM needed)
// ---------------------------------------------------------------------------

function createSnapshotStoreShim(initial) {
  let state = initial
  const listeners = new Set()
  return {
    getSnapshot() { return state },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      state = next
      for (const listener of [...listeners]) listener()
    },
    update(mutator) {
      const draft = { ...state }
      mutator(draft)
      this.set(draft)
    },
  }
}

function createWslPolicyHost(serializedSchema, options = {}) {
  let revision = options.revision !== undefined ? options.revision : 7
  let writable = options.writable !== false
  const present = options.present !== false
  let user = {}
  const base = { defaultMode: 'workspace-write', windowsWritableRoots: [] }
  const mutations = []
  const documentListeners = new Set()

  function view() {
    return {
      autoGenerate: false,
      ns: 'wsl-policy-settings',
      schema: serializedSchema,
      value: { ...base, ...user },
      base: { ...base },
      ...(Object.keys(user).length > 0 ? { user: { ...user } } : {}),
      applies: 'live',
      secrets: [],
      revision,
    }
  }

  const remote = {
    $on(event, listener) {
      if (event === 'settings/document-updated') documentListeners.add(listener)
      return () => { documentListeners.delete(listener) }
    },
    settings: {
      async describe() {
        return {
          ok: true,
          value: {
            writable,
            hasDocument: true,
            namespaces: present ? [view()] : [],
          },
        }
      },
      async mutate(ns, ops, expectedRevision) {
        mutations.push({ ns, ops: structuredClone(ops), expectedRevision })
        if (ns !== 'wsl-policy-settings') return { ok: false, error: { message: 'unknown settings namespace' } }
        if (!writable) return { ok: false, error: { message: 'settings are read-only' } }
        if (expectedRevision !== revision) {
          return { ok: false, error: { message: `revision conflict: expected ${expectedRevision}, current ${revision}` } }
        }
        for (const operation of ops) {
          if (operation.op === 'set') user[operation.path[0]] = operation.value
          else if (operation.op === 'unset') delete user[operation.path[0]]
        }
        revision += 1
        return { ok: true, value: view() }
      },
    },
  }

  return {
    base,
    mutations,
    remote,
    get revision() { return revision },
    get user() { return { ...user } },
    view,
    emitDocumentUpdated() { for (const listener of [...documentListeners]) listener() },
  }
}

function waitForSnapshot(form, predicate, label, timeoutMs = 3000) {
  const current = form.getSnapshot()
  if (predicate(current)) return Promise.resolve(current)
  return new Promise((resolve, reject) => {
    let timer
    const stop = form.subscribe(() => {
      const snapshot = form.getSnapshot()
      if (!predicate(snapshot)) return
      clearTimeout(timer)
      stop()
      resolve(snapshot)
    })
    timer = setTimeout(() => {
      stop()
      reject(new Error(`timed out waiting for ${label}; last snapshot: ${JSON.stringify(form.getSnapshot())}`))
    }, timeoutMs)
  })
}

async function flushTicks(times = 2) {
  for (let index = 0; index < times; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

// ---------------------------------------------------------------------------
// DOM test environment (real React 19 + jsdom from sibling test folders)
// ---------------------------------------------------------------------------

const extraDependencyBases = typeof process.env.DSH_WSL_TEST_DEPS === 'string'
  ? process.env.DSH_WSL_TEST_DEPS.split(path.delimiter).map(entry => entry.trim()).filter(Boolean)
  : []
const dependencyBases = [
  ...extraDependencyBases,
  path.resolve(WORK, '..', 'ui-enhancement', 'tools', 'test-deps'),
  path.resolve(WORK, '..', 'relay'),
  path.resolve(WORK, '..', 'connect'),
]

function resolveFromBases(specifier) {
  for (const base of dependencyBases) {
    try { return require.resolve(specifier, { paths: [base] }) } catch { /* try next base */ }
  }
  return undefined
}

let domEnvironment

function setupDomEnvironment() {
  const reactPath = resolveFromBases('react')
  const reactDomClientPath = resolveFromBases('react-dom/client')
  const jsdomPath = resolveFromBases('jsdom')
  if (!reactPath || !reactDomClientPath || !jsdomPath) {
    console.log(
      '# client DOM checks skipped: React/react-dom/jsdom test dependencies were not found ' +
      `(searched ${dependencyBases.join(', ')}); structural and real ConfigForms API checks still run.`,
    )
    return undefined
  }
  try {
    const React = require(reactPath)
    const { JSDOM } = require(jsdomPath)
    if (typeof React.act !== 'function') throw new Error('React 19 act() is required for the DOM checks')
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
    const window = dom.window
    const globals = [
      'window', 'document', 'navigator', 'HTMLElement', 'HTMLTextAreaElement', 'HTMLSelectElement',
      'HTMLButtonElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle',
    ]
    const previous = new Map()
    for (const key of globals) {
      if (!(key in window)) continue
      previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
      const value = key === 'window' ? window : key === 'document' ? window.document : window[key]
      try {
        Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
      } catch { /* optional global; React DOM only needs window/document */ }
    }
    const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    // ReactDOM reads window/document at require time, so require it after install.
    const ReactDOMClient = require(reactDomClientPath)
    // The structural suite loads the module with a hook-shaped React stub; DOM
    // rendering needs the module's own createElement/hooks to be the real React.
    const clientWithReact = loadBrowserBundle(path.join(WORK, 'client.js'), name => {
      assert.equal(name, 'react')
      return React
    })
    return {
      React,
      ReactDOMClient,
      clientExports: clientWithReact.exports,
      window,
      document: window.document,
      cleanup() {
        for (const [key, descriptor] of previous) {
          if (descriptor === undefined) delete globalThis[key]
          else Object.defineProperty(globalThis, key, descriptor)
        }
        if (previousAct === undefined) delete globalThis.IS_REACT_ACT_ENVIRONMENT
        else globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct
        try { window.close() } catch { /* jsdom already closed */ }
      },
    }
  } catch (error) {
    console.log(`# client DOM checks skipped: could not initialize React/jsdom (${error.message}); structural and real ConfigForms API checks still run.`)
    return undefined
  }
}

function createPageHarness(environment) {
  async function mountPage(form, settings = {}) {
    const fake = createFakeContext({ form, language: settings.language || 'zh' })
    environment.clientExports.apply(fake.ctx)
    const entry = slotEntry(fake, 'plugins.bundle.config', 'dsh-standard-wsl')
    assert.ok(entry, 'settings bundle slot was not registered')
    const dictionaries = fake.state.dictionaries
    const tZh = makeTranslator(dictionaries.get('zh'))
    const tEn = makeTranslator(dictionaries.get('en'))
    const container = environment.document.createElement('div')
    environment.document.body.appendChild(container)
    const root = environment.ReactDOMClient.createRoot(container)
    const React = environment.React
    const component = entry.component
    const initialT = (settings.language || 'zh') === 'zh' ? tZh : tEn
    const render = async props => {
      await environment.React.act(async () => {
        root.render(React.createElement(component, props))
      })
    }
    if (!settings.initialProps) {
      await render({ view: 'page', t: initialT, ...(settings.props || {}) })
    }
    return {
      fake,
      dictionaryZh: dictionaries.get('zh'),
      dictionaryEn: dictionaries.get('en'),
      tZh,
      tEn,
      container,
      window: environment.window,
      document: environment.document,
      component,
      mountProps: { view: 'page', t: initialT, ...(settings.props || {}) },
      render,
      rerender: props => render(props),
      async dispose() {
        await environment.React.act(async () => { root.unmount() })
        container.remove()
      },
      el(selector) { return container.querySelector(selector) },
      els(selector) { return [...container.querySelectorAll(selector)] },
    }
  }

  async function withPage(form, settings, fn) {
    const page = await mountPage(form, settings)
    try {
      return await fn(page)
    } finally {
      await page.dispose()
    }
  }

  const act = callback => environment.React.act(callback)

  function setNativeValue(element, value) {
    if (element.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(environment.window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(element, value)
    } else if (element.tagName === 'SELECT') {
      const setter = Object.getOwnPropertyDescriptor(environment.window.HTMLSelectElement.prototype, 'value').set
      setter.call(element, value)
    } else {
      element.value = value
    }
  }

  async function changeMode(page, value) {
    const select = page.el('[data-standard-wsl-mode-select]')
    assert.ok(select, 'mode select is not rendered')
    await act(async () => {
      setNativeValue(select, value)
      select.dispatchEvent(new page.window.Event('change', { bubbles: true }))
    })
  }

  async function inputRoots(page, value) {
    const textarea = page.el('[data-standard-wsl-roots-input]')
    assert.ok(textarea, 'roots textarea is not rendered')
    await act(async () => {
      setNativeValue(textarea, value)
      textarea.dispatchEvent(new page.window.Event('input', { bubbles: true }))
    })
  }

  async function click(page, selector) {
    const button = page.el(selector)
    assert.ok(button, `${selector} is not rendered`)
    await act(async () => {
      button.dispatchEvent(new page.window.MouseEvent('click', { bubbles: true, cancelable: true }))
    })
  }

  async function flush(page) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  }

  async function waitFor(page, predicate, label) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (predicate()) return
      await flush(page)
    }
    assert.fail(`timed out waiting for ${label}; page text: ${String(page.container.textContent).slice(0, 600)}`)
  }

  return { mountPage, withPage, changeMode, inputRoots, click, flush, waitFor }
}

// ---------------------------------------------------------------------------
// Real rc.2 ConfigForms: load the installed settings client bundle once
// ---------------------------------------------------------------------------

const { Context } = installedRequire('@deepseek-ai/cordis')
const settingsClientFile = path.join(path.dirname(install.root), 'dsh-client-ui-settings', 'lib', 'client.js')
const settingsClient = loadBrowserBundle(settingsClientFile, name => {
  if (name === '@deepseek-ai/cordis') return installedRequire('@deepseek-ai/cordis')
  if (name === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: createSnapshotStoreShim }
  throw new Error(`unexpected settings client require: ${name}`)
})
assert.equal(typeof settingsClient.exports.apply, 'function')

// ---------------------------------------------------------------------------
// Main: define DOM + real ConfigForms tests, then run everything
// ---------------------------------------------------------------------------

;(async () => {
  // The real Host schema is the source of truth for ConfigForms validation.
  const hostSettingsModule = await import(pathToFileURL(path.join(WORK, 'native-ubuntu-r1', 'wsl-native-settings.js')).href)
  const serializedHostSchema = hostSettingsModule.WslPolicySettings.Config.toJSON()
  const serializedSchemaText = JSON.stringify(serializedHostSchema)
  assert.match(serializedSchemaText, /"defaultMode"/)
  assert.match(serializedSchemaText, /"windowsWritableRoots"/)

  function createRealConfigFormsContext(options = {}) {
    const host = createWslPolicyHost(serializedHostSchema, options)
    const ctx = new Context()
    ctx.provide('remote', host.remote)
    settingsClient.exports.apply(ctx)
    const configForms = ctx.configForms || ctx.get('configForms')
    assert.ok(configForms, 'the real ui-settings client did not provide configForms')
    const form = configForms.get('wsl-policy-settings')
    return { ctx, host, form }
  }

  async function waitForForm(form, predicate, label) {
    return waitForSnapshot(form, predicate, label)
  }

  // Real ConfigForms API, independent of React/jsdom.
  suite.test('real rc.2 ConfigForms serves wsl-policy-settings with the real Host schema (set, unset, revision fence)', async () => {
    const { ctx, host, form } = createRealConfigFormsContext()
    try {
      const initial = await waitForForm(form, snapshot => snapshot.status === 'ready', 'ConfigForms ready')
      assert.equal(initial.writable, true)
      assert.equal(initial.revision, 7)
      assert.deepEqual(initial.value, { defaultMode: 'workspace-write', windowsWritableRoots: [] })
      assert.equal(initial.user, undefined)
      assert.deepEqual(initial.base, { defaultMode: 'workspace-write', windowsWritableRoots: [] })
      for (const method of ['getSnapshot', 'subscribe', 'set', 'unset', 'mutate']) {
        assert.equal(typeof form[method], 'function', `real ConfigForm.${method} is missing`)
      }

      assert.equal(await form.set('defaultMode', 'read-only'), true)
      let snapshot = form.getSnapshot()
      assert.equal(snapshot.revision, 8)
      assert.equal(snapshot.value.defaultMode, 'read-only')
      assert.deepEqual(snapshot.user, { defaultMode: 'read-only' })
      assert.equal(snapshot.base.defaultMode, 'workspace-write')
      assert.deepEqual(host.mutations.at(-1), {
        ns: 'wsl-policy-settings',
        ops: [{ op: 'set', path: ['defaultMode'], value: 'read-only' }],
        expectedRevision: 7,
      })
      assert.equal(host.user.defaultMode, 'read-only')

      assert.equal(await form.unset('defaultMode'), true)
      snapshot = form.getSnapshot()
      assert.equal(snapshot.revision, 9)
      assert.equal(snapshot.value.defaultMode, 'workspace-write')
      assert.equal(snapshot.user, undefined)
      assert.deepEqual(host.mutations.at(-1), {
        ns: 'wsl-policy-settings',
        ops: [{ op: 'unset', path: ['defaultMode'] }],
        expectedRevision: 8,
      })

      assert.equal(await form.set('windowsWritableRoots', ['C:\\work\\data', '/home/u/shared']), true)
      snapshot = form.getSnapshot()
      assert.equal(snapshot.revision, 10)
      assert.deepEqual(snapshot.value.windowsWritableRoots, ['C:\\work\\data', '/home/u/shared'])
      assert.deepEqual(snapshot.user, { windowsWritableRoots: ['C:\\work\\data', '/home/u/shared'] })
      assert.deepEqual(host.mutations.at(-1), {
        ns: 'wsl-policy-settings',
        ops: [{ op: 'set', path: ['windowsWritableRoots'], value: ['C:\\work\\data', '/home/u/shared'] }],
        expectedRevision: 9,
      })

      assert.equal(await form.unset('windowsWritableRoots'), true)
      snapshot = form.getSnapshot()
      assert.equal(snapshot.revision, 11)
      assert.deepEqual(snapshot.value.windowsWritableRoots, [])
      assert.equal(snapshot.user, undefined)
      assert.deepEqual(host.mutations.at(-1), {
        ns: 'wsl-policy-settings',
        ops: [{ op: 'unset', path: ['windowsWritableRoots'] }],
        expectedRevision: 10,
      })

      // A stale expectedRevision is refused by the Host and recovered through
      // the real ConfigForms implementation; no local overwrite is applied.
      const staleAccepted = await form.mutate(
        [{ op: 'set', path: ['defaultMode'], value: 'danger-full-access' }],
        9,
      )
      assert.equal(staleAccepted, false)
      await flushTicks(3)
      snapshot = form.getSnapshot()
      assert.equal(snapshot.status, 'ready')
      assert.equal(snapshot.value.defaultMode, 'workspace-write')
      assert.equal(snapshot.user, undefined)
      assert.equal(snapshot.revision, 11)
      assert.equal(host.revision, 11)
      assert.equal(host.mutations.at(-1).expectedRevision, 9)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  // A read-only Host still serves the form, with writable=false for the UI.
  suite.test('real rc.2 ConfigForms reports a read-only deployment through the snapshot', async () => {
    const { ctx, form } = createRealConfigFormsContext({ writable: false })
    try {
      const snapshot = await waitForForm(form, candidate => candidate.status === 'ready', 'read-only ConfigForms ready')
      assert.equal(snapshot.writable, false)
      assert.deepEqual(snapshot.value, { defaultMode: 'workspace-write', windowsWritableRoots: [] })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  domEnvironment = setupDomEnvironment()
  if (!domEnvironment) {
    // Structural + real ConfigForms API checks above still run.
    await suite.run()
    return
  }

  try {
    const pageHarness = createPageHarness(domEnvironment)
    const { withPage, changeMode, inputRoots, click, flush, waitFor } = pageHarness

    suite.test('settings page shows loading then ready, and renders unavailable and read-only states', async () => {
      // loading -> ready
      {
        const form = createFakeForm({ status: 'loading', writable: false, revision: 4 })
        await withPage(form, {}, async page => {
          assert.ok(page.el('[data-standard-wsl-loading]'), 'loading notice is missing')
          assert.match(page.container.textContent, /正在加载 WSL 策略设置/)
          assert.equal(page.el('[data-standard-wsl-mode-select]'), null, 'controls must not render while loading')
          await domEnvironment.React.act(async () => {
            form.advance({ status: 'ready', writable: true, revision: 4 })
          })
          const select = page.el('[data-standard-wsl-mode-select]')
          const textarea = page.el('[data-standard-wsl-roots-input]')
          assert.ok(select && textarea, 'ready controls did not render after the snapshot became ready')
          assert.equal(select.disabled, false)
          assert.equal(textarea.disabled, false)
          assert.match(page.el('[data-standard-wsl-effective-mode]').textContent, /workspace-write/)
          assert.match(page.el('[data-standard-wsl-effective-roots]').textContent, /无/)
        })
      }

      // unavailable
      {
        const form = createFakeForm({ status: 'unavailable', writable: false })
        await withPage(form, {}, async page => {
          assert.ok(page.el('[data-standard-wsl-unavailable]'), 'unavailable notice is missing')
          assert.match(page.container.textContent, /当前部署未提供 WSL 策略设置/)
          assert.equal(page.el('[data-standard-wsl-mode-select]'), null)
          assert.equal(page.el('[data-standard-wsl-roots-input]'), null)
        })
      }

      // ready but read-only: all controls disabled with an explained reason
      {
        const form = createFakeForm({ status: 'ready', writable: false, revision: 4 })
        await withPage(form, {}, async page => {
          assert.ok(page.el('[data-standard-wsl-readonly]'), 'read-only notice is missing')
          assert.match(page.el('[data-standard-wsl-readonly]').textContent, /只读/)
          const select = page.el('[data-standard-wsl-mode-select]')
          const textarea = page.el('[data-standard-wsl-roots-input]')
          const save = page.el('[data-standard-wsl-roots-save]')
          const reset = page.el('[data-standard-wsl-roots-reset]')
          assert.equal(select.disabled, true)
          assert.equal(textarea.disabled, true)
          assert.equal(save.disabled, true)
          assert.equal(reset.disabled, true)
          assert.equal(page.el('[data-standard-wsl-roots-access]').getAttribute('data-standard-wsl-roots-access'), 'readonly')
          assert.match(page.el('[data-standard-wsl-roots-access]').textContent, /写入权限：只读/)
          assert.match(page.el('[data-standard-wsl-mode-source]').textContent, /预设或部署默认/)
        })
      }
    })

    suite.test('defaultMode select saves, unsets, reports Host/transport errors and disables during save', async () => {
      const form = createFakeForm({ status: 'ready', writable: true, revision: 3 })
      await withPage(form, {}, async page => {
        const select = page.el('[data-standard-wsl-mode-select]')
        assert.equal(select.value, '')
        assert.match(page.el('[data-standard-wsl-effective-mode]').textContent, /当前生效模式：workspace-write/)
        assert.match(page.el('[data-standard-wsl-mode-source]').textContent, /来源：预设或部署默认/)

        // Save an explicit user override.
        await changeMode(page, 'read-only')
        await waitFor(page, () => page.el('[data-standard-wsl-mode-notice="success"]'), 'mode save success')
        assert.deepEqual(form._state.calls.at(-1), { op: 'set', field: 'defaultMode', value: 'read-only' })
        assert.equal(form.getSnapshot().user.defaultMode, 'read-only')
        assert.equal(select.value, 'read-only')
        assert.match(page.el('[data-standard-wsl-effective-mode]').textContent, /当前生效模式：read-only/)
        assert.match(page.el('[data-standard-wsl-mode-source]').textContent, /来源：用户覆盖/)
        assert.match(page.el('[data-standard-wsl-mode-notice="success"]').textContent, /默认模式已保存/)

        // Host rejects the write: error is shown and the controlled select reverts.
        form.rejectNextFalse()
        await changeMode(page, 'danger-full-access')
        await waitFor(page, () => page.el('[data-standard-wsl-mode-notice="error"]'), 'mode Host rejection')
        assert.match(page.el('[data-standard-wsl-mode-notice="error"]').textContent, /Host 拒绝了默认模式更改/)
        assert.equal(select.value, 'read-only')
        assert.equal(form.getSnapshot().value.defaultMode, 'read-only')
        assert.deepEqual(form._state.calls.at(-1), { op: 'set', field: 'defaultMode', value: 'danger-full-access' })

        // Transport failure: readable detail, no changed value.
        form.failNextWith(new Error('transport closed'))
        await changeMode(page, 'workspace-write')
        await waitFor(page, () => page.el('[data-standard-wsl-mode-notice="error"]'), 'mode transport failure')
        assert.match(page.el('[data-standard-wsl-mode-notice="error"]').textContent, /保存失败：transport closed/)
        assert.equal(select.value, 'read-only')
        assert.equal(form.getSnapshot().value.defaultMode, 'read-only')

        // While a write is in flight all controls are disabled and the pending value is shown.
        const release = form.holdNext()
        await changeMode(page, 'danger-full-access')
        assert.equal(select.disabled, true)
        assert.equal(page.el('[data-standard-wsl-roots-input]').disabled, true)
        assert.equal(page.el('[data-standard-wsl-roots-save]').disabled, true)
        assert.match(page.el('[data-standard-wsl-mode-saving]').textContent, /正在保存默认模式/)
        assert.equal(select.value, 'danger-full-access')
        await domEnvironment.React.act(async () => {
          release()
          await new Promise(resolve => setTimeout(resolve, 0))
        })
        await waitFor(page, () => page.el('[data-standard-wsl-mode-notice="success"]'), 'mode save after hold')
        assert.equal(select.disabled, false)
        assert.equal(select.value, 'danger-full-access')
        assert.equal(form.getSnapshot().value.defaultMode, 'danger-full-access')

        // Unset restores the preset default.
        await changeMode(page, '')
        await waitFor(page, () => {
          const notice = page.el('[data-standard-wsl-mode-notice="success"]')
          return notice && /已恢复为预设默认模式|默认模式已保存/.test(notice.textContent)
        }, 'mode unset success')
        await waitFor(page, () => page.el('[data-standard-wsl-mode-select]').value === '', 'mode select unset value')
        assert.deepEqual(form._state.calls.at(-1), { op: 'unset', field: 'defaultMode' })
        assert.equal(form.getSnapshot().value.defaultMode, 'workspace-write')
        assert.equal(form.getSnapshot().user, undefined)
        assert.match(page.el('[data-standard-wsl-effective-mode]').textContent, /当前生效模式：workspace-write/)
        assert.match(page.el('[data-standard-wsl-mode-source]').textContent, /来源：预设或部署默认/)
      })
    })

    suite.test('windowsWritableRoots parses non-empty lines, saves, validates, reports errors and unsets', async () => {
      const form = createFakeForm({ status: 'ready', writable: true, revision: 3 })
      await withPage(form, {}, async page => {
        const textarea = () => page.el('[data-standard-wsl-roots-input]')
        const notice = () => page.el('[data-standard-wsl-roots-notice]')
        assert.equal(textarea().value, '')
        assert.match(page.el('[data-standard-wsl-effective-roots]').textContent, /^无$/)

        // Trim, drop empty lines, and send only the path strings.
        await inputRoots(page, '  /home/me/work  \n\nC:\\Users\\me\\data\n\n')
        assert.equal(textarea().value, '  /home/me/work  \n\nC:\\Users\\me\\data\n\n')
        await click(page, '[data-standard-wsl-roots-save]')
        await waitFor(page, () => page.el('[data-standard-wsl-roots-notice="success"]'), 'roots save success')
        assert.deepEqual(form._state.calls.at(-1), {
          op: 'set',
          field: 'windowsWritableRoots',
          value: ['/home/me/work', 'C:\\Users\\me\\data'],
        })
        assert.deepEqual(form.getSnapshot().value.windowsWritableRoots, ['/home/me/work', 'C:\\Users\\me\\data'])
        assert.equal(textarea().value, '/home/me/work\nC:\\Users\\me\\data')
        assert.deepEqual(page.els('[data-standard-wsl-effective-roots] li').map(node => node.textContent), ['/home/me/work', 'C:\\Users\\me\\data'])
        assert.match(page.el('[data-standard-wsl-roots-field]').textContent, /当前生效目录（2 个）/)
        assert.match(page.el('[data-standard-wsl-roots-access]').textContent, /写入权限：可写/)
        assert.match(page.el('[data-standard-wsl-roots-access]').textContent, /来源：用户覆盖/)
        assert.match(notice().textContent, /可写目录已保存/)

        // A relative line blocks the write and identifies the offending line.
        const callsBeforeInvalid = form._state.calls.length
        await inputRoots(page, 'relative\\path\n/home/ok')
        await click(page, '[data-standard-wsl-roots-save]')
        await waitFor(page, () => page.el('[data-standard-wsl-roots-notice="error"]'), 'invalid roots error')
        assert.equal(form._state.calls.length, callsBeforeInvalid, 'an invalid draft must not call set/unset')
        assert.match(page.el('[data-standard-wsl-roots-notice="error"]').textContent, /第 1 行不是绝对路径：relative\\path/)
        assert.match(page.el('[data-standard-wsl-roots-notice="error"]').textContent, /请使用绝对路径/)
        assert.deepEqual(form.getSnapshot().value.windowsWritableRoots, ['/home/me/work', 'C:\\Users\\me\\data'])

        // Host refusal keeps the draft and reports the refusal.
        await inputRoots(page, '/home/me/other')
        form.rejectNextFalse()
        await click(page, '[data-standard-wsl-roots-save]')
        await waitFor(page, () => {
          const node = page.el('[data-standard-wsl-roots-notice="error"]')
          return node && /Host 拒绝了可写目录更改/.test(node.textContent)
        }, 'roots Host rejection')
        assert.equal(textarea().value, '/home/me/other')
        assert.deepEqual(form.getSnapshot().value.windowsWritableRoots, ['/home/me/work', 'C:\\Users\\me\\data'])

        // Transport failure includes the readable error detail.
        form.failNextWith(new Error('socket lost'))
        await click(page, '[data-standard-wsl-roots-save]')
        await waitFor(page, () => {
          const node = page.el('[data-standard-wsl-roots-notice="error"]')
          return node && /保存失败：socket lost/.test(node.textContent)
        }, 'roots transport failure')

        // Saving state disables the textarea and buttons; accepting then completes.
        const release = form.holdNext()
        await click(page, '[data-standard-wsl-roots-save]')
        await waitFor(page, () => page.el('[data-standard-wsl-roots-saving]'), 'roots saving state')
        assert.equal(textarea().disabled, true)
        assert.equal(page.el('[data-standard-wsl-roots-save]').disabled, true)
        assert.equal(page.el('[data-standard-wsl-roots-reset]').disabled, true)
        assert.match(page.el('[data-standard-wsl-roots-saving]').textContent, /保存中/)
        await domEnvironment.React.act(async () => {
          release()
          await new Promise(resolve => setTimeout(resolve, 0))
        })
        await waitFor(page, () => page.el('[data-standard-wsl-roots-notice="success"]'), 'roots save after hold')
        assert.equal(textarea().disabled, false)
        assert.deepEqual(form.getSnapshot().value.windowsWritableRoots, ['/home/me/other'])
        assert.equal(textarea().value, '/home/me/other')

        // Empty / whitespace-only input clears the override.
        await inputRoots(page, '  \n\n ')
        await click(page, '[data-standard-wsl-roots-save]')
        await waitFor(page, () => {
          const node = page.el('[data-standard-wsl-roots-notice="success"]')
          return node && /可写目录已清空/.test(node.textContent)
        }, 'roots unset success')
        assert.deepEqual(form._state.calls.at(-1), { op: 'unset', field: 'windowsWritableRoots' })
        assert.deepEqual(form.getSnapshot().value.windowsWritableRoots, [])
        assert.equal(form.getSnapshot().user, undefined)
        assert.equal(textarea().value, '')
        assert.match(page.el('[data-standard-wsl-effective-roots]').textContent, /^无$/)
      })
    })

    suite.test('a dirty roots draft is blocked after an external revision change until reset', async () => {
      const form = createFakeForm({ status: 'ready', writable: true, revision: 3 })
      await withPage(form, {}, async page => {
        const textarea = () => page.el('[data-standard-wsl-roots-input]')
        await inputRoots(page, '/home/me/draft')
        assert.equal(textarea().value, '/home/me/draft')

        // Another editor changes the same namespace while this draft is dirty.
        await domEnvironment.React.act(async () => {
          form.externalSet('windowsWritableRoots', ['C:\\external\\root'])
        })
        assert.ok(page.el('[data-standard-wsl-roots-conflict]'), 'revision conflict notice is missing')
        assert.match(page.el('[data-standard-wsl-roots-conflict]').textContent, /设置已在其他地方更新/)
        assert.equal(textarea().value, '/home/me/draft', 'a dirty draft must not be overwritten by the external change')
        assert.match(page.el('[data-standard-wsl-effective-roots]').textContent, /C:\\external\\root/)
        assert.equal(page.el('[data-standard-wsl-roots-save]').disabled, true, 'save must be blocked while the draft is stale')
        assert.equal(page.el('[data-standard-wsl-roots-reset]').disabled, false)
        assert.equal(form._state.calls.length, 0, 'no write may occur while the draft is stale')
        await click(page, '[data-standard-wsl-roots-save]')
        await flush(page)
        assert.equal(form._state.calls.length, 0, 'clicking the disabled save button must not write')

        // Reset loads the current effective values and revision.
        await click(page, '[data-standard-wsl-roots-reset]')
        assert.equal(page.el('[data-standard-wsl-roots-conflict]'), null)
        assert.equal(textarea().value, 'C:\\external\\root')
        assert.equal(page.el('[data-standard-wsl-roots-save]').disabled, false)
        assert.equal(page.el('[data-standard-wsl-roots-reset]').disabled, true)

        await inputRoots(page, '/home/me/final')
        await click(page, '[data-standard-wsl-roots-save]')
        await waitFor(page, () => page.el('[data-standard-wsl-roots-notice="success"]'), 'roots save after reset')
        assert.deepEqual(form._state.calls.at(-1), { op: 'set', field: 'windowsWritableRoots', value: ['/home/me/final'] })
        assert.deepEqual(form.getSnapshot().value.windowsWritableRoots, ['/home/me/final'])
        assert.equal(form.getSnapshot().revision, 5)
      })
    })

    suite.test('settings copy is Chinese/English, is used by the library fallback, and other locales fall back to English', async () => {
      const form = createFakeForm({ status: 'ready', writable: true, revision: 3 })
      await withPage(form, {}, async page => {
        const expectedZh = [
          'WSL 策略设置', '默认文件访问模式', '使用预设默认（未设置）',
          '额外的可写 Windows 目录', '保存目录', '恢复为当前生效值',
        ]
        for (const text of expectedZh) {
          assert.match(page.container.textContent, new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `missing Chinese copy: ${text}`)
        }
        assert.match(page.el('[data-standard-wsl-mode-select]').textContent, /workspace-write — 仅工作区可写/)
        assert.match(page.el('[data-standard-wsl-mode-select]').textContent, /danger-full-access — 完全访问/)

        // Switch the t seat to English, as the slot renderer does.
        await page.rerender({ view: 'page', t: page.tEn })
        for (const text of ['WSL policy settings', 'Default file access mode', 'Use preset default (unset)', 'Additional writable Windows roots', 'Save roots', 'Reset draft to effective values']) {
          assert.match(page.container.textContent, new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `missing English copy: ${text}`)
        }
        assert.doesNotMatch(page.el('[data-standard-wsl-mode-select]').textContent, /仅工作区可写/)

        // Without a t prop the component uses ctx.locale.bind('dsh-standard-wsl');
        // an unsupported active locale falls through the en dictionary.
        page.fake.setLanguage('ja')
        await page.rerender({ view: 'page' })
        assert.match(page.container.textContent, /WSL policy settings/)
        assert.match(page.container.textContent, /Default file access mode/)
        assert.doesNotMatch(page.container.textContent, /WSL 策略设置/)

        // The row page may ask for the short summary before the full page.
        await page.rerender({ view: 'summary', t: page.tZh })
        assert.match(page.container.textContent, /WSL 策略设置与额外可写目录/)
        assert.equal(page.el('[data-standard-wsl-mode-select]'), null, 'summary view must not render the form')
      })
    })

    suite.test('settings page drives the real rc.2 ConfigForms service end to end', async () => {
      const { ctx, host, form } = createRealConfigFormsContext()
      try {
        await waitForForm(form, snapshot => snapshot.status === 'ready', 'real ConfigForms ready')
        await withPage(form, {}, async page => {
          const select = page.el('[data-standard-wsl-mode-select]')
          assert.equal(select.value, '')
          assert.match(page.el('[data-standard-wsl-effective-mode]').textContent, /当前生效模式：workspace-write/)

          await changeMode(page, 'read-only')
          await waitFor(page, () => page.el('[data-standard-wsl-mode-notice="success"]'), 'real mode save')
          assert.equal(form.getSnapshot().value.defaultMode, 'read-only')
          assert.deepEqual(form.getSnapshot().user, { defaultMode: 'read-only' })
          assert.equal(form.getSnapshot().revision, 8)
          assert.equal(select.value, 'read-only')
          assert.equal(host.mutations.at(-1).expectedRevision, 7)
          assert.deepEqual(host.mutations.at(-1).ops, [{ op: 'set', path: ['defaultMode'], value: 'read-only' }])

          await inputRoots(page, '  /home/u/work  \nC:\\Users\\u\\data\n')
          await click(page, '[data-standard-wsl-roots-save]')
          await waitFor(page, () => page.el('[data-standard-wsl-roots-notice="success"]'), 'real roots save')
          assert.deepEqual(form.getSnapshot().value.windowsWritableRoots, ['/home/u/work', 'C:\\Users\\u\\data'])
          assert.deepEqual(form.getSnapshot().user, { defaultMode: 'read-only', windowsWritableRoots: ['/home/u/work', 'C:\\Users\\u\\data'] })
          assert.equal(form.getSnapshot().revision, 9)
          assert.equal(host.revision, 9)
          assert.equal(host.mutations.at(-1).expectedRevision, 8)
          assert.deepEqual(host.mutations.at(-1).ops, [
            { op: 'set', path: ['windowsWritableRoots'], value: ['/home/u/work', 'C:\\Users\\u\\data'] },
          ])
          assert.equal(page.el('[data-standard-wsl-roots-input]').value, '/home/u/work\nC:\\Users\\u\\data')
          assert.deepEqual(page.els('[data-standard-wsl-effective-roots] li').map(node => node.textContent), ['/home/u/work', 'C:\\Users\\u\\data'])

          // Clear both overrides through the real form and check the UI returns
          // to the effective preset defaults.
          await changeMode(page, '')
          await waitFor(page, () => page.el('[data-standard-wsl-mode-select]').value === '', 'real mode unset')
          await waitFor(page, () => page.el('[data-standard-wsl-mode-source]').getAttribute('data-standard-wsl-mode-source') === 'default', 'real mode source default')
          assert.equal(form.getSnapshot().revision, 10)
          assert.equal(form.getSnapshot().value.defaultMode, 'workspace-write')

          await inputRoots(page, '')
          await click(page, '[data-standard-wsl-roots-save]')
          await waitFor(page, () => page.el('[data-standard-wsl-roots-notice="success"]'), 'real roots unset')
          assert.equal(form.getSnapshot().revision, 11)
          assert.deepEqual(form.getSnapshot().value.windowsWritableRoots, [])
          assert.equal(form.getSnapshot().user, undefined)
          assert.deepEqual(host.mutations.at(-1).ops, [{ op: 'unset', path: ['windowsWritableRoots'] }])
          assert.equal(host.mutations.at(-1).expectedRevision, 10)
          assert.match(page.el('[data-standard-wsl-effective-roots]').textContent, /^无$/)
        })
      } finally {
        await ctx.fiber.dispose()
      }
    })

    await suite.run()
  } finally {
    if (domEnvironment) domEnvironment.cleanup()
  }
})().catch(error => {
  console.error(error)
  process.exit(1)
})
