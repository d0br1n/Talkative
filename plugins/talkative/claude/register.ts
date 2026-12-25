// Claude Code: links the session in this terminal to Talkative, and adds /talkative-pair.
// Claude Code reads what a module does off its source: `$` goes only to functions declared at the top of a file.
import type { Register } from 'claude-code'

import { Bridge, cut, titleOf, type Command, type Session } from '../bridge/core'

interface Say { id: string; text: string }
type Answer = { allow: boolean } | { answers: Record<string, string> } | null
interface Ask { tool: string; input: string; answer: (a: Answer) => void }

const session: Session = { id: '', harness: 'Claude', title: '', cwd: '' }
let bridge: Bridge | null = null
let turn: string | null = null
/**
 * Words that wait for the running turn's next step. They wait here: with words in its own queue Claude Code does
 * not end the running command at a stop but moves it to the background, and starts a turn with the words.
 */
let held: Say[] = []
/** words handed to Claude Code that have entered no turn yet */
let says: Say[] = []
/** of those, the ones the owner took back in that moment */
let dropped: string[] = []
/** the last turn was stopped from the phone, and none has begun since */
let stopped = false
/** wakes the loop that hands over what waits */
let handOver = () => {}
let loop: object | null = null
const asks = new Map<string, Ask>()
let count = 0

async function readHub($: any): Promise<string | null> {
  const home = (await $.env.get('TALKATIVE_HOME')) || `${await $.env.get('HOME')}/.talkative`
  try {
    return await $.fs.read(`${home}/live.json`)
  } catch {
    return null
  }
}

async function http($: any, url: string, init: object) {
  const r = await $.http.fetch(url, { ...init, redirect: 'manual' })
  return { status: r.status, text: r.text }
}

/** Claude Code's own rule, and a good one: nothing but a person here starts it again after an Esc. */
const STOPPED_HERE = 'it was stopped at the desk, and Claude Code takes no words from the phone until somebody types there'

/** Hand over what waits: all of it between two steps, or the first to begin a turn with. */
function release($: any) {
  for (const s of turn === null ? held.splice(0, 1) : held.splice(0)) void say($, s)
}

/** On its own, not in a hook: Claude Code refuses words that come from a hook its turn is waiting for. */
async function handOvers($: any) {
  const mine = {}
  loop = mine
  while (loop === mine) {
    await new Promise<void>((resolve) => (handOver = resolve))
    if (loop === mine) release($)
  }
}

/** The owner's words, as if typed here: they begin a turn, or enter the running one, which is between two steps. */
async function say($: any, c: Say) {
  const { id, text } = c
  const mine = bridge
  says.push(c)
  try {
    const r = await $.prompt.submit({ text, asUser: true, ...(turn === null ? {} : { wait: false }) })
    if (r?.drop) throw new Error(/has sent input since/.test(r.drop) ? STOPPED_HERE : r.drop)
    // a turn that began with them has taken them off the list by now, or is about to
    if (turn !== null && says.includes(c)) {
      says = says.filter((s) => s !== c)
      mine?.took(id, turn)
    }
  } catch (e) {
    if (!says.includes(c)) return
    says = says.filter((s) => s !== c)
    mine?.unsaid(id, cut(e instanceof Error ? e.message : String(e), 200))
  }
}

async function abort($: any, turnId: string) {
  try {
    await $.turn.abort({ turnId })
  } catch {} // it ended by itself
}

/** A turn's end from here does not end its running command: Claude Code moves that to the background. */
async function endTask($: any, task_id: string) {
  try {
    await $.tool.call({ tool: 'TaskStop', task_id })
  } catch {} // it ended by itself
}

function act($: any, c: Command) {
  switch (c.t) {
    case 'say':
      held.push({ id: c.id, text: c.text })
      if (turn === null) release($)
      return
    case 'stop':
      for (const s of held.splice(0)) bridge?.unsaid(s.id)
      for (const s of says.splice(0)) {
        dropped.push(s.text)
        bridge?.unsaid(s.id)
      }
      if (turn !== null && turn === c.turn) {
        stopped = true
        void abort($, turn)
      }
      return
    case 'decide':
      asks.get(c.id)?.answer({ allow: c.allow })
      return
    case 'answer':
      asks.get(c.id)?.answer({ answers: c.answers })
  }
}

/** Link the conversation this terminal is on. */
async function link($: any) {
  if (bridge || (await $.env.get('TALKATIVE_LIVE')) === 'off') return
  session.id = `live-claude-${await $.session.id()}`
  session.cwd = await $.session.cwd()
  session.title = ''
  try {
    const rows = await $.session.messages()
    session.title = titleOf(rows.find((m: any) => m.role === 'user' && titleOf(m.text))?.text ?? '')
  } catch {}
  if (bridge) return
  void handOvers($)
  bridge = new Bridge({
    hub: () => readHub($),
    http: (url, init) => http($, url, init),
    sleep: (ms) => $.clock.sleep(ms),
    session: () => ({ ...session }),
    act: (c) => act($, c),
  })
  bridge.start()
}

function forget() {
  loop = null
  handOver()
  for (const a of asks.values()) a.answer(null)
  asks.clear()
  turn = null
  held = []
  says = []
  dropped = []
}

const MODES: Record<string, Session['mode']> = {
  default: 'ask', acceptEdits: 'ask', plan: 'ask', dontAsk: 'ask', auto: 'auto', bypassPermissions: 'full',
}
function modeIs(mode: string | undefined) {
  const now = mode === undefined ? undefined : MODES[mode]
  if (now === undefined || now === session.mode) return
  session.mode = now
  bridge?.changed()
}

/** What an approval is about, beyond its one line. */
function detail(tool: string, input: any): string {
  if (typeof input?.old_string === 'string') return `- ${input.old_string}\n+ ${input.new_string ?? ''}`
  return String(input?.content ?? input?.description ?? '')
}

/** The dialog of a plan stays whatever a hook answers. */
let planWaits: string | null = null

/** Ask the owner on the phone while the dialog is open here. Null when it was answered here, or nobody is there. */
async function onPhone($: any, tool: string, input: any): Promise<Answer> {
  const mine = bridge
  if (!mine?.linked) return null
  const id = `${session.id}-${Date.now().toString(36)}-${++count}`
  if (tool === 'ExitPlanMode') {
    planWaits = id
    mine.desk(id)
    return null
  }
  let answered = false
  const answer = new Promise<Answer>((resolve) => {
    asks.set(id, { tool, input: JSON.stringify(input), answer: (a) => ((answered = true), resolve(a)) })
  })
  if (tool === 'AskUserQuestion') {
    const questions = (input?.questions ?? []).map((q: any) => ({ id: q.question, text: q.question, options: (q.options ?? []).map((o: any) => String(o.label)) }))
    mine.question(id, questions)
  } else mine.approval(id, tool, input, detail(tool, input))
  while (!answered) {
    try {
      await Promise.race([answer, mine.hold()])
    } catch {
      if (!answered) await $.clock.sleep(500)
      // the dialog here stays
      if (!answered && !mine.linked) asks.get(id)?.answer(null)
    }
  }
  const a = await answer
  asks.delete(id)
  mine.over(id, a && 'allow' in a ? a.allow : a ? true : undefined)
  return a
}

/** It was answered here: Claude Code does not tell the hook that waits. */
function answeredHere(which: (a: Ask) => boolean) {
  if (planWaits) bridge?.over(planWaits)
  planWaits = null
  for (const a of [...asks.values()]) if (which(a)) a.answer(null)
}

async function pair($: any): Promise<string> {
  const home = (await $.env.get('TALKATIVE_HOME')) || `${await $.env.get('HOME')}/.talkative`
  try {
    const r = await $.process.run([`${home}/bin/talkative`, 'pair'], { timeoutMs: 15000 })
    return r.exitCode === 0 ? r.stdout : r.stderr || 'Pairing did not work. Run /talkative:setup.'
  } catch {
    return 'Talkative is not installed on this computer yet. Run /talkative:setup.'
  }
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    try {
      await $.command.register({ name: 'talkative-pair', description: 'Pair your iPhone: show the QR code, to you only' })
    } catch {}
    // only a session somebody sits at: not `claude -p`, not what T3 Code or an SDK runs
    if (e.isInteractive && e.surface === 'terminal') void link($)
    return started
  })
  on('command.run', { command: 'talkative-pair' }, async ($) => ({ text: await pair($), isTextDisplayOnly: true }))

  on('session.end', async ($, e, next) => {
    const was = bridge
    bridge = null
    forget()
    await was?.stop()
    // after a /clear or a resume the terminal goes on with another conversation
    if (was && (e.reason === 'clear' || e.reason === 'resume')) $.clock.after(300, () => void link($))
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined || !bridge) return next(e)
    const taken = dropped.indexOf(e.text)
    if (taken >= 0) {
      dropped.splice(taken, 1)
      void abort($, e.turnId)
      return next(e)
    }
    turn = e.turnId
    stopped = false
    const by = says.find((s) => s.text === e.text)
    if (by) says = says.filter((s) => s !== by)
    if (!session.title) session.title = titleOf(e.text)
    bridge.began(e.turnId, by ? [by.id] : [])
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const mine = bridge
    if (e.agentId !== undefined || !mine || e.turnId !== turn) return yield* next(e)
    if (session.model !== e.model) {
      session.model = e.model
      mine.changed()
    }
    const step = `${e.turnId}-${e.index}`
    let open: string | null = null
    const close = () => {
      if (open) mine.text(e.turnId, open, '', true)
      open = null
    }
    const answer = next(e)
    let piece = await answer.next()
    while (!piece.done) {
      const c = piece.value
      if (c.kind === 'text') {
        const msg = `${step}-${c.index}`
        if (msg !== open) close()
        open = msg
        mine.text(e.turnId, msg, c.text)
      } else if (c.kind === 'tool' || c.kind === 'stop') close()
      yield c
      piece = await answer.next()
    }
    close()
    piece.value.toolUses.forEach((u, i) => {
      if (u.name !== 'AskUserQuestion') mine.tool(e.turnId, `${step}-tool-${i}`, 'start', u.name, u.input)
    })
    return piece.value
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && bridge && e.turnId === turn) {
      turn = null
      answeredHere(() => true)
      const how = e.reason === 'answer' ? 'ok' : e.reason === 'aborted' ? 'stopped' : 'failed'
      bridge.done(e.turnId, how, how === 'failed' ? (e.reason === 'refusal' ? 'the model refused' : 'the request to the model failed') : undefined)
      // it takes no words before the turn is wholly over
      if (held.length) $.clock.after(50, () => turn === null && handOver())
    }
    return next(e)
  })

  on('session.state', async ($, e, next) => {
    if (e.status !== 'waiting') answeredHere(() => true)
    return next(e)
  })
  on('classic.UserPromptSubmit', async ($, e, next) => {
    modeIs(e.permission_mode)
    return next(e)
  })
  on('classic.PostToolUse', async ($, e, next) => {
    modeIs(e.permission_mode)
    // of several dialogs in a row, this one is over
    if (asks.size) {
      const input = JSON.stringify(e.tool_input)
      answeredHere((a) => a.tool === e.tool_name && a.input === input)
    }
    return next(e)
  })

  on('session.append', { door: 'tool-result' }, async ($, e, next) => {
    if (stopped && e.agentId === undefined) {
      const task = /running in background with ID: ([\w-]+)/.exec(JSON.stringify(e.message.content))
      if (task) void endTask($, task[1]!)
    }
    return next(e)
  })

  on('classic.Stop', async ($, e, next) => {
    bridge?.jobs((e.background_tasks ?? []).map((t) => ({ id: t.id, label: cut(t.description || t.command || t.type, 80) })))
    return next(e)
  })

  on('classic.PostToolBatch', async ($, e, next) => {
    if (e.agent_id === undefined && turn !== null && held.length) {
      handOver()
      // long enough to be in line before the next step
      await $.clock.sleep(50)
    }
    return next(e)
  })

  on('classic.PermissionRequest', async ($, e, next) => {
    modeIs(e.permission_mode)
    const a = await onPhone($, e.tool_name, e.tool_input)
    if (!a) return next(e)
    if ('answers' in a) return { decision: { behavior: 'allow', updatedInput: { ...(e.tool_input as object), answers: a.answers } } }
    // this one call, never a rule or a mode
    return { decision: a.allow ? { behavior: 'allow' } : { behavior: 'deny', message: 'The owner denied this.' } }
  })
}
