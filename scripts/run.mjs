/**
 * Behaviour of `plugin/index.js`, with the harness services it injects faked.
 *
 *   node scripts/run.mjs
 *
 * The plugin imports nothing from the harness (only the bundled
 * `#libs/schemastery`), so a fake context that mimics cordis and the three
 * injected services is enough to drive every branch: the window is projected
 * from the meter plus the messages appended since, `/compact` runs at the
 * threshold, failures are retried within `compactRetries`, an exhausted guard
 * steps aside, and the notice lands on exactly one step.
 */
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createReport } from './support/report.mjs'

const bundleDir = fileURLToPath(new URL('..', import.meta.url))
const report = createReport()
const plugin = await import(pathToFileURL(join(bundleDir, 'plugin', 'index.js')).href)

report.check('the module exports an apply function', typeof plugin.apply === 'function')
report.check(
  'the module declares its injected services',
  ['agentPresets', 'tokenMeter', 'commands'].every((service) => plugin.inject.includes(service)),
  JSON.stringify(plugin.inject),
)

const defaults = plugin.Config({})
report.check('the config defaults parse', Boolean(defaults) && defaults.contextWindow === 10000, String(defaults?.contextWindow))
const row = { enabled: true, contextWindow: 50000, compactRatio: 0.95, compactRetries: 2, notice: false }
const config = plugin.Config(row)
report.check('the preset row parses to a 50000 window', config.contextWindow === 50000, String(config.contextWindow))

/** A user message worth about `tokens` tokens: 4 characters per token. */
const filler = (tokens) => 'x'.repeat(4 * tokens)

/**
 * A context recording the handlers the plugin registers, plus the services the
 * step hook reads. `tokens` is what the meter reports. Every step adds `growth`
 * tokens of context on the way to the request, which is what a conversation
 * looks like from the guard's side: the meter counts what was already answered,
 * the appends count what has not been measured yet.
 */
function harness({ tokens = 0, growth = 0, compact = async () => {}, preset = 'deepseek-chat', config: settings = config } = {}) {
  const handlers = new Map()
  const calls = { compact: 0, measured: 0 }
  const session = { id: 'session-1' }
  const ctx = {
    logger: {},
    on(event, handler) {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
    agentPresets: {
      composedPreset: () => preset,
    },
    tokenMeter: {
      measure() {
        calls.measured += 1
        return { totalTokens: tokens }
      },
    },
    commands: {
      async execute(_agent, line) {
        calls.compact += 1
        if (line !== '/compact') throw new Error(`unexpected command ${line}`)
        await compact(calls.compact)
        // A successful `/compact` replaces the history with a summary, so the
        // plugin drops its anchor; the summary itself is what remains.
        return { result: { kind: 'success', text: 'compacted' } }
      },
    },
  }
  plugin.apply(ctx, settings)
  const agent = { ctx: {}, session }
  const append = (size) =>
    handlers.get('session/event')?.(session, {
      type: 'user/message',
      surfaceOp: 'append',
      data: { role: 'user', content: [{ type: 'text', text: filler(size) }] },
    })
  const turn = (n) => handlers.get('session/event')?.(session, { type: 'turn/start', surfaceOp: 'append', data: { turn: n } })
  /** One step: the hook decides, `next()` stands in for sending the request. */
  const step = async () => {
    let outcome = 'skipped'
    const decision = await handlers.get('agent/pre-step')?.({ agent, signal: undefined }, async () => {
      outcome = 'downstream'
      append(growth)
      return { sections: [] }
    })
    return { outcome, decision }
  }
  return { ctx, handlers, calls, session, append, turn, step }
}

const noticeSections = (result) => result.decision?.sections?.filter((section) => section.name === 'chat:context-notice') ?? []

// Under the threshold: measured, passed through, never compacted.
{
  const h = harness({ tokens: 1000, growth: 100 })
  h.turn(1)
  const { outcome } = await h.step()
  report.check('a small step reaches the request', outcome === 'downstream')
  report.check('a small step is measured', h.calls.measured === 1, String(h.calls.measured))
  report.check('a small step never compacts', h.calls.compact === 0, String(h.calls.compact))
}

// Growth the meter has not counted yet is projected, but only once a real
// measurement anchors it (the meter reports after a step, not before).
{
  const h = harness({ tokens: 40000, growth: 100 })
  h.turn(1)
  await h.step()
  h.append(8000)
  await h.step()
  report.check('appended messages are projected onto the window', h.calls.compact === 1, String(h.calls.compact))
}

// At the threshold: compacted once, before the step that returns it to the
// window. The meter only drops after that step's tokens are counted, and the
// guard stops compacting as soon as it sees that (or runs out of retries).
{
  const h = harness({ tokens: 50000, growth: 0 })
  h.turn(1)
  for (let i = 0; i < 6; i += 1) await h.step()
  report.check('a full window compacts before the step', h.calls.compact >= 1, String(h.calls.compact))
  report.check('a successful window is not compacted six times', h.calls.compact <= config.compactRetries + 1, String(h.calls.compact))
}

// Failures are retried, and the step still runs.
{
  const h = harness({
    tokens: 50000,
    growth: 500,
    compact: async (attempt) => {
      if (attempt === 1) throw new Error('compaction failed')
    },
  })
  h.turn(1)
  const first = await h.step()
  const second = await h.step()
  report.check('a failed compaction is retried on the next step', h.calls.compact === 2, String(h.calls.compact))
  report.check('the step runs regardless of the retries', first.outcome === 'downstream' && second.outcome === 'downstream')
}

// A guard that cannot shrink the session further steps aside.
{
  const h = harness({
    tokens: 50000,
    growth: 500,
    compact: async () => {
      throw new Error('nothing to compact')
    },
  })
  h.turn(1)
  for (let i = 0; i < 6; i += 1) await h.step()
  // One attempt, a retry on the next step, then the guard steps aside: at most
  // `compactRetries + 1` attempts, however many steps follow.
  report.check('the guard stops after its retry budget', h.calls.compact === 2, String(h.calls.compact))
}

// Sessions of other presets are untouched.
{
  const h = harness({ tokens: 50000, preset: 'other-preset' })
  h.turn(1)
  await h.step()
  report.check('another preset is never measured', h.calls.measured === 0, String(h.calls.measured))
  report.check('another preset is never compacted', h.calls.compact === 0, String(h.calls.compact))
}

// The notice lands on exactly one step, and `notice: false` removes it.
{
  const withNotice = harness({ tokens: 10, config: plugin.Config({ ...row, notice: true }) })
  withNotice.turn(1)
  const first = await withNotice.step()
  withNotice.turn(2)
  const second = await withNotice.step()
  report.check('the notice is added to the first step', noticeSections(first).length === 1)
  report.check('the notice is not repeated', noticeSections(second).length === 0)
  report.check('the notice names the window', String(noticeSections(first)[0]?.text ?? '').includes('50K'))
  const off = harness({ tokens: 10 })
  off.turn(1)
  report.check('notice: false adds no section', noticeSections(await off.step()).length === 0)
}

report.finish()
