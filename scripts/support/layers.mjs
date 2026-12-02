/**
 * The harness's own patch-file loading, reused instead of reimplemented: these
 * exported functions are what `dsh` calls to read a bundle's `cordis.patch.yml`
 * and to anchor its `./`-relative row names beside that file.
 *
 * The anchoring is the harness's, and it only reaches the TOP-LEVEL rows of a
 * patch: `anchorInsertedPluginNames` rewrites `./`- and `../`-relative names of
 * inserted rows, descends into a row's plugin list only for a `group: true`
 * row, and never looks inside a regular row's `config`. A preset declaration is
 * a regular row, so every name nested in its composition reaches the mount
 * exactly as written. This module deliberately applies no anchoring of its
 * own: the self-check must see the rows DSH will actually mount.
 */
import { join } from 'node:path'

export function patchLayer(harnessRequire, patchFile) {
  const appBoot = harnessRequire('@deepseek-ai/dsh-app-boot')
  const patches = appBoot.loadOverlayPatches('chat-preset self-check', patchFile)
  const inserted = patches.flatMap((patch) => patch.insert ?? [])
  // Nesting inside a plugin list is `config.plugins`; a group is itself a plugin
  // list held in `config`, so one walker covers both levels.
  const list = (config) => {
    const entries = Array.isArray(config) ? config : (config?.plugins ?? [])
    return entries.flatMap((entry) => (entry?.group === true ? [entry, ...list(entry.config)] : [entry]))
  }
  return { patches, inserted, rows: inserted.flatMap((entry) => list(entry.config)) }
}

/** Where the harness packages come from: an existing extraction, else `app.asar`. */
export function harnessDirs(environment = process.env) {
  const appAsar = environment.DSH_APP_ASAR ?? 'E:/Program Files/DeepSeek Harness/resources/app.asar'
  const extracted = environment.DSH_ASAR_EXTRACT ?? join(process.cwd(), 'app-asar-dsh')
  return { appAsar, extracted }
}
