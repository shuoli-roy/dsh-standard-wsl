'use strict'

// Static checks for dsh-standard-wsl 2.4.0 on DSH 0.4.0-rc.2.
// Validates package metadata, the preset patch structure and YAML, every row's
// installed package + Config schema, parity with the shipped standard preset,
// the browser client manifest and embedded updater helper, removed-package
// references, and the compatibility documentation.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const {
  createSuite, ensureElectron, evaluateExpression, installRoot, interpolate, parsePatch, pathToFileURL, walkRows,
} = require('./support.cjs')

ensureElectron()

const WORK = path.resolve(__dirname, '..')
const suite = createSuite('dsh-standard-wsl static checks')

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

suite.test('installed DSH is the 0.4.0-rc.2 target', () => {
  assert.equal(install.version, '0.4.0-rc.2', `installed DSH version is ${install.version}`)
})

suite.test('package metadata declares ^0.4.0-rc.1 and targets 0.4.0-rc.2 at version 2.4.0', () => {
  assert.equal(pkg.name, 'dsh-standard-wsl')
  assert.equal(pkg.version, '2.4.0')
  assert.equal(pkg.author, 'shuoli-roy')
  assert.equal(pkg.repository, 'https://github.com/shuoli-roy/dsh-standard-wsl.git')
  assert.ok(!/roy/i.test(pkg.description), 'description must not carry the old -roy package identity')
  assert.match(pkg.description, /0\.4\.0-rc\.2/)
  assert.equal(pkg.engines.dsh, '^0.4.0-rc.1')
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh'], '^0.4.0-rc.1')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.type, 'module')
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('cordis.patch.yml'))
})

suite.test('browser client manifest exports ./client and declares the rc.2 client packages', () => {
  assert.equal(pkg.exports['./client'], './client.js')
  for (const file of ['client.js', 'github-updater.js']) {
    assert.ok(fs.existsSync(path.join(WORK, file)), `${file} is missing`)
    assert.ok(pkg.files.includes(file), `${file} is not in package.json files`)
  }
  assert.ok(pkg.files.includes('docs/DETAIL*.md'), 'docs/DETAIL*.md is not in package.json files')
  assert.equal(pkg.dsh.client?.platform, 'web')
  const required = [
    '@deepseek-ai/dsh-api-remotes',
    '@deepseek-ai/dsh-client-ui-plugin-manager',
    '@deepseek-ai/dsh-client-ui-settings',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-slots',
  ]
  for (const name of required) {
    assert.ok(pkg.dsh.client.inject.includes(name), `dsh.client.inject is missing ${name}`)
    const installed = path.join(path.dirname(install.root), name.slice('@deepseek-ai/'.length))
    assert.ok(fs.existsSync(path.join(installed, 'package.json')), `${name} is not installed in the rc.2 runtime`)
  }
  const client = fs.readFileSync(path.join(WORK, 'client.js'), 'utf8')
  assert.match(client, /window\.__ModuleLoader__\.load\(\{/)
  assert.match(client, /id:\s*'dsh-standard-wsl'/)
  assert.match(client, /factory\(require\)/)
  assert.match(client, /const React = require\('react'\)/)
  assert.match(client, /module\.exports = \{ inject: \['slots', 'locale'\], apply \}/)
  assert.doesNotMatch(client, /inject:\s*\['slots',\s*'locale',\s*'remote'\]/)
  assert.match(client, /createGithubUpdaterToolkit\(React\)\.installGithubUpdater\(ctx, React, \{/)
  assert.match(client, /packageName: 'dsh-standard-wsl'/)
  assert.match(client, /repo: 'dsh-standard-wsl'/)
  assert.match(client, /repos: \['dsh-standard-wsl-roy'\]/)
  assert.match(client, /ctx\.inject\(\['configForms', 'slots', 'locale'\]/)
  assert.match(client, /plugins\.bundle\.config/)
  assert.match(client, /plugins\.row\.config/)
  assert.match(client, /key: ROW_KEY|dsh-standard-wsl#wsl-policy-settings/)
  assert.match(client, /useSyncExternalStore\(/)
  assert.match(client, /form\.set\('defaultMode'|form\.unset\('defaultMode'/)
  assert.match(client, /form\.set\('windowsWritableRoots'|form\.unset\('windowsWritableRoots'/)
})

suite.test('client.js embeds the current github-updater.js helper verbatim (minus its ESM export)', () => {
  const helper = fs.readFileSync(path.join(WORK, 'github-updater.js'), 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/\n*export \{ createGithubUpdaterToolkit \};\s*$/, '\n')
    .trimEnd()
  const client = fs.readFileSync(path.join(WORK, 'client.js'), 'utf8').replace(/\r\n/g, '\n')
  const begin = '// >>> BEGIN inlined github-updater.js\n'
  const end = '    // <<< END inlined github-updater.js'
  const start = client.indexOf(begin)
  const finish = client.indexOf(end, start)
  assert.ok(start >= 0 && finish > start, 'inlined helper markers are missing or out of order')
  assert.equal(client.slice(start + begin.length, finish).trimEnd(), helper)
  assert.ok(helper.includes('Copyright (c) liguobao'), 'helper attribution comment must be preserved')
  assert.ok(client.slice(start, finish).includes('Copyright (c) liguobao'), 'inlined helper attribution comment must be preserved')
})

suite.test('all package export targets exist and legacy exports are preserved', () => {
  const legacy = ['./client', './legacy-shell', './legacy-fs', './legacy-harness', './future-session-default', './subagent-control', './settings', './host-transport', './shell', './fs', './harness', './subprocess', './icon', './locale/*.json', './native/*']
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
  const bundleRow = insert.find(row => row.id === 'wsl-standard')
  const transport = insert.find(row => row.id === 'wsl-host-transport')
  const settings = insert.find(row => row.id === 'wsl-policy-settings')
  const preset = insert.find(row => row.id === 'preset-wsl-standard')
  // DSH's client-modules scan discovers a bundle's browser half only from a
  // root package-specifier Loader row (not from subpath rows).
  assert.equal(bundleRow.name, 'dsh-standard-wsl')
  assert.equal(bundleRow.disabled, undefined)
  assert.equal(transport.name, 'dsh-standard-wsl/host-transport')
  assert.equal(settings.name, 'dsh-standard-wsl/native/settings')
  assert.equal(preset.name, '@deepseek-ai/dsh-agent-preset')
  assert.equal(preset.config.id, 'standard-wsl')
  assert.equal(preset.config.order, 5)
  assert.equal(preset.config.name, 'Standard mode (WSL native)')
  for (const row of insert) {
    if (typeof row.name === 'string' && row.name.startsWith('dsh-standard-wsl-roy/')) {
      assert.fail(`top-level row ${row.id} still names the old package: ${row.name}`)
    }
  }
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
  assert.equal(rowOf('tool-fs-search').name, 'dsh-standard-wsl/native/search')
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
    const sub = '.' + name.slice('dsh-standard-wsl'.length)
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
      assert.fail(`preset row ${row.id} still names the old package: ${row.name}`)
    }
    if (row.name.startsWith('dsh-standard-wsl/')) {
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

suite.test('compatibility documentation names this release and the verified 0.4.0-rc.2 target', () => {
  const readme = fs.readFileSync(path.join(WORK, 'README.md'), 'utf8')
  const migration = fs.readFileSync(path.join(WORK, 'MIGRATION.md'), 'utf8')
  assert.ok(readme.split(/\r?\n/)[0].endsWith(pkg.version))
  assert.match(readme, /0\.4\.0-rc\.2/)
  assert.ok(migration.split(/\r?\n/)[0].endsWith(pkg.version))
  assert.match(migration, /0\.4\.0-rc\.2/)
  assert.match(readme, /dsh-standard-wsl/)
  assert.match(readme, /github\.com\/shuoli-roy\/dsh-standard-wsl/)
  assert.match(migration, /dsh-standard-wsl/)
  assert.match(readme, /dsh-standard-wsl-2\.4\.0\.tgz/)
  assert.match(migration, /dsh-standard-wsl-2\.4\.0\.tgz/)
  for (const [label, text] of [['README', readme], ['MIGRATION', migration]]) {
    assert.ok(!text.includes('>=0.2.1-rc.3 <0.2.3-0'), `${label} still advertises the old engines range`)
    assert.ok(!text.includes('dsh-standard-wsl-roy-2.2.3.tgz'), `${label} still names the 2.2.3 archive`)
  }
})

suite.test('no current module path still uses the old package prefix', () => {
  const files = fs.readdirSync(WORK).filter(name => name.endsWith('.js') && name !== 'client.js' && name !== 'github-updater.js')
  for (const name of fs.readdirSync(path.join(WORK, 'native-ubuntu-r1')).filter(name => name.endsWith('.js'))) {
    files.push(path.join('native-ubuntu-r1', name))
  }
  for (const file of files) {
    const text = fs.readFileSync(path.join(WORK, file), 'utf8')
    assert.ok(!text.includes('dsh-standard-wsl-roy/'), `${file} still uses the old package module prefix`)
  }
  const patchText = fs.readFileSync(path.join(WORK, 'cordis.patch.yml'), 'utf8')
  assert.ok(!patchText.includes('dsh-standard-wsl-roy/'), 'cordis.patch.yml still uses the old package module prefix')
})

suite.run().then(failures => { if (failures === 0) console.log('All static checks passed.') })
