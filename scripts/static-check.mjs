/**
 * Static self-check of the bundle, with no DSH process and no harness code:
 * the manifest the loader parses, and the patch file. Plain Node is enough.
 *
 *   node scripts/static-check.mjs
 *
 * A broken `package.json` is not a local row failure: the loader reads it as the
 * package scope of every row, so the whole preset fails and DSH can only say
 * `context-guard (...): never started`. That is why the manifest is checked
 * first and checked by parsing it.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createReport } from './support/report.mjs'

const bundleDir = dirname(dirname(fileURLToPath(import.meta.url)))
const report = createReport()

let manifest
try {
  manifest = JSON.parse(readFileSync(join(bundleDir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))
  report.check('package.json parses as JSON', true)
} catch (error) {
  report.check('package.json parses as JSON', false, error.message)
  report.finish()
  process.exit()
}

report.check('the manifest is published as dsh-chat-preset', manifest.name === 'dsh-chat-preset', manifest.name)
report.check('the manifest declares a version', /^\d+\.\d+\.\d+$/.test(manifest.version ?? ''), manifest.version)
report.check(
  'the manifest exports the plugin entry as "."',
  manifest.exports?.['.'] === './plugin/index.js',
  String(manifest.exports?.['.']),
)
const declaredPatch = manifest.dsh?.bundle?.patch
const patchFiles = typeof declaredPatch === 'string' ? [declaredPatch] : (declaredPatch ?? [])
report.check('dsh.bundle.patch is a path or list of paths', patchFiles.length > 0 && patchFiles.every((file) => typeof file === 'string'))
for (const file of patchFiles) report.check(`dsh.bundle.patch ${file} exists`, existsSync(join(bundleDir, file)))
for (const file of ['AGENT-INSTALL.md', 'README.md', 'cordis.patch.yml', 'plugin', 'docs', 'icon.svg']) {
  report.check(`files lists ${file}`, (manifest.files ?? []).includes(file))
}

// The patch itself is parsed and mounted by `--simulate`, which uses the
// harness's own YAML loader. Here, only read the row names as text to catch one
// mistake plain Node can see: a name that embeds this machine's path.
const patchText = readFileSync(join(bundleDir, patchFiles[0] ?? 'cordis.patch.yml'), 'utf8')
const rowNames = [...patchText.matchAll(/^\s*-?\s*name:\s*['"]?([^'"\n]+?)['"]?\s*$/gm)].map((match) => match[1])
report.check('the patch declares row names', rowNames.length > 0, String(rowNames.length))
report.check(
  'no row name carries a machine-specific absolute path',
  rowNames.every((name) => !/^[a-zA-Z]:[\\/]/.test(name)),
  rowNames.filter((name) => /^[a-zA-Z]:[\\/]/.test(name)).join(', '),
)

const relativeNames = rowNames.filter((name) => /^\.\.?[\\/]/.test(name))
report.check(
  'no row name is relative (the loader does not anchor names nested in a config)',
  relativeNames.length === 0,
  relativeNames.join(', '),
)

// The preset's own guard row must be the bundle package: install_bundle links
// the folder into the profile's node_modules, and the mount resolves row names
// against the profile directory.
const guardRowPresent = rowNames.includes(manifest.name)
report.check(
  'the guard row names the bundle package',
  guardRowPresent,
  guardRowPresent ? manifest.name : `no row named ${manifest.name}`,
)

report.finish()
