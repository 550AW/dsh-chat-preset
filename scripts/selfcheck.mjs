/**
 * The whole self-check, in one command:
 *
 *   node scripts/selfcheck.mjs
 *
 *   1. `static-check.mjs` — the manifest and the patch, plain Node.
 *   2. `run.mjs` — the guard's behaviour against faked harness services.
 *   3. `extract-app-asar.mjs` — unless `app-asar-dsh/` is already extracted,
 *      unpack the harness dependency tree from `$DSH_APP_ASAR` (default: this
 *      machine's install; ~230 MB under `app-asar-dsh/`, git-ignored).
 *   4. `simulate.mjs` — re-run the mount path against the real harness code.
 *
 * Each step's exit status is a check of its own, so a step that dies before it
 * can report still fails the run instead of being skipped silently. Steps are
 * re-invoked with `--expose-internals`, the flag the harness itself starts
 * with, because the loader picks its internal ESM loader only when it sees it.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { harnessDirs } from './support/layers.mjs'
import { createReport } from './support/report.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const bundleDir = dirname(scripts)
const report = createReport()
const { appAsar, extracted } = harnessDirs()

const run = (script, ...args) => {
  console.log(`\n== ${script}`)
  return spawnSync(process.execPath, ['--expose-internals', join(scripts, script), ...args], { stdio: 'inherit' })
}

report.step('static-check.mjs', run('static-check.mjs'))
report.step('run.mjs', run('run.mjs'))

// Extraction is rare enough to be manual when the install moves; the default
// path is only used to keep a first run on this machine working.
if (!existsSync(join(extracted, 'node_modules', '@deepseek-ai', 'cordis'))) {
  if (!existsSync(appAsar)) {
    report.check('harness packages are available', false, `no extraction at ${extracted} and no app.asar at ${appAsar} (set DSH_ASAR_EXTRACT or DSH_APP_ASAR)`)
  } else {
    report.step('extract-app-asar.mjs', run('extract-app-asar.mjs', appAsar, extracted))
  }
}

report.step('simulate.mjs', run('simulate.mjs', '--bundle-dir', extracted))
report.finish()
