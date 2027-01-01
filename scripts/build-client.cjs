'use strict'

// Build client.js from src/client.template.js and the shared updater helper.
//
// The browser bundle is hand-written, but the updater helper is a verbatim
// copy of the root github-updater.js (minus its ESM export line) so the two
// can never drift. Run `npm run build:client` after editing the template or
// replacing the helper. The generated client.js is what ships in the package.
//
// The helper's leading attribution comment is preserved by the copy.

const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const WORK = path.resolve(__dirname, '..')
const helperPath = path.join(WORK, 'github-updater.js')
const templatePath = path.join(WORK, 'src', 'client.template.js')
const clientPath = path.join(WORK, 'client.js')
const PLACEHOLDER = '/*__GITHUB_UPDATER_SOURCE__*/'
const HELPER_EXPORT = /\n*export \{ createGithubUpdaterToolkit \};\s*$/

/** The helper source embedded in the factory: no ESM export, LF newlines. */
function inlineGithubUpdater() {
  const raw = fs.readFileSync(helperPath, 'utf8').replace(/\r\n/g, '\n')
  const stripped = raw.replace(HELPER_EXPORT, '\n').trimEnd()
  if (!stripped.startsWith('/*') || !stripped.includes('function createGithubUpdaterToolkit(')) {
    throw new Error('github-updater.js no longer has the expected factory shape')
  }
  if (/^\s*export\b/m.test(stripped)) {
    throw new Error('github-updater.js contains another ESM export; only createGithubUpdaterToolkit may be exported')
  }
  return stripped
}

/** Render the browser bundle text without writing it. */
function renderClient() {
  const template = fs.readFileSync(templatePath, 'utf8').replace(/\r\n/g, '\n')
  const occurrences = template.split(PLACEHOLDER).length - 1
  if (occurrences !== 1) {
    throw new Error(`src/client.template.js must contain the placeholder exactly once (found ${occurrences})`)
  }
  return template.replace(PLACEHOLDER, () => inlineGithubUpdater())
}

if (require.main === module) {
  const output = renderClient()
  // Syntax-check without executing the browser wrapper.
  new vm.Script(output, { filename: 'client.js' })
  fs.writeFileSync(clientPath, output, 'utf8')
  console.log(`built client.js (${Buffer.byteLength(output, 'utf8')} bytes) from src/client.template.js + github-updater.js`)
}

module.exports = { inlineGithubUpdater, renderClient, HELPERS: { PLACEHOLDER, HELPER_EXPORT } }
