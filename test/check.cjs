'use strict'

// Static migration checks for dsh-standard-wsl-roy on DSH 0.4.0-rc.1.
// Validates package metadata, the preset patch structure and YAML, every row's
// installed package + Config schema, parity with the shipped standard preset,
// removed-package references, and the compatibility documentation.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const {
  createSuite, ensureElectron, evaluateExpression, installRoot, interpolate, parsePatch, pathToFileURL, walkRows,
} = require('./support.cjs')

ensureElectron()

const WORK = path.resolve(__dirname, '..')
const suite = createSuite('dsh-standard-wsl-roy static checks')

const install = installRoot()
const requireFromInstall = createRequire(path.join(install.root, 'package.json'))
const pkg = JSON.parse(fs.readFileSync(path.join(WORK, 'package.json'), 'utf8'))
const patchFile = path.join(WORK, 'cordis.patch.yml')
const patch = parsePatch(patchFile, install.root)
const packageDirUrl = pathToFileURL(path.join(WORK, '')).href
const expressionContext = { baseUrl: packageDirUrl }
const rows = []
walkRows(patch[0].insert.find(row => row.id === 'preset-wsl-standard').config.plugins,
  (row, parent) => rows.push({ row, parent }))
const byId = new Map(rows.map(entry => [entry.row.id, entry.row]))
const rowOf = id => byId.get(id)

// The installed standard preset is the 0.4.0 baseline this migration follows.
const standardFile = path.join(path.dirname(install.root), 'dsh-web-app', 'presets', 'standard.patch.yml')
const standardPatch = parsePatch(standardFile, install.root)
const standardPreset = standardPatch[0].insert.find(row => row.id === 'preset-standard')
const standardRows = []
walkRows(standardPreset.config.plugins, row => standardRows.push(row))
const standardById = new Map(standardRows.map(row => [row.id, row]))

suite.test('installed DSH is the 0.4.0-rc.1 target', () => {
  assert.equal(install.version, '0.4.0-rc.1', `installed DSH version is ${install.version}`)
})

suite.test('package metadata targets 0.4.0-rc.1 at version 2.3.1', () => {
  assert.equal(pkg.name, 'dsh-standard-wsl-roy')
  assert.equal(pkg.version, '2.3.1')
  assert.equal(pkg.engines.dsh, '^0.4.0-rc.1')
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh'], '^0.4.0-rc.1')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.type, 'module')
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('cordis.patch.yml'))
})

suite.test('all package export targets exist and legacy exports are preserved', () => {
  const legacy = ['./legacy-shell', './legacy-fs', './legacy-harness', './future-session-default', './subagent-control', './settings', './host-transport', './shell', './fs', './harness', './subprocess', './icon', './locale/*.json', './native/*']
  for (const key of legacy) assert.ok(Object.hasOwn(pkg.exports, key), `missing export ${key}`)
  for (const [key, target] of Object.entries(pkg.exports)) {
    if (target.includes('*')) continue
    assert.ok(fs.existsSync(path.join(WORK, target)), `export ${key} target missing: ${target}`)
  }
  assert.ok(fs.existsSync(path.join(WORK, 'native-ubuntu-r1', 'wsl-native-bash-tool.js')))
  assert.ok(fs.existsSync(path.join(WORK, 'native-ubuntu-r1', 'wsl-native-search.js')))
})

suite.test('top-level rows and stable ids are preserved', () => {
  const insert = patch[0].insert
  assert.equal(patch.length, 1)
  const transport = insert.find(row => row.id === 'wsl-host-transport')
  const settings = insert.find(row => row.id === 'wsl-policy-settings')
  const preset = insert.find(row => row.id === 'preset-wsl-standard')
  assert.equal(transport.name, 'dsh-standard-wsl-roy/host-transport')
  assert.equal(settings.name, 'dsh-standard-wsl-roy/native/settings')
  assert.equal(preset.name, '@deepseek-ai/dsh-agent-preset')
  assert.equal(preset.config.id, 'standard-wsl')
  assert.equal(preset.config.order, 5)
  assert.equal(preset.config.name, 'Standard mode (WSL native)')
  for (const id of ['wsl-native-policy', 'wsl-native-boundary', 'wsl-native-subprocess', 'wsl-bash', 'wsl-filesystem', 'wsl-native-startup', 'workspace-dependencies', 'tool-bash', 'tool-fs', 'tool-fs-search']) {
    assert.ok(rowOf(id), `missing preserved preset row ${id}`)
  }
})

suite.test('workflow/Ralph rows and engine isolation are removed', () => {
  const preset = patch[0].insert.find(row => row.id === 'preset-wsl-standard')
  for (const id of ['workflow-ptc', 'tool-workflow', 'tool-ralph', 'delegation']) {
    assert.equal(rowOf(id), undefined, `obsolete row ${id} still present`)
  }
  const serialized = JSON.stringify(preset.config.plugins)
  assert.ok(!/workflow|ralph/i.test(serialized), 'workflow/Ralph reference remains in the preset rows')
  assert.ok(!Object.hasOwn(rowOf('wsl-native-execution').isolate, 'workflowEngine'))
  assert.deepEqual(Object.keys(rowOf('wsl-native-execution').isolate).sort(), ['fs', 'sandboxPolicy', 'shell', 'subprocess'])
})

suite.test('bash row is the stock 0.4.0 consumer of ctx.shell', () => {
  const bash = rowOf('tool-bash')
  assert.equal(bash.name, '@deepseek-ai/dsh-tool-bash')
  assert.equal(bash.config, undefined)
  assert.equal(bash.disabled, undefined)
  // kept inside the isolated group with the WSL shell executor
  const group = rows.find(entry => entry.row.id === 'tool-bash').parent
  assert.equal(group.id, 'wsl-native-execution')
})

suite.test('search row remains WSL-native and fs row keeps apply_patch', () => {
  assert.equal(rowOf('tool-fs-search').name, 'dsh-standard-wsl-roy/native/search')
  assert.deepEqual(rowOf('tool-fs-search').config, { sampleOverCapGlobResults: false })
  assert.equal(rowOf('tool-fs').name, '@deepseek-ai/dsh-tool-fs')
  assert.equal(rowOf('tool-fs').config.applyPatch, true)
})

suite.test('delegation rows follow the 0.4.0 standard preset', () => {
  const control = rowOf('tool-subagent-control')
  assert.equal(control.name, '@deepseek-ai/dsh-tool-subagent-control')
  assert.equal(control.config.interrupt, false)
  const spawn = rowOf('tool-subagent')
  assert.equal(spawn.config.provider, 'spawn')
  assert.equal(spawn.config.modelSelection, true)
  assert.equal(spawn.config.modelDiscovery, true)
  const fork = rowOf('tool-subagent-fork')
  assert.equal(fork.config.provider, 'fork')
  assert.equal(rowOf('tool-subagent-codex'), undefined)
  assert.equal(rowOf('tool-subagent-claude-code'), undefined)
})

suite.test('added 0.4.0 parity rows and intentional divergences', () => {
  assert.equal(rowOf('progress-updates').name, '@deepseek-ai/dsh-progress-updates')
  assert.equal(rowOf('tool-cordis').name, '@deepseek-ai/dsh-tool-cordis')
  assert.equal(rowOf('tool-document'), undefined, 'tool-document must stay unmounted (Windows office-kit)')
  assert.equal(rowOf('tool-pwsh'), undefined, 'WSL preset must not mount the Windows pwsh tool')
})

suite.test('every row name is an installed package or a bundle export, and every Config accepts its row', async () => {
  const resolveBundleExport = name => {
    const sub = '.' + name.slice('dsh-standard-wsl-roy'.length)
    for (const [key, target] of Object.entries(pkg.exports)) {
      if (key.endsWith('/*')) {
        const prefix = key.slice(0, -1)
        if (sub.startsWith(prefix)) return target.replace('*', sub.slice(prefix.length))
      } else if (key === sub) return target
    }
    return undefined
  }
  for (const { row } of rows) {
    if (row.name === 'cordis:group') continue
    let resolved
    if (row.name.startsWith('dsh-standard-wsl-roy/')) {
      const target = resolveBundleExport(row.name)
      assert.ok(target, `bundle export not found for ${row.name}`)
      resolved = path.join(WORK, target)
      assert.ok(fs.existsSync(resolved), `bundle module missing for ${row.name}: ${resolved}`)
      const mod = await import(pathToFileURL(resolved).href)
      if (row.disabled === true || row.id === 'host-transport') continue
      const input = interpolate(row.config ?? {}, expressionContext)
      const schema = mod.Config ?? mod.default?.Config
      if (typeof schema === 'function') schema(input)
      continue
    }
    resolved = requireFromInstall.resolve(row.name)
    const mod = await import(pathToFileURL(resolved).href)
    if (row.disabled === true || row.group === true) continue
    const input = interpolate(row.config ?? {}, expressionContext)
    const schema = mod.Config ?? mod.default?.Config
    if (typeof schema === 'function') {
      const parsed = schema(input)
      assert.ok(parsed !== null && parsed !== undefined, `${row.id}: Config returned nothing`)
    } else if (typeof mod.resolveConfig === 'function') {
      // plan-mode exports resolveConfig instead of a schemastery Config.
      mod.resolveConfig(input)
    } else if (row.id === 'plan-mode') {
      assert.fail('plan-mode resolveConfig export missing')
    }
  }
})

suite.test('skill-filesystem customSkillDirs resolves the installed bundled skills', () => {
  const input = interpolate(rowOf('skill-filesystem').config, expressionContext)
  assert.ok(Array.isArray(input.customSkillDirs) && input.customSkillDirs.length === 1)
  const dir = input.customSkillDirs[0]
  assert.equal(typeof dir, 'string')
  assert.ok(fs.existsSync(dir), `skills directory does not exist: ${dir}`)
  assert.ok(fs.existsSync(path.join(dir, 'dsh-doc')), 'dsh-doc skill missing')
  assert.ok(fs.existsSync(path.join(dir, 'dsh-upgrade-plugin')), 'dsh-upgrade-plugin skill missing')
})

suite.test('standard-preset parity: rows, plan text and compaction config', () => {
  const intentionalDivergence = new Set(['tool-pwsh', 'tool-fs-search', 'tool-document'])
  for (const standard of standardRows) {
    if (intentionalDivergence.has(standard.id)) continue
    const ours = rowOf(standard.id)
    assert.ok(ours, `standard row ${standard.id} (${standard.name}) is missing`)
    assert.equal(ours.name, standard.name, `row ${standard.id} name differs`)
  }
  assert.equal(rowOf('plan-mode').config.section.trim(), standardById.get('plan-mode').config.section.trim())
  for (const id of ['compaction-basic', 'command-compact', 'tool-result-pruner']) {
    assert.equal(rowOf(id).name, standardById.get(id).name)
  }
  assert.deepEqual(rowOf('tool-result-pruner').config, standardById.get('tool-result-pruner').config)
  assert.equal(rowOf('plan-mode').name, standardById.get('plan-mode').name)
})

suite.test('no removed DSH packages are referenced by code or the patch', () => {
  const forbidden = [
    '@deepseek-ai/dsh-workflow-ptc', '@deepseek-ai/dsh-tool-workflow', '@deepseek-ai/dsh-tool-ralph',
    '@deepseek-ai/dsh-workflow', '@deepseek-ai/dsh-experimental-ralph-bundle', '@deepseek-ai/dsh-client-ui-workflow-run',
    '@deepseek-ai/dsh-client-ui-settings-plugins', '@deepseek-ai/dsh-agent-tool-presentation',
    '@deepseek-ai/dsh-tool-executor-native', '@deepseek-ai/dsh-tool-executor-ptc', '@deepseek-ai/dsh-tool-office',
  ]
  const patchText = JSON.stringify(patch)
  for (const name of forbidden) assert.ok(!patchText.includes(name), `patch still references ${name}`)
  const files = fs.readdirSync(WORK).filter(name => name.endsWith('.js'))
  for (const name of fs.readdirSync(path.join(WORK, 'native-ubuntu-r1')).filter(name => name.endsWith('.js'))) {
    files.push(path.join('native-ubuntu-r1', name))
  }
  for (const file of files) {
    const text = fs.readFileSync(path.join(WORK, file), 'utf8')
    for (const name of forbidden) assert.ok(!text.includes(name), `${file} still references ${name}`)
  }
})

suite.test('compatibility documentation names this release and the 0.4.0-rc.1 range', () => {
  const readme = fs.readFileSync(path.join(WORK, 'README.md'), 'utf8')
  const migration = fs.readFileSync(path.join(WORK, 'MIGRATION.md'), 'utf8')
  assert.ok(readme.split(/\r?\n/)[0].endsWith(pkg.version))
  assert.match(readme, /0\.4\.0-rc\.1/)
  assert.ok(migration.split(/\r?\n/)[0].endsWith(pkg.version))
  assert.match(migration, /0\.4\.0-rc\.1/)
  for (const [label, text] of [['README', readme], ['MIGRATION', migration]]) {
    assert.ok(!text.includes('>=0.2.1-rc.3 <0.2.3-0'), `${label} still advertises the old engines range`)
    assert.ok(!text.includes('dsh-standard-wsl-roy-2.2.3.tgz'), `${label} still names the 2.2.3 archive`)
  }
})

suite.run().then(failures => { if (failures === 0) console.log('All static checks passed.') })
