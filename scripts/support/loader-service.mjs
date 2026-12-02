// Real mount path: a real cordis Loader service (so ctx.loader.internal exists),
// a real EntryTree, and the patch's row names verbatim — exactly what a preset
// mount feeds the loader. Instrumented loader copies record each import failure.
//
//   node --expose-internals mount-real.mjs
//
// MODE=anchored treats `./`-names as already anchored beside the patch file,
// the way the bundle patch loader rewrites them (anchorInsertedPluginNames).
// MODE=raw passes the names exactly as written in cordis.patch.yml.
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

// Paths point at an extracted copy of the installed app. Run
// `node scripts/extract-app-asar.mjs` (or set DSH_HARNESS_DIR / DSH_INSTALL_DIR /
// DSH_BUNDLE_DIR) before using this; the defaults expect app-asar-dsh/ beside
// this bundle.
const HARNESS = process.env.DSH_HARNESS_DIR ?? path.resolve('app-asar-dsh/node_modules')
const INSTALL = process.env.DSH_INSTALL_DIR ?? path.resolve('app-asar-dsh')
const BUNDLE = process.env.DSH_BUNDLE_DIR ?? path.resolve('.')
const MODE = process.env.MODE ?? 'anchored'
const harnessRequire = createRequire(HARNESS + '/x.js')

const { Context } = await import(pathToFileURL(HARNESS + '/@deepseek-ai/cordis/lib/index.js').href)
const loaderMod = await import(pathToFileURL(HARNESS + '/@deepseek-ai/cordis-plugin-loader/lib/index.js').href)
const yaml = harnessRequire('js-yaml')

