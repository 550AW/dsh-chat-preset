/**
 * Loads the bundle plugin through the DSH installation's own Cordis loader.
 *
 * Run from the bundle directory with:
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   cmd /c "\"$env:DSH_NODE_EXECUTABLE\" plugin\tests\loader-check.mjs > out.txt 2>&1"
 *
 * This is the path a preset mount takes: the harness Loader imports the module,
 * Cordis validates the row config through the module's `Config`, and the plugin
 * must reach ACTIVE (fiber state 2). It proves the bundle is loadable by the
 * real loader rather than only by a plain `import`.
 */

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginUrl = pathToFileURL(join(dirname(dirname(fileURLToPath(import.meta.url))), 'index.js')).href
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
const { Context } = requireFromHarness('@deepseek-ai/cordis')
const loaderModule = await import(pathToFileURL(join(installDir, '..', 'cordis-plugin-loader', 'lib', 'index.js')).href)

const app = new Context()
const loaderFiber = app.plugin(loaderModule.Loader, {})
await loaderFiber.await?.()
check('the harness Loader starts', app.loader !== undefined)

const namespace = await app.loader.import(pluginUrl, () => [])
check('the Loader imports the bundle plugin', namespace.name === 'chat-context-guard' && typeof namespace.Config === 'function')

const seen = {}
const start = (config) => {
  const fiber = app.plugin(
    {
      name: 'chat-context-guard-check',
      inject: [],
      Config: namespace.Config,
      apply: (ctx, resolved) => {
        seen.config = resolved
      },
    },
    config,
  )
  return fiber
}

const defaults = start(undefined)
await defaults.await?.()
check('the row config is validated by the bundle schema', defaults.state === 2, `state=${defaults.state}`)
// Cordis hands config to apply unvalidated; the agent-preset mount resolves it
// first, so the check below mirrors that resolution step.
const resolved = namespace.Config['~standard'].validate(seen.config ?? {})
check('schema defaults fill an empty row config', resolved.value?.contextWindow === 10000 && resolved.value?.notice === true, JSON.stringify(resolved.issues ?? resolved.value))
await defaults.dispose?.()
const configured = start({ enabled: true, contextWindow: 10000, compactRatio: 0.95, compactRetries: 2, notice: true })
await configured.await?.()
check('the bundle row config loads', configured.state === 2, `state=${configured.state}`)
await configured.dispose?.()

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`}`)
process.exitCode = failures === 0 ? 0 : 1
