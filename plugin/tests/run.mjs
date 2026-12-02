/**
 * Behaviour tests for the 聊天模式 (deepseek-chat) context guard.
 *
 * Run from the bundle directory with:
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   cmd /c "\"$env:DSH_NODE_EXECUTABLE\" plugin\tests\run.mjs > out.txt 2>&1"
 *
 * The guard imports nothing from the harness, so the whole suite runs on plain
 * Node/Electron-as-node: a fake plugin context records the listeners and
 * services the guard uses, and every case replays one conversation. The fake
 * logger stays quiet; assertions read the recorded calls instead.
 */

import { fileURLToPath } from 'node:url'
import * as guard from '../index.js'

const PRESET = 'deepseek-chat'
const GROWTH = 'x'.repeat(8000) // 2004 heuristic tokens by the meter's own pricing
let failures = 0

function check(name, condition, detail = '') {
  if (!condition) failures += 1
  console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail && !condition ? ` — ${detail}` : ''}`)
}

function makeHarness(options = {}) {
  const listeners = { 'agent/pre-step': [], 'session/event': [] }
  const state = {
    meterTotal: 0,
    commands: options.commands,
    compactCalls: [],
  }
  const ctx = {
    on(event, handler) {
      listeners[event].push(handler)
    },
    logger: { info() {}, debug() {}, warn() {} },
    agentPresets: {
      composedPreset: (scope) => (scope === 'chat-scope' ? PRESET : 'standard'),
    },
    tokenMeter: {
      measure: () => ({ totalTokens: state.meterTotal }),
    },
    commands: {
      execute: async (agent, line, attachments, signal) => {
        state.compactCalls.push({ agent, line, attachments, signal })
        if (state.commands) return state.commands(agent, line)
        return { commandId: 'c1', result: { kind: 'success', text: 'Compacted 2 history items (~4000 tokens).' } }
      },
    },
  }
  guard.apply(ctx, {
    enabled: true,
    contextWindow: 10000,
    compactRatio: 0.95,
    compactRetries: 2,
    notice: true,
    ...options.config,
  })
  return { listeners, state }
}

function makeAgent(scope) {
  return { scope, ctx: scope, session: {}, signal: undefined }
}

async function preStep(harness, agent) {
  const [handler] = harness.listeners['agent/pre-step']
  return handler({ agent, signal: agent.signal }, async () => ({ kind: 'enter', messages: ['history'] }))
}

function appendTurn(harness, agent, turn) {
  for (const listener of harness.listeners['session/event']) listener(agent.session, { type: 'turn/start', data: { turn } })
}

function appendUser(harness, agent, text) {
  const message = { role: 'user', content: [{ type: 'text', text }] }
  for (const listener of harness.listeners['session/event']) {
    listener(agent.session, { type: 'user/message', surfaceOp: 'append', data: message })
  }
}

const noticeSections = (decision) => (decision.sections ?? []).filter((section) => section.name === 'chat:context-notice')

// 1. The plugin shape and its schema.
{
  check('guard exports name/inject/Config', guard.name === 'chat-context-guard' && Array.isArray(guard.inject) && guard.Config !== undefined)
  const resolved = guard.Config['~standard'].validate({})
  check('defaults resolve to the 10K chat window', resolved.value?.contextWindow === 10000 && resolved.value?.notice === true && resolved.value?.compactRetries === 2)
}

// 2. One-time notice: through turn 1, absent afterwards.
{
  const harness = makeHarness()
  const agent = makeAgent('chat-scope')
  appendTurn(harness, agent, 1)
  const first = await preStep(harness, agent)
  await preStep(harness, agent)
  appendTurn(harness, agent, 2)
  const nextTurn = await preStep(harness, agent)
  check('notice is in the first step of the first turn', noticeSections(first).length === 1)
  check('notice is absent from the second turn', noticeSections(nextTurn).length === 0)
  check('notice rides with the unchanged decision', first.messages[0] === 'history' && first.kind === 'enter')
  check('a quiet turn leaves the decision untouched', nextTurn.sections === undefined)
  check('notice states the 10K window', /10K/.test(noticeSections(first)[0]?.text ?? ''))
}

// 3. Below the window: nothing compacts.
{
  const harness = makeHarness()
  harness.state.meterTotal = 4000
  const agent = makeAgent('chat-scope')
  appendTurn(harness, agent, 1)
  await preStep(harness, agent)
  appendUser(harness, agent, 'x'.repeat(400))
  await preStep(harness, agent)
  check('no compaction under the window', harness.state.compactCalls.length === 0)
}

// 4. Growth since the meter's last measurement pushes the projection over the window.
{
  const harness = makeHarness()
  const agent = makeAgent('chat-scope')
  appendTurn(harness, agent, 1)
  harness.state.meterTotal = 9000
  await preStep(harness, agent)
  check('no compaction at 9K', harness.state.compactCalls.length === 0)
  appendUser(harness, agent, GROWTH)
  await preStep(harness, agent)
  check('compaction runs once the projection passes 9.5K', harness.state.compactCalls.length === 1)
  check('compaction goes through /compact', harness.state.compactCalls[0]?.line === '/compact')
  await preStep(harness, agent)
  check('a recovered session is not compacted again', harness.state.compactCalls.length === 1)
}

// 5. The meter itself reports past the window (long conversation between steps).
{
  const harness = makeHarness()
  const agent = makeAgent('chat-scope')
  appendTurn(harness, agent, 1)
  harness.state.meterTotal = 12000
  await preStep(harness, agent)
  check('compaction runs when the meter is over the window', harness.state.compactCalls.length === 1)
}

// 6. A session with nothing to compact is attempted once, then left alone.
{
  const harness = makeHarness({ commands: () => ({ commandId: 'c', result: { kind: 'success', text: 'No compactable history yet.' } }) })
  const agent = makeAgent('chat-scope')
  appendTurn(harness, agent, 1)
  harness.state.meterTotal = 20000
  for (let step = 0; step < 6; step += 1) await preStep(harness, agent)
  check('a no-op compaction is not repeated every step', harness.state.compactCalls.length < 6, `calls=${harness.state.compactCalls.length}`)
  const decision = await preStep(harness, agent)
  check('an empty conversation never blocks the step', decision.kind === 'enter')
}

// 6b. A failed compaction is retried once, then left alone.
{
  const harness = makeHarness({ commands: () => ({ commandId: 'c', result: { kind: 'error', text: 'Compaction failed: provider unavailable.' } }) })
  const agent = makeAgent('chat-scope')
  appendTurn(harness, agent, 1)
  harness.state.meterTotal = 20000
  for (let step = 0; step < 6; step += 1) await preStep(harness, agent)
  check('a failed compaction is retried once only', harness.state.compactCalls.length === 2, `calls=${harness.state.compactCalls.length}`)
}

// 7. A session that stays over the window after compaction gets `compactRetries` retries.
{
  const harness = makeHarness()
  const agent = makeAgent('chat-scope')
  appendTurn(harness, agent, 1)
  harness.state.meterTotal = 20000
  for (let step = 0; step < 8; step += 1) await preStep(harness, agent)
  check('retry budget is 1 + compactRetries compactions', harness.state.compactCalls.length === 3, `calls=${harness.state.compactCalls.length}`)
}

// 8. Other presets are never touched.
{
  const harness = makeHarness()
  const agent = makeAgent('other-scope')
  appendTurn(harness, agent, 1)
  harness.state.meterTotal = 50000
  const decision = await preStep(harness, agent)
  check('no notice outside the chat preset', noticeSections(decision).length === 0)
  check('no compaction outside the chat preset', harness.state.compactCalls.length === 0)
}

// 9. The notice can be switched off.
{
  const harness = makeHarness({ config: { notice: false } })
  const agent = makeAgent('chat-scope')
  appendTurn(harness, agent, 1)
  const decision = await preStep(harness, agent)
  check('notice: false silences the line', noticeSections(decision).length === 0)
}

// 10. A window change is honoured, and the notice names it.
{
  const harness = makeHarness({ config: { contextWindow: 20000 } })
  const agent = makeAgent('chat-scope')
  appendTurn(harness, agent, 1)
  harness.state.meterTotal = 12000
  const decision = await preStep(harness, agent)
  check('a 20K window does not compact at 12K', harness.state.compactCalls.length === 0)
  check('the notice names the configured window', /20K/.test(noticeSections(decision)[0]?.text ?? ''))
}

// 11. One pre-step listener, and the chain is always continued.
{
  const harness = makeHarness()
  check('registers exactly one pre-step listener', harness.listeners['agent/pre-step'].length === 1)
  const agent = makeAgent('chat-scope')
  appendTurn(harness, agent, 1)
  let continued = 0
  const decision = await harness.listeners['agent/pre-step'][0]({ agent, signal: undefined }, async () => {
    continued += 1
    return { kind: 'enter', messages: ['history'] }
  })
  check('the next pre-step decision is awaited exactly once', continued === 1 && decision.kind === 'enter')
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`} (${fileURLToPath(new URL('../index.js', import.meta.url))})`)
process.exitCode = failures === 0 ? 0 : 1
