'use strict'

// Shared support for the WSL Standard 2.3.0 migration checks.
//
// The DSH 0.4.0 packages and YAML parser live inside the running Desktop
// installation (`app.asar`). Electron's patched `fs` can read that archive but a
// plain `node` from PATH cannot, so these scripts re-exec themselves with the
// installed Electron runtime in Node mode (`ELECTRON_RUN_AS_NODE=1`). Run them
// from the work tree with:
//
//   node test/check.cjs
//   node test/runtime-check.cjs
//
// Both spawn `$DSH_NODE_EXECUTABLE` automatically when one is available.

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')

function ensureElectron() {
  if (process.versions.electron !== undefined) return
  const executable = process.env.DSH_NODE_EXECUTABLE
  if (typeof executable !== 'string' || executable === '') {
    console.error(
      'This check needs the running DSH Electron runtime: set DSH_NODE_EXECUTABLE to the DSH Desktop executable ' +
      '(or run it with ELECTRON_RUN_AS_NODE=1).',
    )
    process.exit(2)
  }
  const result = spawnSync(executable, [process.argv[1], ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  process.exit(result.status ?? 1)
}

/** The installed `@deepseek-ai/dsh` package directory. */
function installRoot() {
  const fromEnv = process.env.DSH_INSTALL_DIR
  const candidate = typeof fromEnv === 'string' && fromEnv !== ''
    ? fromEnv
    : path.join(path.dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh')
  const manifest = path.join(candidate, 'package.json')
  if (!fs.existsSync(manifest)) {
    throw new Error(`Cannot locate the installed DSH package at ${candidate}; set DSH_INSTALL_DIR`)
  }
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  if (pkg.name !== '@deepseek-ai/dsh') throw new Error(`Unexpected package at ${candidate}: ${pkg.name}`)
  return { root: candidate, version: pkg.version }
}

/** Load the `js-yaml` instance shipped with the running installation. */
function loadYaml(install) {
  const require = createRequire(path.join(install, 'package.json'))
  const yaml = require('js-yaml')
  const jsType = new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    resolve: data => typeof data === 'string',
    construct: data => ({ __jsExpr: data }),
  })
  return { yaml, schema: yaml.DEFAULT_SCHEMA.extend([jsType]) }
}

/** Parse a patch file, preserving `!!js` expressions as `{ __jsExpr }` nodes. */
function parsePatch(file, install) {
  const { yaml, schema } = loadYaml(install)
  return yaml.load(fs.readFileSync(file, 'utf8'), { schema, filename: file })
}

/** Walk a Cordis entry list, visiting nested `cordis:group` children. */
function walkRows(rows, visit, parent = undefined) {
  for (const row of rows ?? []) {
    visit(row, parent)
    if (row && row.group === true && Array.isArray(row.config)) walkRows(row.config, visit, row)
  }
}

/** Evaluate one `!!js` expression the way the Cordis loader does (`with (ctx)` scope). */
function evaluateExpression(expr, context) {
  const evaluate = new Function('ctx', 'expr', 'with (ctx) { return eval(expr) }')
  return evaluate(context, expr)
}

/** Recursively replace `{ __jsExpr }` nodes with evaluated values. */
function interpolate(value, context) {
  if (Array.isArray(value)) return value.map(item => interpolate(item, context))
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
    if (keys.length === 1 && keys[0] === '__jsExpr' && typeof value.__jsExpr === 'string') {
      return evaluateExpression(value.__jsExpr, context)
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, interpolate(item, context)]))
  }
  return value
}

/** Minimal async test collector that prints TAP-like lines and exits non-zero on failure. */
function createSuite(name) {
  const cases = []
  const suite = {
    test(title, fn) { cases.push({ title, fn }) },
    async run() {
      let passed = 0
      const failures = []
      console.log(`# ${name}`)
      for (const item of cases) {
        try {
          await item.fn()
          passed += 1
          console.log(`ok - ${item.title}`)
        } catch (error) {
          failures.push({ title: item.title, error })
          console.log(`not ok - ${item.title}`)
          console.log(String(error && error.stack ? error.stack : error).split('\n').map(line => `  ${line}`).join('\n'))
        }
      }
      console.log(`# ${name}: ${passed} passed, ${failures.length} failed, ${cases.length} total`)
      if (failures.length > 0) process.exitCode = 1
      return failures.length
    },
  }
  return suite
}

module.exports = {
  createSuite,
  ensureElectron,
  evaluateExpression,
  installRoot,
  interpolate,
  loadYaml,
  parsePatch,
  pathToFileURL,
  walkRows,
}
