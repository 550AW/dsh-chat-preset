/**
 * Adversarial checks for the 聊天模式 bundle.
 *
 *   node plugin/tests/adversarial.mjs
 *
 * The bundle's other tests need a DSH installation (DSH_INSTALL_DIR) or the
 * extracted harness tree; this one is plain Node. It attacks the two things a
 * preset bundle actually ships as data or code: the manifest + `cordis.patch.yml`
 * text, and the guard's schema and step behaviour when the harness hands it
 * hostile configs, hostile events, or missing services.
 *
 * Everything here is expected to FAIL LOUDLY or be tolerated, never to crash a
 * DSH conversation. Hostile input models a user message, not an attacker with a
 * JS console: every path in the plugin is driven through the public plugin
 * contract (apply + the two events it listens to).
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const bundleDir = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
let failures = 0

function check(title, condition, detail = '') {
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'} ${title}${detail ? ` — ${detail}` : ''}`)
}

const failsValidation = (fn) => {
  try {
    fn()
    return false
  } catch (error) {
    return error?.name === 'ValidationError'
  }
}

const manifest = JSON.parse(readFileSync(join(bundleDir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))
const patchText = readFileSync(join(bundleDir, 'cordis.patch.yml'), 'utf8')
const plugin = await import(pathToFileURL(join(bundleDir, 'plugin', 'index.js')).href)

// --- A. Manifest: the package scope every row is loaded under -----------------

check('A1 package.json parses without a BOM issue', typeof manifest.name === 'string')
check('A2 the package is dsh-chat-preset', manifest.name === 'dsh-chat-preset', String(manifest.name))
check('A3 the version is a clean semver', /^\d+\.\d+\.\d+$/.test(manifest.version ?? ''), String(manifest.version))
check('A4 exports "." is the guard entry', manifest.exports?.['.'] === './plugin/index.js', String(manifest.exports?.['.']))
check('A5 dsh.bundle.patch points at this patch', manifest.dsh?.bundle?.patch === './cordis.patch.yml', String(manifest.dsh?.bundle?.patch))
check('A6 the patch file exists', existsSync(join(bundleDir, manifest.dsh?.bundle?.patch ?? 'cordis.patch.yml')))
check(
  'A7 files ships the docs, plugin and scripts',
  ['AGENT-INSTALL.md', 'README.md', 'cordis.patch.yml', 'plugin', 'docs', 'icon.svg', 'scripts'].every((entry) =>
    (manifest.files ?? []).includes(entry),
  ),
)
check('A8 #libs/schemastery stays inside the bundle', manifest.imports?.['#libs/schemastery'] === './plugin/schemastery.js')

// --- B. Patch text: encoding traps, row names, composition -------------------

const rowNames = [...patchText.matchAll(/^\s*-?\s*name:\s*['"]?([^'"\n]+?)['"]?\s*$/gm)].map((match) => match[1].trim())
const presetIds = [...patchText.matchAll(/^\s*-\s*id:\s*([^\s'"]+)\s*$/gm)].map((match) => match[1].trim())
const guardStart = patchText.indexOf('id: context-guard')
const guardBlock = guardStart === -1 ? '' : patchText.slice(guardStart)

check('B1 the patch has no BOM', !patchText.startsWith('\uFEFF'))
check('B2 the patch is LF-only', !patchText.includes('\r'))
check('B3 the patch has no tab characters', !patchText.includes('\t'))
check('B4 the patch has no control characters', !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(patchText))
check('B5 the patch has no zero-width characters', !/[\u200B\u200C\u200D\u2060\uFEFF]/.test(patchText))
check('B6 exactly one insert row', (patchText.match(/^- insert:/gm) ?? []).length === 1)
check('B7 nine rows are declared', rowNames.length === 9, String(rowNames.length))
// A row name may be quoted, or plain YAML that cannot swallow a `#` or `: `
// comment. `cordis:group` is a plain scalar (a colon not followed by a space);
// it parses as one name, which the mount simulation proves with the real loader.
check(
  'B8 every row name is a safe YAML scalar',
  [...patchText.matchAll(/^\s*name:\s*(.+?)\s*$/gm)].every((match) => /^['"]/.test(match[1]) || /^[A-Za-z0-9_@./:-]+$/.test(match[1])),
)
check('B9 no row name bakes in a machine path', rowNames.every((name) => !/^[a-zA-Z]:[\\/]/.test(name)))
check('B10 no row name is dot-relative', rowNames.every((name) => !/^\.\.?[\\/]/.test(name)))
check('B11 no row name is a file: URL', rowNames.every((name) => !/^file:/i.test(name)))
check('B12 the guard row names the bundle package', /name:\s*['"]dsh-chat-preset['"]/.test(guardBlock), guardBlock.split('\n')[0])
check('B13 every row id is unique', new Set(presetIds).size === presetIds.length, presetIds.join(', '))
check(
  'B14 the row ids are the expected set',
  ['preset-deepseek-chat', 'persona', 'compaction', 'compaction-basic', 'command-compact', 'tool-result-pruner', 'tool-web', 'context-guard'].every(
    (id) => presetIds.includes(id),
  ),
  presetIds.join(', '),
)
check('B15 the preset id is deepseek-chat', /^\s*id:\s*deepseek-chat\s*$/m.test(patchText))
check('B16 the preset name is 聊天模式', /name:\s*"聊天模式"/.test(patchText))
check('B17 the preset description matches', /description:\s*"纯聊天，其他啥都干不了。"/.test(patchText))
check('B18 the preset order is 10', /^\s*order:\s*10\s*$/m.test(patchText))
const toolNames = rowNames.filter((name) => name.startsWith('@deepseek-ai/dsh-tool-'))
check('B19 web_search/web_fetch are the only tools', toolNames.length === 1 && toolNames[0] === '@deepseek-ai/dsh-tool-web', toolNames.join(', '))
check('B20 the window is 50000', /contextWindow:\s*50000/.test(patchText))
check('B21 the ratio is 0.95', /compactRatio:\s*0\.95/.test(patchText))
check('B22 the retry budget is 2', /compactRetries:\s*2/.test(patchText))
check('B23 the notice is off in the shipped row', /notice:\s*false/.test(patchText))

const prefixLiteral = patchText.match(/prefix:\s*("(?:[^"\\]|\\.)*")/)
let personaPrefix = ''
try {
  personaPrefix = prefixLiteral ? JSON.parse(prefixLiteral[1]) : ''
} catch {
  personaPrefix = ''
}
check('B24 the persona prefix parses as a JSON string', personaPrefix.length > 100, String(personaPrefix.length))
check('B25 the persona does not template-substitute', !personaPrefix.includes('${') && !personaPrefix.includes('{{'), 'template token found')
check('B26 the persona does not try to close <system>', !personaPrefix.includes('</system>'))
check('B27 the persona has no NUL byte', !personaPrefix.includes('\u0000'))
check('B28 the persona stays under 8KB', Buffer.byteLength(personaPrefix, 'utf8') <= 8192, `${Buffer.byteLength(personaPrefix, 'utf8')} bytes`)

// --- C. Config schema: hostile configs must be rejected, not coerced ---------

const defaults = plugin.Config({})
check('C1 Config({}) fills every default', defaults?.contextWindow === 10000 && defaults?.compactRatio === 0.95, JSON.stringify(defaults))
check('C2 Config() applies the same defaults', plugin.Config()?.contextWindow === 10000, JSON.stringify(plugin.Config()))
check('C3 Config(undefined) applies the same defaults', plugin.Config(undefined)?.enabled === true)
check('C4 Config(null) applies the same defaults', plugin.Config(null)?.notice === true)
check('C5 a number config is rejected', failsValidation(() => plugin.Config(42)))
check('C6 a string config is rejected', failsValidation(() => plugin.Config('enabled=true')))
check('C7 an array config is rejected', failsValidation(() => plugin.Config([true])))
check('C8 a numeric string window is rejected', failsValidation(() => plugin.Config({ contextWindow: '50000' })))
check('C9 a window below the minimum is rejected', failsValidation(() => plugin.Config({ contextWindow: 1023 })))
check('C10 a fractional window is rejected', failsValidation(() => plugin.Config({ contextWindow: 1024.5 })))
check('C11 NaN window is rejected', failsValidation(() => plugin.Config({ contextWindow: Number.NaN })))
check('C12 an out-of-range ratio is rejected', failsValidation(() => plugin.Config({ compactRatio: 0.49 })) && failsValidation(() => plugin.Config({ compactRatio: 1.01 })))
check('C13 the ratio edges are accepted', plugin.Config({ compactRatio: 0.5 }).compactRatio === 0.5 && plugin.Config({ compactRatio: 1 }).compactRatio === 1)
check('C14 an out-of-range retry budget is rejected', failsValidation(() => plugin.Config({ compactRetries: -1 })) && failsValidation(() => plugin.Config({ compactRetries: 6 })))
check('C15 a string boolean is rejected', failsValidation(() => plugin.Config({ enabled: 'false' })))
check('C16 unknown keys survive the parse', plugin.Config({ contextWindow: 20000, extra: 'kept' })?.extra === 'kept')
check('C17 Infinity is accepted (documented limitation)', plugin.Config({ contextWindow: Infinity }).contextWindow === Infinity)
check('C18 the defaults are not shared mutable state', plugin.Config({}).contextWindow === 10000)
check('C19 the module exports a loader name', plugin.name === 'chat-context-guard', String(plugin.name))
check(
  'C20 the module declares its injected services',
  ['agentPresets', 'tokenMeter', 'commands'].every((service) => plugin.inject?.includes(service)),
  JSON.stringify(plugin.inject),
)
{
  const polluted = JSON.parse('{"__proto__":{"polluted":true},"contextWindow":20000}')
  const parsed = plugin.Config(polluted)
  check('C21 __proto__ in config does not pollute Object.prototype', Object.prototype.polluted === undefined && parsed.contextWindow === 20000)
  const deep = JSON.parse('{"constructor":{"prototype":{"polluted2":true}}}')
  plugin.Config(deep)
  check('C22 constructor.prototype in config does not pollute', Object.prototype.polluted2 === undefined)
}

// --- D. Runtime: hostile sessions and services -------------------------------

const rowConfig = { enabled: true, contextWindow: 50000, compactRatio: 0.95, compactRetries: 2, notice: false }
const settings = plugin.Config(rowConfig)
const filler = (tokens) => 'x'.repeat(4 * tokens)
const userEvent = (text) => ({ type: 'user/message', surfaceOp: 'append', data: { role: 'user', content: [{ type: 'text', text }] } })
const turnEvent = (turn) => ({ type: 'turn/start', surfaceOp: 'append', data: turn === undefined ? undefined : { turn } })

/**
 * A fake context that records every registered handler (a list, so duplicate
 * apply is observable) and can fake or break each injected service.
 */
function makeContext({ tokens = 0, tokensPerSession = false, compact = async () => {}, preset = 'deepseek-chat', agentPresets, tokenMeter, commands, logger } = {}) {
  const handlers = []
  const calls = { measured: 0, compact: 0, commands: [] }
  const ctx = {
    logger: logger ?? { info() {}, debug() {} },
    on(event, handler) {
      handlers.push({ event, handler })
      return () => {}
    },
    agentPresets:
      agentPresets ??
      ({
        composedPreset: () => preset,
      }),
    tokenMeter:
      tokenMeter ??
      ({
        measure(session) {
          calls.measured += 1
          return { totalTokens: tokensPerSession ? (session?.total ?? 0) : tokens }
        },
      }),
    commands:
      commands ??
      ({
        async execute(_agent, line) {
          calls.commands.push(line)
          calls.compact += 1
          if (line !== '/compact') throw new Error(`unexpected command ${line}`)
          await compact(calls.compact)
          return { result: { kind: 'success', text: 'compacted' } }
        },
      }),
  }
  return { ctx, handlers, calls }
}

const newSession = (id = 'session-1') => ({ id })
const agentOf = (session) => ({ ctx: {}, session })
const findHandlers = (handlers, event) => handlers.filter((entry) => entry.event === event).map((entry) => entry.handler)
const fire = (handlers, event, ...args) => {
  for (const handler of findHandlers(handlers, event)) handler(...args)
}
const emitAppend = (handlers, session, text) => fire(handlers, 'session/event', session, userEvent(text))
const emitTurn = (handlers, session, turn) => fire(handlers, 'session/event', session, turnEvent(turn))
const step = async (handlers, agent, nextResult = { sections: [] }) =>
  findHandlers(handlers, 'agent/pre-step')[0]?.({ agent, signal: undefined }, async () => nextResult)
const noticeSections = (decision) => decision?.sections?.filter((section) => section.name === 'chat:context-notice') ?? []

// D1. enabled: false registers nothing at all.
{
  const { ctx, handlers } = makeContext()
  plugin.apply(ctx, plugin.Config({ enabled: false }))
  check('D1 enabled:false registers no handlers', handlers.length === 0, String(handlers.length))
}

// D2. apply() twice is not guarded against (documented): two step hooks.
{
  const { ctx, handlers } = makeContext()
  plugin.apply(ctx, settings)
  plugin.apply(ctx, settings)
  check('D2 a duplicate apply registers a second guard', findHandlers(handlers, 'agent/pre-step').length === 2, String(findHandlers(handlers, 'agent/pre-step').length))
}

// D3. A context without the injected services must not crash the step.
{
  const handlers = []
  const ctx = { logger: { info() {}, debug() {} }, on(event, handler) { handlers.push({ event, handler }); return () => {} } }
  plugin.apply(ctx, settings)
  const decision = await step(handlers, agentOf(newSession()))
  check('D3 missing services keep the step alive', decision?.sections?.length === 0)
}

// D4. A throwing preset lookup skips the guard.
{
  const { ctx, handlers, calls } = makeContext({ agentPresets: { composedPreset() { throw new Error('no registry') } } })
  plugin.apply(ctx, settings)
  const decision = await step(handlers, agentOf(newSession()))
  check('D4 a throwing preset lookup skips the guard', decision?.sections?.length === 0 && calls.measured === 0, String(calls.measured))
}

// D5. A throwing meter projects zero and never compacts.
{
  const { ctx, handlers, calls } = makeContext({
    agentPresets: { composedPreset: () => 'deepseek-chat' },
    tokenMeter: { measure() { throw new Error('no meter') } },
  })
  plugin.apply(ctx, settings)
  const session = newSession()
  emitAppend(handlers, session, filler(100000))
  const decision = await step(handlers, agentOf(session))
  check('D5 a throwing meter projects zero and never compacts', decision?.sections?.length === 0 && calls.compact === 0)
}

// D6. A throwing /compact still lets steps through, within the retry budget.
{
  const { ctx, handlers, calls } = makeContext({
    tokens: 50000,
    compact: async () => {
      throw new Error('no command service')
    },
  })
  plugin.apply(ctx, settings)
  const session = newSession()
  const first = await step(handlers, agentOf(session))
  const second = await step(handlers, agentOf(session))
  check('D6 a throwing /compact still lets steps through', first?.sections?.length === 0 && second?.sections?.length === 0 && calls.compact >= 1, String(calls.compact))
}

// D7. Session preset ownership: homoglyphs, case, zero width, padding.
for (const [index, preset] of ['OTHER', 'DeepSeek-Chat', 'deepseek-chat\u200b', 'deepseek-chat ', 'deepseek-chat\n'].entries()) {
  const { ctx, handlers, calls } = makeContext({ tokens: 50000, preset })
  plugin.apply(ctx, settings)
  await step(handlers, agentOf(newSession()))
  check(`D7.${index + 1} preset ${JSON.stringify(preset)} is not owned`, calls.measured === 0 && calls.compact === 0)
}

// D8/D9. Specimens at the exact threshold.
{
  const below = makeContext({ tokens: 47499 })
  plugin.apply(below.ctx, settings)
  await step(below.handlers, agentOf(newSession()))
  check('D8 a request one token under the threshold is left alone', below.calls.compact === 0, String(below.calls.compact))
  const edge = makeContext({ tokens: 47500 })
  plugin.apply(edge.ctx, settings)
  await step(edge.handlers, agentOf(newSession()))
  check('D9 a request exactly at the threshold is compacted once', edge.calls.compact === 1, String(edge.calls.compact))
}

// D10/D11. A 1MB user message is not truncated and triggers one compaction.
{
  const { ctx, handlers, calls } = makeContext({ tokens: 0 })
  plugin.apply(ctx, settings)
  const session = newSession()
  await step(handlers, agentOf(session)) // anchor the meter
  emitAppend(handlers, session, filler(1024 * 1024))
  const decision = await step(handlers, agentOf(session))
  check('D10 a 1MB message reaches the step', decision?.sections?.length === 0)
  check('D11 a 1MB message triggers exactly one compaction', calls.compact === 1, String(calls.compact))
}

// D12/D13. Malformed surface events are ignored, never thrown on.
{
  const { ctx, handlers } = makeContext()
  plugin.apply(ctx, settings)
  const session = newSession()
  const events = [
    { type: 'user/message', surfaceOp: 'append', data: null },
    { type: 'assistant/message', surfaceOp: 'append', data: { message: null } },
    { type: 'user/message', surfaceOp: 'append', data: { role: 'user', content: 'not an array' } },
    { type: 'user/message', surfaceOp: 'append', data: { role: 'user', content: [null, 42, {}, { type: 'text', text: null }] } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { role: 'tool', content: [{ type: 'tool-call', name: 'x'.repeat(100000), arguments: 'y'.repeat(100000) }] } } },
    { type: 'mystery/event', surfaceOp: 'append', data: {} },
    turnEvent(undefined),
    { type: 'turn/start', surfaceOp: 'append' },
  ]
  let threw = false
  for (const event of events) {
    try {
      fire(handlers, 'session/event', session, event)
    } catch {
      threw = true
    }
  }
  check('D12 malformed events are ignored', threw === false)
  const decision = await step(handlers, agentOf(session))
  check('D13 a step after malformed events still returns', decision !== undefined)
}

// D14. The /compact command can be missing from the service.
{
  const unavailable = makeContext({ tokens: 50000, commands: { async execute() { return undefined } } })
  plugin.apply(unavailable.ctx, settings)
  const decision = await step(unavailable.handlers, agentOf(newSession()))
  check('D14 a missing /compact command is tolerated', decision?.sections?.length === 0)
}

// D15-D17. A failing compaction is retried within the budget, then stops.
{
  const logs = []
  const logger = { info() {}, debug(message) { logs.push(message) } }
  const failing = makeContext({
    tokens: 50000,
    compact: async () => {
      throw new Error('boom')
    },
    logger,
  })
  plugin.apply(failing.ctx, settings)
  const session = newSession('failing')
  await step(failing.handlers, agentOf(session))
  await step(failing.handlers, agentOf(session))
  const third = await step(failing.handlers, agentOf(session))
  check('D15 a failing compaction stops after the retry budget', failing.calls.compact === 2, String(failing.calls.compact))
  check('D16 the step after the budget still runs', third?.sections?.length === 0)
  check('D17 the failure is logged at debug level', logs.some((line) => String(line).includes('boom')), logs.join(' | '))
}

// D18/D19. The projection re-anchors when the meter reports a new total.
{
  let reported = 0
  const tokenMeter = { measure: () => ({ totalTokens: reported }) }
  const { ctx, handlers, calls } = makeContext({ tokenMeter })
  plugin.apply(ctx, settings)
  const session = newSession()
  emitAppend(handlers, session, filler(100000))
  await step(handlers, agentOf(session))
  check('D18 a fresh measurement replaces the running sum', calls.compact === 0, String(calls.compact))
  reported = 20000
  await step(handlers, agentOf(session))
  check('D18b a new measurement clears the old growth', calls.compact === 0, String(calls.compact))
  emitAppend(handlers, session, filler(30000))
  await step(handlers, agentOf(session))
  check('D19 growth past a fresh measurement compacts', calls.compact === 1, String(calls.compact))
}

// D20. One session's overflow leaves another session of the same preset alone.
{
  const { ctx, handlers, calls } = makeContext({ tokensPerSession: true })
  plugin.apply(ctx, settings)
  const hot = { id: 'hot', total: 50000 }
  const cold = { id: 'cold', total: 10 }
  await step(handlers, agentOf(hot))
  await step(handlers, agentOf(cold))
  check('D20 one session compacts without touching the other', calls.compact === 1, String(calls.compact))
}

// D21. A guard in flight does not compact twice.
{
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const slow = makeContext({
    tokens: 50000,
    compact: async () => {
      await gate
    },
  })
  plugin.apply(slow.ctx, settings)
  const session = newSession('slow')
  const inFlight = step(slow.handlers, agentOf(session))
  await new Promise((resolve) => setImmediate(resolve))
  await step(slow.handlers, agentOf(session))
  check('D21 a step during a running compaction does not re-compact', slow.calls.compact === 1, String(slow.calls.compact))
  release()
  await inFlight
}

// D22-D24. The one-time notice.
{
  const on = makeContext({ tokens: 10 })
  plugin.apply(on.ctx, plugin.Config({}))
  const session = newSession()
  emitTurn(on.handlers, session, 1)
  const first = await step(on.handlers, agentOf(session))
  emitTurn(on.handlers, session, 2)
  const second = await step(on.handlers, agentOf(session))
  check('D22 the notice lands on the first step', noticeSections(first).length === 1)
  check('D23 the notice does not repeat', noticeSections(second).length === 0)
  check('D24 the notice names the window and /compact', String(noticeSections(first)[0]?.text ?? '').includes('10K') && String(noticeSections(first)[0]?.text ?? '').includes('/compact'))
}

// D25. notice:false adds nothing.
{
  const off = makeContext({ tokens: 10 })
  plugin.apply(off.ctx, settings)
  const decision = await step(off.handlers, agentOf(newSession()))
  check('D25 notice:false adds no section', noticeSections(decision).length === 0)
}

// D26/D27. A step before any turn/start gets no notice; the next real turn does.
{
  const early = makeContext({ tokens: 10 })
  plugin.apply(early.ctx, plugin.Config({}))
  const session = newSession()
  const beforeTurn = await step(early.handlers, agentOf(session))
  emitTurn(early.handlers, session, 1)
  const afterTurn = await step(early.handlers, agentOf(session))
  check('D26 a step before any turn/start gets no notice', noticeSections(beforeTurn).length === 0)
  check('D27 the notice still lands on the next real turn', noticeSections(afterTurn).length === 1)
}

// D28. The notice merges with downstream sections.
{
  const merge = makeContext({ tokens: 10 })
  plugin.apply(merge.ctx, plugin.Config({}))
  const session = newSession()
  emitTurn(merge.handlers, session, 1)
  const decision = await step(merge.handlers, agentOf(session), { sections: [{ name: 'other', order: 1, text: 'x' }] })
  check('D28 the notice merges with downstream sections', decision?.sections?.length === 2, String(decision?.sections?.length))
}

// D29. A downstream exception is not swallowed.
{
  const { ctx, handlers } = makeContext({ tokens: 10 })
  plugin.apply(ctx, plugin.Config({}))
  const session = newSession()
  emitTurn(handlers, session, 1)
  let threw = false
  try {
    await findHandlers(handlers, 'agent/pre-step')[0]({ agent: agentOf(session), signal: undefined }, async () => {
      throw new Error('model exploded')
    })
  } catch {
    threw = true
  }
  check('D29 a downstream error propagates', threw)
}

// --- E. Locale metadata: display strings must not carry stale install paths ---
{
  const locales = ['zh', 'en'].map((name) => ({
    name,
    file: JSON.parse(readFileSync(join(bundleDir, 'locale', `${name}.json`), 'utf8')),
  }))
  check(
    'E1 both locales define meta.title and meta.description',
    locales.every(({ file }) => typeof file.meta?.title === 'string' && typeof file.meta?.description === 'string'),
  )
  check(
    'E2 no locale references the retired @local package',
    locales.every(({ file }) => !String(file.meta?.description).includes('@local')),
  )
  const zh = locales[0].file.meta.description
  check(
    'E3 the chinese locale points at the bundle package dir',
    zh.includes('dsh-chat-preset') && zh.includes('cordis.patch.yml') && !zh.includes('\\\\'),
    zh.match(/插件目录[^ ,。]*/)?.[0],
  )
  check(
    'E4 the locale detail pages exist',
    locales.every(({ file }) => existsSync(join(bundleDir, file.meta.detail))),
  )
}

// --- F. Shipped docs: GitHub install story, commands, no machine paths --------
{
  const readme = readFileSync(join(bundleDir, 'README.md'), 'utf8')
  const install = readFileSync(join(bundleDir, 'AGENT-INSTALL.md'), 'utf8')
  check('F1 the README title is the package name', readme.startsWith('# dsh-chat-preset\n'))
  check('F2 the README links the GitHub repository', readme.includes('https://github.com/550AW/dsh-chat-preset'))
  check(
    'F3 the README documents the test commands',
    ['scripts/static-check.mjs', 'scripts/run.mjs', 'scripts/simulate.mjs', 'scripts/selfcheck.mjs', 'adversarial.mjs'].every(
      (entry) => readme.includes(entry),
    ),
  )
  check(
    'F4 the agent install doc names install_bundle and selfcheck',
    install.includes('install_bundle') && install.includes('scripts/selfcheck.mjs'),
  )
  check(
    'F5 neither shipped doc embeds a machine absolute path',
    // A Windows drive path is `X:\...` / `X:/...`; the lookahead keeps URLs
    // such as https:// from being mistaken for one.
    ![readme, install].some((text) => /[a-zA-Z]:[\\/](?![\\/])/.test(text) || /file:\/\/\//.test(text)),
  )
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`}`)
process.exitCode = failures === 0 ? 0 : 1
