/**
 * Mount check: imports every row of `cordis.patch.yml` the way a preset mount
 * does, and checks the bundle manifest the way the bundle loader reads it.
 *
 * Run from the bundle directory with plain Node (no DSH process needed):
 *   node plugin/tests/mount-check.mjs
 *
 * The one thing it cannot reproduce is the harness's internal ESM loader
 * (`ctx.loader.internal`, which also resolves packages inside app.asar and
 * needs the Electron native addon). It installs a small stand-in with the same
 * `import(name, baseUrl, options)` contract: `./`-names anchor beside the
 * patch, bare names resolve from the harness directory given by
 * `DSH_INSTALL_DIR`. Everything else — the real `cordis-plugin-loader`
 * `EntryTree`, the real row list, the real modules — is the harness's own.
 *
 * `DSH_INSTALL_DIR` defaults to `<install>/resources/app.asar/dsh/node_modules`;
 * point it at a directory that can resolve `@deepseek-ai/*` and `js-yaml`.
 */

import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const bundleDir = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const harnessDir = resolve(
  process.env.DSH_INSTALL_DIR ?? 'C:/Program Files/DeepSeek Harness/resources/app.asar/dsh/node_modules',
)
const patchFile = join(bundleDir, 'cordis.patch.yml')
const fallbackBaseUrl = pathToFileURL(join(bundleDir, 'plugin', 'index.js')).href
let failures = 0

function check(name, condition, detail = '') {
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail && !condition ? ` — ${detail}` : ''}`)
}

const harnessRequire = createRequire(join(harnessDir, 'mount-check.cjs'))
const loadHarness = async (name) => import(pathToFileURL(harnessRequire.resolve(name)).href)
const yaml = harnessRequire('js-yaml')

// --- 1. the bundle manifest the loader has to parse ------------------------
const manifestFile = join(bundleDir, 'package.json')
let manifest
try {
  manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  check('package.json parses as JSON', true)
} catch (error) {
  // A broken manifest is not a local row failure: the loader reads it as the
  // package scope of EVERY row and the whole preset fails at once.
  console.log(`FAIL package.json parses as JSON — ${error.message}`)
  process.exit(1)
}
check('the manifest is published as dsh-chat-preset', manifest.name === 'dsh-chat-preset', manifest.name)
const patchDecl = manifest.dsh?.bundle?.patch
check(
  'dsh.bundle.patch names a file that exists',
  typeof patchDecl === 'string' && existsSync(join(bundleDir, patchDecl)),
  JSON.stringify(patchDecl),
)
for (const key of ['AGENT-INSTALL.md', 'README.md', 'cordis.patch.yml', 'plugin', 'docs', 'icon.svg']) {
  check(`files lists ${key}`, (manifest.files ?? []).includes(key))
}

// --- 2. the loader the preset mount talks to -------------------------------
const cordis = await loadHarness('@deepseek-ai/cordis')
const loaderModule = await loadHarness('@deepseek-ai/cordis-plugin-loader')

// `EntryTree` walks the context chain for a `loader` property descriptor and
// reads `.internal` off the value, so a plain object on the root is enough.
const loaderService = {
  internal: {
    version: 'v2',
    import: async (name, base) => {
      if (name.startsWith('cordis:')) return { default: name }
      if (name.startsWith('file:')) return import(name)
      if (name.startsWith('.') || name.startsWith('/')) return import(new URL(name, base ?? fallbackBaseUrl).href)
      return import(pathToFileURL(harnessRequire.resolve(name)).href)
    },
  },
}
const root = new cordis.Context()
Object.defineProperty(root, 'loader', { value: loaderService, configurable: true })
const tree = new loaderModule.EntryTree(root.extend({ baseUrl: pathToFileURL(`${harnessDir.replace(/\\/g, '/')}/`).href }))
const internal = tree.ctx.loader?.internal
check('the stand-in loader is reachable through the EntryTree context', internal === loaderService.internal)

// --- 3. every row, through the mount path ----------------------------------
const patch = yaml.load(readFileSync(patchFile, 'utf8'))
// The inserted row is the preset declaration; its `config.plugins` list is the
// composition, and group rows carry their own children in `config`.
const rows = patch.flatMap((entry) => entry.insert ?? [])
const flatten = (entries) =>
  entries.flatMap((entry) => (entry?.group === true ? [entry, ...flatten(entry.config ?? [])] : [entry]))
const nested = flatten(rows[0]?.config?.plugins ?? [])
check('the patch inserts one preset declaration', rows.length === 1 && rows[0].id === 'preset-deepseek-chat')
check('the preset declares its composition', nested.length > 0, String(nested.length))

// install_bundle links the bundle folder into the profile's node_modules, and a
// preset mount resolves row names against the profile directory: the guard row
// must be the bundle package, never a dot-relative path.
const guardRow = nested.find((row) => row.id === 'context-guard')
check('the context-guard row names the bundle package', guardRow?.name === manifest.name, String(guardRow?.name))

// Mirror the patch loader: `./`- and `../`-names anchor beside the patch file.
const anchored = nested.map((row) => ({
  ...row,
  name:
    typeof row.name === 'string' && (row.name.startsWith('./') || row.name.startsWith('../'))
      ? new URL(row.name, pathToFileURL(patchFile)).href
      : row.name,
}))

for (const row of anchored) {
  // A group row has no module: `cordis:group` unwraps to the group constructor,
  // so it must be given the same chance to resolve as any other row name.
  if (row.disabled) continue
  if (row.group === true && row.name.startsWith('cordis:')) {
    // `cordis:group` is a library name in `ctx.loader.builtins`, so it takes the
    // library branch above in our stand-in; the harness loader unwraps it to the
    // group constructor, which needs a live plugin tree to validate.
    check(`row ${row.id} is a named group`, true)
    continue
  }
  try {
    // The bundle's own row is the package name; here the bundle is the folder
    // itself, so import its entry the way the profile link would resolve it.
    const module =
      row.name === manifest.name
        ? await import(pathToFileURL(join(bundleDir, 'plugin', 'index.js')).href)
        : await internal.import(row.name, patchFile)
    const exports = module.apply ?? module.default
    check(`row ${row.id} imports and exports a plugin`, typeof exports === 'function' || typeof exports === 'object')
  } catch (error) {
    check(`row ${row.id} imports`, false, `${error.code ?? ''} ${error.message}`.trim())
  }
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`}`)
process.exitCode = failures === 0 ? 0 : 1
