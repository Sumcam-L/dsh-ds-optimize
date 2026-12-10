/**
 * 进度闸门（原「播报闸门」/silence gate）。
 *
 * 触发条件：连续 N 步只调工具、没有任何 assistant 文字。
 * 触发动作：**注入一段状态快照**（当前 todo 清单 + 最近一条用户要求 + 走到了第几步），
 * 而不是只催「说两句」。理由是长任务里模型真正缺的是「我在哪、原话要我干什么」，
 * 不是「请汇报」。
 *
 * 额外维度（同一条闸门、共用每轮配额）：
 * - 本回合已连续若干步但**还没有 todo**：注入里带一句提示，若为多步任务先写清单。
 *
 * 不再做收尾拦截：曾经在 turn-stopping 时 steer 一条「继续」，但模型只要在正文里多说两句
 * 就会被误判成「想收尾」，于是又白开一轮。去掉之后，注入只在真正需要时提供状态，
 * 模型自然继续；若它确实停下，说明这一轮本来就该结束。
 */

const STATE = new Map() // sessionId -> state
/** 待注入到「最后一条思考末尾」的进度快照；下一次 deriveMessages 时取走并清空。 */
const PENDING_APPENDIX = new Map()

/** 登记一条待注入的进度附录（下一步请求时写进模型自己的思考末尾）。 */
export function setProgressAppendix(sessionId, text) {
  if (typeof sessionId !== 'string') return
  if (typeof text !== 'string' || text === '') PENDING_APPENDIX.delete(sessionId)
  else PENDING_APPENDIX.set(sessionId, text)
}

/** 供 deriveMessages 补丁调用：取出（并清空）本会话待注入的进度附录。 */
export function takeProgressAppendix(sessionId) {
  if (typeof sessionId !== 'string') return null
  const text = PENDING_APPENDIX.get(sessionId)
  if (text === undefined) return null
  PENDING_APPENDIX.delete(sessionId)
  return text
}

/** 清掉未消费的附录（回合结束时调用，避免串到下一轮）。 */
export function clearProgressAppendix(sessionId) {
  if (typeof sessionId === 'string') PENDING_APPENDIX.delete(sessionId)
}

const USER_TEXT_MAX = 240
const TODO_MAX_SHOWN = 8

let logFn = null
export function setProgressLogger(fn) {
  logFn = fn
}

function note(msg) {
  try {
    logFn?.(msg)
  } catch {
    /* 日志失败不影响主流程 */
  }
}

export function createProgressState() {
  return {
    toolSteps: 0,
    turn: 0,
    nudges: 0,
    nudge: null,
    last: null,
    todos: null,
    todoTurn: null,
    todoWritten: false,
    latestUser: null,
  }
}

function stateOf(session) {
  const id = session?.id ?? 'unknown'
  let s = STATE.get(id)
  if (s === undefined) {
    s = createProgressState()
    STATE.set(id, s)
  }
  return s
}

/** 取消息里的纯文本（拼所有 text 块）。 */
function textOfMessage(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim()
}

/** 我们自己注入的消息不得被当成「用户要求」。 */
function isOwnNotice(message) {
  const kind = message?.source?.kind
  return typeof kind === 'string' && kind.startsWith('ds-opt')
}

function oneLine(text, max) {
  const flat = String(text).replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat
}

export function foldProgressEvent(s, event) {
  if (event?.type === 'turn/start') {
    s.toolSteps = 0
    s.turn = event.data?.turn ?? s.turn
    s.nudges = 0
    s.nudge = null
    s.last = null
    s.todoWritten = false
    return s
  }
  if (event?.type === 'user/message') {
    const message = event.data?.message
    if (!isOwnNotice(message)) {
      const text = textOfMessage(message)
      if (text !== '') s.latestUser = oneLine(text, USER_TEXT_MAX)
    }
    return s
  }
  if (event?.type === 'todo/write') {
    const todos = event.data?.todos
    s.todos = Array.isArray(todos) ? todos : null
    s.todoTurn = event.data?.turn ?? s.turn ?? null
    s.todoWritten = true
    return s
  }
  if (event?.type !== 'assistant/message') return s
  const content = event.data?.message?.content ?? []
  const hasText = content.some((b) => b.type === 'text' && (b.text ?? '').trim() !== '')
  const hasTool = content.some((b) => b.type === 'tool-call')
  s.last = { turn: event.data?.turn, step: event.data?.step, hasText, hasTool }
  if (hasText) { s.toolSteps = 0; return s }
  if (hasTool) s.toolSteps += 1
  return s
}

/** 判定这一步是否该注入；该注入则更新计数并记录位置。每轮上限 progressMaxPerTurn。 */
export function evaluateNudge(s, cfg, turn, step) {
  if (step === 1) return false
  if (s.nudges >= cfg.progressMaxPerTurn) return false
  if (s.toolSteps < cfg.progressSteps) return false
  s.nudges += 1
  s.toolSteps = 0
  s.nudge = { turn, step }
  return true
}

/** 状态标记：勾 / 箭头 / 空白。只在这里定义一次，避免两处格式漂移。 */
export function markOf(status) {
  return status === 'completed' ? '✔' : status === 'in_progress' ? '▸' : ' '
}

function formatTodos(todos) {
  if (!Array.isArray(todos) || todos.length === 0) return []
  const lines = []
  for (const t of todos.slice(0, TODO_MAX_SHOWN)) {
    lines.push(`- [${markOf(t?.status)}] ${oneLine(t?.content ?? '', 90)}`)
  }
  if (todos.length > TODO_MAX_SHOWN) lines.push(`- …共 ${todos.length} 条`)
  const done = todos.filter((t) => t?.status === 'completed').length
  const doing = todos.filter((t) => t?.status === 'in_progress').length
  lines.push(`（${done}/${todos.length} 完成，${doing} 进行中）`)
  return lines
}


/** 组装注入正文：状态快照 + 汇报要求，不是新任务。 */
export function buildStateNotice(s, opts) {
  const lines = ['【进度同步，不是新任务】']
  if (typeof s.latestUser === 'string' && s.latestUser !== '') {
    lines.push(`最近用户要求：${s.latestUser}`)
  }
  const todoLines = formatTodos(s.todos)
  const stale = s.todoTurn !== null && s.turn !== null && s.todoTurn !== s.turn
  if (todoLines.length > 0) {
    lines.push(stale ? `当前任务清单（第 ${s.todoTurn} 回合写的，可能已过期）：` : '当前任务清单：', ...todoLines)
  } else {
    lines.push('当前任务清单：空（本回合尚未写入）。')
    if (s.toolSteps >= 0 && opts?.suggestTodo === true) {
      lines.push('若这是多步任务，先用 todo_write 写 3–6 条可验证步骤（第一条 in_progress）；单步任务忽略此句。')
    }
  }
  lines.push(`进度：本回合第 ${opts?.step ?? '?'} 步，已连续 ${opts?.toolSteps ?? '?'} 步只调工具。`)
  lines.push('据上面继续执行；清单有变化就立刻 todo_write 更新，不要攒到最后一次性更新。')
  if (opts?.report !== false) {
    // 不再要求「先写 N 行再继续」：那种写法会把模型推向「说完就收尾」。
    // 只要求它边干边用一句话交代，避免长解释。
    lines.push('继续动手，不要停在汇报上；需要说明就用一句话。')
  }
  return lines.join('\n')
}



/**
 * 找最近一条「带推理块」的 assistant 消息。
 * 进度提示现在走投影追加到它自己的思考末尾——不新建消息、不用 user 身份。
 */
function lastReasoningSeq(session) {
  const nodes = session?.surface?.nodes ?? []
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const ev = typeof session.eventAt === 'function' ? session.eventAt(nodes[i]) : undefined
    if (ev?.type !== 'assistant/message') continue
    const blocks = ev.data?.message?.content
    if (!Array.isArray(blocks)) continue
    if (blocks.some((b) => b?.type === 'reasoning' && typeof b.text === 'string' && b.text !== '')) return ev.seq
  }
  return null
}

export function installProgressGate(ctx, cfg) {
  // ① 折叠：步数、todo、最近用户要求
  ctx.on('session/event', (session, event) => {
    if (event?.type === 'turn/end') { STATE.delete(session?.id ?? 'unknown'); return }
    foldProgressEvent(stateOf(session), event)
  })

  // ② 触发：pre-step 里把状态快照塞进这一步的消息
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision?.kind === 'reject') return decision
    const { agent, step, signal } = payload
    if (signal?.aborted) return decision
    if (step === 1) return decision

    const s = stateOf(agent?.session)
    const toolSteps = s.toolSteps
    if (!evaluateNudge(s, cfg, payload.turn, step)) return decision
    note(`progress sync session=${agent?.session?.id} turn=${payload.turn} step=${step} n=${s.nudges} todo=${s.todos === null ? 'none' : s.todos.length}`)

    const text = buildStateNotice(s, {
      step,
      toolSteps,
      suggestTodo: cfg.todoNudge !== false && s.todos === null,
      report: true,
    })
    // 主体是模型自己：写进「它这一步看到的最后一条思考末尾」（deriveMessages 补丁负责落笔），
    // 不走投影 —— 投影在老会话里永远不生效。
    const sessionId = agent?.session?.id
    if (typeof sessionId !== 'string') return decision
    setProgressAppendix(sessionId, text)
    return decision
  })

}

/** 供 todo_read 用：某会话最近一次 todo 写入结果（没有则 null）。 */
export function todosOf(sessionId) {
  return STATE.get(sessionId)?.todos ?? null
}

/** 供 todo_read 用：某会话最近一次 todo 写入所在的回合。 */
export function todoTurnOf(sessionId) {
  return STATE.get(sessionId)?.todoTurn ?? null
}

/** 供 todo_read 用：某会话当前回合号（闸门自己折叠 turn/start 得到）。 */
export function currentTurnOf(sessionId) {
  return STATE.get(sessionId)?.turn ?? null
}
