/**
 * Mount simulation: what a preset mount does to this bundle, without DSH.
 *
 *   node --expose-internals scripts/simulate.mjs [--bundle-dir <extracted app.asar/dsh>] [--raw] [--break-manifest]
 *
 * A preset mount builds its row tree on the context of the preset registry,
 * whose base URL is the installed profile directory, not the bundle folder:
 * the registry registers with its own ctx, the mount does
 * `ctx.extend({ baseUrl: registry.ctx.baseUrl })` and the Loader's root base
 * URL is the profile directory. So nested row names resolve exactly like a
 * module imported from the profile: bare package names go through the
 * profile's `node_modules`, dot-relative names resolve beside the profile
 * directory. `plugin_manager install_bundle` adds this bundle to the profile
 * as a dependency (`link:`), so the bundle's own package name — package.json
 * `"exports": { ".": "./plugin/index.js" }` — resolves to the guard row.
 * A dot-relative row name would resolve to `<profile>/plugin/index.js`, which
 * does not exist, and the row would never start.
 *
 * This script reproduces that layout instead of trusting the bundle folder:
 * it builds a throwaway profile with a package.json dependency on this bundle,
 * a `dsh.profile.bundles` entry, and node_modules links for the bundle and for
 * `@deepseek-ai`, points the harness Loader's base URL at that profile, and
 * imports every row through a real `EntryTree` — the same call a mount makes.
 *
 * The harness packages come from an extracted `app.asar` (`--bundle-dir`),
 * defaulting to an extraction made by `scripts/extract-app-asar.mjs`.
 *
 * `--raw` is the negative control: it puts the old `./plugin/index.js` name
 * back on the context-guard row. The import then resolves beside the profile
 * directory and fails, and the audit can only report `never started` — the
 * exact failure this bundle fixes.
 * `--break-manifest` copies the bundle, corrupts the copy's package.json and
 * checks that the copy fails as loudly as the original (the profile link then
 * cannot read the package scope of any row).
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startLoader } from './support/loader.mjs'
import { patchLayer } from './support/layers.mjs'
import { createReport } from './support/report.mjs'

const bundleDir = dirname(dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(readFileSync(join(bundleDir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))
const bundleName = manifest.name
const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}
const raw = flag('raw')
const breakManifest = flag('break-manifest')
const extracted = resolve(option('bundle-dir', process.env.DSH_ASAR_EXTRACT ?? join(bundleDir, 'app-asar-dsh')))
const report = createReport()

if (!existsSync(join(extracted, 'node_modules', '@deepseek-ai', 'cordis'))) {
  console.error(
    `FAIL no harness packages at ${extracted}: run scripts/extract-app-asar.mjs, ` +
      'or set DSH_ASAR_EXTRACT / --bundle-dir to an extracted app.asar/dsh',
  )
  process.exit(1)
}

// The bundle copy a profile would link to: this folder, or a corrupted copy.
const target = breakManifest ? mkdtempSync(join(tmpdir(), 'chat-preset-broken-')) : bundleDir
if (breakManifest) {
  cpSync(bundleDir, target, { recursive: true, filter: (source) => !source.includes('app-asar-dsh') })
  const manifestFile = join(target, 'package.json')
  writeFileSync(manifestFile, readFileSync(manifestFile, 'utf8').replace(/"version": "([^"]+)"/, '"version": "$1"  <- BROKEN,'))
}

// What `plugin_manager install_bundle` leaves behind: the bundle as a profile
// dependency (a `link:` to its absolute folder), a `dsh.profile.bundles` entry,
// and the node_modules link the package name resolves through.
const profileRoot = mkdtempSync(join(tmpdir(), 'chat-preset-profile-'))
mkdirSync(join(profileRoot, 'node_modules'), { recursive: true })
const link = (name, directory) => symlinkSync(resolve(directory), join(profileRoot, 'node_modules', name), 'junction')
link(bundleName, target)
link('@deepseek-ai', join(extracted, 'node_modules', '@deepseek-ai'))
writeFileSync(
  join(profileRoot, 'package.json'),
  `${JSON.stringify(
    {
      name: 'chat-preset-simulated-profile',
      private: true,
      dependencies: { [bundleName]: `link:${target.replace(/\\/g, '/')}` },
      dsh: { profile: { bundles: [bundleName] } },
    },
    null,
    2,
  )}\n`,
  'utf8',
)

console.log(`profile: ${profileRoot}`)
console.log(`bundle:  ${target}`)
const profileBase = `${pathToFileURL(profileRoot).href}/`
const harness = await startLoader({ dsh: extracted, baseUrl: profileBase })
const patchFile = join(target, 'cordis.patch.yml')
const layer = patchLayer(harness.require, patchFile)

report.check('the harness parse produced exactly one inserted row', layer.inserted.length === 1, String(layer.inserted.length))
report.check('the inserted row is the preset declaration', layer.inserted[0]?.name === '@deepseek-ai/dsh-agent-preset', String(layer.inserted[0]?.name))
report.check('the preset declares its composition', layer.rows.length > 0, String(layer.rows.length))

const mounted = layer.rows
// The negative control: the name this bundle used to ship (and the name a
// reader without profile resolution would write). It never resolves.
const rows = raw
  ? mounted.map((row) => (row.id === 'context-guard' ? { ...row, name: './plugin/index.js' } : row))
  : mounted
const guardRow = rows.find((row) => row.id === 'context-guard')

report.check('the preset mounts a context-guard row', guardRow !== undefined)
if (guardRow && !raw) {
  report.check('the context-guard row names the bundle package', guardRow.name === bundleName, String(guardRow.name))
  report.check(
    'the context-guard row is not a dot-relative path',
    !/^\.\.?[\\/]/.test(String(guardRow.name)),
    String(guardRow.name),
  )
}

const imported = new Map()
let failed = 0
for (const row of rows) {
  if (row.group === true) continue
  try {
    const namespace = await harness.importRow(row.name)
    imported.set(row.id, namespace)
    const plugin = namespace.apply ?? namespace.default
    report.check(`row ${row.id} imports (${row.name})`, typeof plugin === 'function' || typeof plugin === 'object')
  } catch (error) {
    failed += 1
    report.check(`row ${row.id} imports (${row.name})`, false, `${error.code ?? ''} ${error.message}`.split('\n')[0])
  }
}

// The guard must be this bundle's plugin, not some other package that happens
// to answer to the same name.
if (!raw && guardRow) {
  const guard = imported.get('context-guard')
  report.check('the context-guard row loads this bundle\'s guard', guard?.name === 'chat-context-guard', String(guard?.name))
}

// Now drive the audit with the same rows the mount hands the tree.
const tree = harness.tree
await tree.root.update(rows.map((row) => ({ id: row.id, name: row.name, group: row.group, config: row.config })))
const { auditRows } = await harness.load('@deepseek-ai/dsh-agent-preset-registry')
const audit = await auditRows(tree)
const neverStarted = audit.failed.filter((line) => line.includes('never started'))
console.log(`\naudit failed: ${JSON.stringify(audit.failed, null, 2)}`)
console.log(`audit pending: ${audit.pending.length} row(s) waiting for services the bare tree does not provide`)

if (raw) {
  report.check('a dot-relative row name fails to import', failed > 0, 'nothing failed; the row resolved anyway')
  report.check('the audit reports it as never started', neverStarted.length > 0, 'no never-started row')
} else {
  report.check('no row of this preset is reported as never started', neverStarted.length === 0, neverStarted.join('; '))
}

// `--raw` is a deliberate negative control: the ordinary mode succeeds when the
// mount is clean, the negative control succeeds when the same mount fails.
const auditFailed = failed > 0 || neverStarted.length > 0
report.check(
  raw ? 'the negative control reproduced a failing mount' : 'the preset mount audit is clean',
  auditFailed === raw,
  `failures ${failed}, never-started ${neverStarted.length}`,
)

rmSync(profileRoot, { recursive: true, force: true })
report.finish()
