/**
 * Context guard for the 聊天模式 (deepseek-chat) agent preset.
 *
 * The harness has no per-preset context-window setting: a window belongs to the
 * provider route (`llm-deepseek` `defaultContextWindow`, 1M by default), and
 * `compaction-basic` only summarizes once real usage crosses a ratio of that
 * window — unreachable inside a chat, because `maxTokens` caps a reply far below
 * 1M. This plugin holds the session to a much smaller effective window instead,
 * using the harness's own measurement plus the same manual-compaction path as
 * `/compact`:
 *
 * - Window guard: before a step is sent, the request size is projected from the
 *   token meter's last real measurement plus the messages appended since. When
 *   the projection reaches the threshold, the session is compacted through the
 *   `commands` service (`/compact`) first. A step still over the window is
 *   retried on later steps up to `compactRetries` more times; after that the
 *   guard steps aside, so a conversation is never blocked. Should a request
 *   overflow the model's real limit, `compaction-basic`'s own recovery applies.
 * - One-time notice: the first reply of every conversation begins with one line
 *   announcing the effective window and how to change it. The notice is added
 *   to that single step's prompt only, so it never repeats.
 *
 * Both are per conversation and stay adjustable: raise `contextWindow` in the
 * preset bundle, keep the chat short, run `/compact`, or ask for a summary.
 *
 * The plugin serves sessions of this preset only. The preset row mounts it only
 * there; the checks below keep a session that switched presets out of it. It
 * imports nothing from the harness: the bundle lives outside the profile, so it
 * carries a local `#libs/schemastery` schema implementation (see package.json
 * `imports`) and reaches every harness service through the plugin context.
 *
 * @module dsh-chat-context-guard
 */

import z from '#libs/schemastery'

export const name = 'chat-context-guard'

export const inject = ['agentPresets', 'tokenMeter', 'commands']

/** Preset id whose sessions this guard serves. */
export const PRESET_ID = 'deepseek-chat'

/** Loader schema for the chat context guard. */
export const Config = z.object({
  enabled: z.boolean().default(true)
    .description('Enable the conversation context guard.'),
  contextWindow: z.number().step(1).min(1024).default(10000)
    .description('Effective context window, in tokens, that each chat step is kept under.'),
  compactRatio: z.number().min(0.5).max(1).default(0.95)
    .description('Share of the window at which compaction starts; the rest is headroom for the reply.'),
  compactRetries: z.number().step(1).min(0).max(5).default(2)
    .description('Further compaction attempts on later steps while the request stays over the window.'),
  notice: z.boolean().default(true)
    .description('Announce the effective window once, in the first reply of every conversation.'),
})

/** Fixed text-density estimate of the token meter, reused for the projection. */
const CHARS_PER_TOKEN = 4
const BLOCK_OVERHEAD = 4
const NOTICE_SECTION = 'chat:context-notice'
const NOTICE_ORDER = 9500

/** Format a token count for people: "10K", "1.5K", "950". */
function formatTokens(tokens) {
  if (tokens < 1000) return String(tokens)
  const value = tokens / 1000
  return Number.isInteger(value) ? `${value}K` : `${value.toFixed(1)}K`
}

/** Price one message exactly as the token meter does. */
function messageTokens(message) {
  if (message === null || typeof message !== 'object') return 0
  const blocks = Array.isArray(message.content) ? message.content : []
  let tokens = 0
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' || block.type === 'reasoning') {
      tokens += Math.ceil(String(block.text ?? '').length / CHARS_PER_TOKEN) + BLOCK_OVERHEAD
    } else if (block.type === 'tool-call') {
      tokens +=
        Math.ceil(String(block.name ?? '').length / CHARS_PER_TOKEN) +
        Math.ceil(String(block.arguments ?? '').length / CHARS_PER_TOKEN) +
        BLOCK_OVERHEAD
    } else {
      tokens += BLOCK_OVERHEAD + 8
    }
  }
  return tokens + (message.role === 'system' ? 0 : BLOCK_OVERHEAD)
}

/** The message an appended surface event adds to the request, if any. */
function surfaceMessage(event) {
  switch (event.type) {
    case 'user/message':
      return event.data
    case 'assistant/message':
    case 'tool/result':
    case 'system/message':
    case 'developer/message':
      return event.data?.message ?? null
    default:
      return null
  }
}

/**
 * Register the conversation guard.
 * @param ctx - the preset's plugin context.
 * @param config - deployment configuration.
 */
export function apply(ctx, config = {}) {
  const settings = config
  if (!settings.enabled) return

  const thresholdTokens = Math.floor(settings.contextWindow * settings.compactRatio)
  const budget = formatTokens(settings.contextWindow)

  /**
   * Per-session guard state. `lastTotal` / `sinceAnchor` let the guard see the
   * growth that the meter itself only counts once a step has been answered.
   */
  const sessions = new WeakMap()
  const sessionState = (session) => {
    let state = sessions.get(session)
    if (state === undefined) {
      state = {
        noticeTurn: 0,
        lastTotal: undefined,
        sinceAnchor: 0,
        turn: 0,
        attempts: 0,
        compacting: false,
        finished: false,
      }
      sessions.set(session, state)
    }
    return state
  }

  /**
   * Whether this session runs this chat preset. Recomputed for every step, so a
   * session that switched presets stops being served at once.
   */
  const owned = (agent) => {
    try {
      return ctx.agentPresets.composedPreset(agent.ctx) === PRESET_ID
    } catch {
      return false
    }
  }

  /**
   * Estimated size of the coming request: the meter's last measurement plus the
   * messages appended since it. The meter is trusted over the running sum.
   */
  const projectedTokens = (agent) => {
    const state = sessionState(agent.session)
    let total
    try {
      total = ctx.tokenMeter.measure(agent.session).totalTokens
    } catch {
      return 0
    }
    // A measurement that accounts for the recent appends already supersedes them.
    if (total !== state.lastTotal && total >= 0) state.sinceAnchor = 0
    state.lastTotal = total
    return total + state.sinceAnchor
  }

  const noticeText = () =>
    `（聊天模式：本会话上下文控制在 ${budget} token 以内，超出时自动总结压缩；想更短可以用 /compact 或让我精简历史。）`

  /** Run the harness's own manual compaction, exactly as `/compact` does. */
  const compact = async (agent, signal) => {
    const settled = await ctx.commands.execute(agent, '/compact', [], signal)
    if (settled === undefined) throw new Error('the /compact command is not available in this session')
    if (settled.result.kind !== 'success') {
      throw new Error(settled.result.text ?? `compaction ended as ${settled.result.kind}`)
    }
    ctx.logger?.info?.(`chat context guard: ${settled.result.text}`)
  }

  /** Compact when the coming request reaches the window; stop after the retry budget. */
  const guard = async (agent, signal) => {
    const state = sessionState(agent.session)
    if (state.finished || state.compacting) return
    if (projectedTokens(agent) < thresholdTokens) return
    if (state.attempts > settings.compactRetries) {
      state.finished = true
      return
    }
    state.compacting = true
    state.attempts += 1
    try {
      await compact(agent, signal)
      // The summary replaced the history: count the replacement from scratch
      // rather than keeping the pre-compaction growth on top of it.
      state.sinceAnchor = 0
      // Re-measure on the next step instead of trusting a count that predates
      // the compaction.
      state.lastTotal = undefined
    } catch (error) {
      // A session with nothing left to compact cannot shrink any further.
      if (state.attempts > 1) state.finished = true
      const message = error instanceof Error ? error.message : String(error)
      ctx.logger?.debug?.(`chat context guard: compaction attempt ${state.attempts} ended: ${message}`)
    } finally {
      state.compacting = false
    }
  }

  /** Add the one-line notice to the conversation's first step only. */
  const decorate = (agent, decision) => {
    if (!settings.notice) return decision
    const state = sessionState(agent.session)
    if (state.noticeTurn === 0) state.noticeTurn = state.turn > 0 ? state.turn : 1
    if (state.noticeTurn !== state.turn) return decision
    const sections = [...(decision?.sections ?? [])]
    if (sections.some((section) => section.name === NOTICE_SECTION)) return decision
    sections.push({ name: NOTICE_SECTION, order: NOTICE_ORDER, text: noticeText() })
    return { ...(decision ?? {}), sections }
  }

  // Count the conversation's growth between meter anchors, so the guard is one
  // step ahead of a measurement that only becomes exact after a reply.
  ctx.on('session/event', (session, event) => {
    const state = sessionState(session)
    if (event.type === 'turn/start') {
      state.turn = event.data?.turn ?? state.turn + 1
      return
    }
    if (event.surfaceOp !== 'append') return
    const message = surfaceMessage(event)
    if (message !== null) state.sinceAnchor += messageTokens(message)
  })

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    if (!owned(agent)) return next()
    await guard(agent, signal)
    return decorate(agent, await next())
  })
}
