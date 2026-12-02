/**
 * A real harness Loader plus an EntryTree, for reproducing what a preset mount
 * does to each row of `cordis.patch.yml` without starting DSH.
 *
 * Needs the packages extracted out of `app.asar` (see
 * `scripts/extract-app-asar.mjs`) and Node's internal ESM loader, so the real
 * `ctx.loader.internal` is present:
 *
 *   node --expose-internals --experimental-transform-types <script>.mjs
 */

import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function requireFrom(root) {
  return createRequire(join(root, 'noop.cjs'))
}

/** Load the parts of the harness a mount needs from `<dsh>` (an extracted `app.asar/dsh`). */
export async function startLoader({ dsh, baseUrl = pathToFileURL(`${dsh.replace(/\\/g, '/')}/`).href }) {
  const nodeModules = join(dsh, 'node_modules')
  const harnessRequire = requireFrom(nodeModules)
  const load = async (name) => import(pathToFileURL(harnessRequire.resolve(name)).href)
  const { Context } = await load('@deepseek-ai/cordis')
  const loaderModule = await load('@deepseek-ai/cordis-plugin-loader')

  const root = new Context()
  const fiber = root.plugin(loaderModule.Loader, {})
  await fiber.await?.()
  if (root.loader?.internal === undefined) {
    throw new Error(
      'ctx.loader.internal is missing: run with --expose-internals (the harness picks its internal ESM loader only then)',
    )
  }

  // `EntryTree` imports `cordis:` rows from `ctx.loader.builtins`, and a full
  // Loader registers every group row through its own machinery. For an import
  // audit the loader service only needs to answer, so it is exposed directly
  // with the one builtin the patch uses.
  const groupModule = harnessRequire('@deepseek-ai/cordis-plugin-group')
  const group = groupModule.default ?? Object.values(groupModule).find((value) => typeof value === 'function')
  if (root.loader && !root.loader.builtins?.group) root.loader.builtins.group = group

  // A preset mount builds its subtree on a context extended with the preset's
  // own baseUrl; the registry does the same with ctx.extend({ baseUrl }).
  const tree = new loaderModule.EntryTree(root.extend({ baseUrl }))
  return {
    root,
    tree,
    baseUrl,
    load,
    require: harnessRequire,
    /** The exact call `EntryTree` makes for a row. */
    importRow: (name) => tree.ctx.loader.internal.import(name, baseUrl, {}),
  }
}
