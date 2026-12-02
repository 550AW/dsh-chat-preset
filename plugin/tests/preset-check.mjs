/**
 * Static check of the bundle declaration (`cordis.patch.yml`).
 *
 * Run from the bundle directory with:
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   cmd /c "\"$env:DSH_NODE_EXECUTABLE\" plugin\tests\preset-check.mjs > out.txt 2>&1"
 *
 * It parses the patch, loads every row module from the DSH installation, imports
 * the bundle's own plugin and validates each row's config with the harness's own
 * Cordis contract. It does not need a running DSH.
 */

import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const bundleDir = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const installDir = process.env.DSH_INSTALL_DIR
let failures = 0

function check(name, condition, detail = '') {
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail && !condition ? ` — ${detail}` : ''}`)
}

if (!installDir) {
  console.log('FAIL DSH_INSTALL_DIR is not set; run this inside a DSH process environment')
  process.exit(1)
}

const requireFromHarness = createRequire(join(installDir, 'lib', 'bin.js'))
const yaml = requireFromHarness('js-yaml')
const cordis = requireFromHarness('@deepseek-ai/cordis')
const manifest = JSON.parse(readFileSync(join(bundleDir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))

const patch = yaml.load(readFileSync(join(bundleDir, 'cordis.patch.yml'), 'utf8'))
check('the patch inserts one preset row', patch.length === 1 && patch[0].insert?.length === 1)
const preset = patch[0].insert[0]
// The preset's nested plugin list IS the composition: group rows carry their
// child rows in `config`.
const flatten = (entries) =>
  entries.flatMap((entry) => (entry?.group === true ? [entry, ...flatten(entry.config ?? [])] : [entry]))
const rows = flatten(preset.config?.plugins ?? [])
check('the preset row is the agent-preset declaration', preset.name === '@deepseek-ai/dsh-agent-preset')
check('the preset id is deepseek-chat', preset.config?.id === 'deepseek-chat')
check('the preset is named 聊天模式', preset.config?.name === '聊天模式')
check('the preset description matches the requirement', preset.config?.description === '纯聊天，其他啥都干不了。')

const tools = rows.filter((row) => /^@deepseek-ai\/dsh-tool-/.test(row.name ?? '')).map((row) => row.name)
check('web_search and web_fetch are the only tools', tools.length === 1 && tools[0] === '@deepseek-ai/dsh-tool-web', tools.join(', '))

const resolveRow = (row) => {
  // The bundle's own row names the bundle package. install_bundle links the
  // bundle folder into the profile's node_modules, so a preset mount resolves
  // the name through package.json `exports["."]`; here, map it to the file.
  if (row.name === manifest.name) return pathToFileURL(join(bundleDir, 'plugin', 'index.js')).href
  // Kept so a dot-relative name still resolves for diagnosis; the mount itself
  // resolves it against the profile directory, where it does not exist.
  if (row.name.startsWith('./') || row.name.startsWith('../')) return new URL(row.name, pathToFileURL(join(bundleDir, 'cordis.patch.yml'))).href
  return pathToFileURL(requireFromHarness.resolve(row.name)).href
}

for (const row of rows) {
  if (row.group === true) {
    check(`row ${row.id} is a nested group with ${(row.config ?? []).length} rows`, row.name === 'cordis:group' && (row.config ?? []).length > 0)
    continue
  }
  try {
    const module = await import(resolveRow(row))
    const runtime = { name: module.name ?? row.id, callback: module.apply ?? module.default, Config: module.Config }
    const config = cordis.resolveConfig(runtime, row.config ?? {})
    check(`row ${row.id} (${row.name}) validates`, config !== undefined, '')
  } catch (error) {
    check(`row ${row.id} (${row.name}) validates`, false, error.message)
  }
}

const localRow = rows.find((row) => row.id === 'context-guard')
check('the bundle mounts its own context guard', localRow?.name === manifest.name, String(localRow?.name))
check('the package exports the guard entry', manifest.exports?.['.'] === './plugin/index.js', String(manifest.exports?.['.']))
if (localRow) {
  check('the guard is configured for a 50K window', localRow.config?.contextWindow === 50000)
  const guard = await import(pathToFileURL(join(bundleDir, 'plugin', 'index.js')).href)
  for (const specifier of ['./plugin/index.js', 'plugin/schemastery.js']) {
    const source = readFileSync(join(bundleDir, specifier), 'utf8')
    const imports = [...source.matchAll(/^import .* from '([^']+)'/gm)].map((match) => match[1])
    const invalid = imports.filter((name) => !name.startsWith('#') && !name.startsWith('node:'))
    check(`${specifier} imports only bundle-local or node: modules`, invalid.length === 0, invalid.join(', '))
  }
  check('the guard exports apply and Config', typeof guard.apply === 'function' && guard.Config !== undefined)
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`}`)
process.exitCode = failures === 0 ? 0 : 1
