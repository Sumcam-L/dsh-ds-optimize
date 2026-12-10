/**
 * 会话级工具集：新会话选一次、之后锁死。
 *
 * 分组完全来自声明（见 src/groups.js）：
 *   ① 插件 package.json 的 `dsh.toolGroups`
 *   ② <DSH_PROFILE_DIR>/.dsh-ds-optimize/toolGroups.json 里的完整工具名清单
 *   ③ `mcp__<server>__xxx` → 组名 = <server>
 *   ④ 都没有 → `other`（「其他」）
 * 代码里没有任何名字前缀/动词表的猜测。
 *
 * 锁定的数据模型（v2，兼容 v1 的纯数组）：
 *   { "groups": ["uea"], "denyTools": ["read_page"] }
 *   - groups    = 保留哪些组
 *   - denyTools = 即使在保留的组里，也要单独关掉的工具
 *
 * 状态写 <DSH_PROFILE_DIR>/.dsh-ds-optimize/toolsets.json，按 sessionId 存；
 * `__default__` 是新会话的默认值。
 */

import { readFile, writeFile, mkdir, appendFile, stat, rename } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { groupOf, labelOf, initToolGroups, hasKnownGroup, OTHER } from './groups.js'

export { groupOf }

function profileDir() {
  const env = process.env.DSH_PROFILE_DIR || process.env.DSH_HOME
  if (env) return env
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return `${home}/.dsh/profiles/desktop`
}

function storePath() {
  return join(profileDir(), '.dsh-ds-optimize', 'toolsets.json')
}

/** 本插件状态目录（供路由写 endpoint、测试发现端口）。 */
export function dsOptStateDir() {
  return join(profileDir(), '.dsh-ds-optimize')
}

function debugPath() {
  return join(profileDir(), '.dsh-ds-optimize', 'debug.log')
}

async function log(msg) {
  if (!process.env.DSH_DS_OPT_DEBUG && !DEBUG_ALWAYS) return
  try {
    const p = debugPath()
    await mkdir(dirname(p), { recursive: true })
    try { const st = await stat(p); if (st.size > LOG_MAX_BYTES) await rename(p, p + '.1').catch(() => {}) } catch { /* 文件不存在等 */ }
    await appendFile(p, new Date().toISOString() + ' ' + msg + '\n', 'utf8')
  } catch { /* ignore */ }
}

const DEBUG_ALWAYS = false
const LOG_MAX_BYTES = 1_000_000

/** 把 UI/路由侧的动作也记进同一个 debug.log，便于定位「点了没反应」。 */
export async function debugLog(msg) {
  await log(msg)
}

let cache = null
let cacheMtime = 0

async function loadStore() {
  // 文件被外部改过（手工修、别的实例写、测试清理）就重读，别拿陈旧内存覆盖磁盘。
  try {
    const st = await stat(storePath())
    if (cache !== null && st.mtimeMs === cacheMtime) return cache
    cacheMtime = st.mtimeMs
    const raw = await readFile(storePath(), 'utf8')
    const parsed = JSON.parse(raw)
    cache = parsed && typeof parsed === 'object' ? parsed : {}
    return cache
  } catch {
    if (cache === null) cache = {}
    return cache
  }
}

const STORE_TTL_MS = 90 * 24 * 3600 * 1000
const STORE_MAX_SESSIONS = 1000

/** 清理过期/超量的会话条目（保留 __default__）。返回是否有改动。 */
function pruneStore(store) {
  const now = Date.now()
  let changed = false
  for (const k of Object.keys(store)) {
    if (k === '__default__') continue
    const ts = store[k]?.ts
    if (typeof ts === 'number' && now - ts > STORE_TTL_MS) { delete store[k]; changed = true }
  }
  let remaining = Object.keys(store).filter((k) => k !== '__default__')
  if (remaining.length > STORE_MAX_SESSIONS) {
    remaining.sort((a, b) => (store[a]?.ts ?? 0) - (store[b]?.ts ?? 0))
    for (const k of remaining.slice(0, remaining.length - STORE_MAX_SESSIONS)) { delete store[k]; changed = true }
  }
  return changed
}

let writeChain = Promise.resolve()

/**
 * 最近一次落盘的结果。错误以前被 `catch {}` 吞掉，于是「UI 说保存成功、磁盘没变、
 * 重启后设置回滚」完全无法诊断。这里只留一个不可变的快照，供路由暴露给设置页。
 */
let lastWrite = { at: 0, ok: null, error: null, bytes: 0 }

/** 最近一次 saveStore 的结果（诊断用；只读快照）。 */
export function lastStoreWrite() {
  return { ...lastWrite }
}

async function saveStore(store) {
  cache = store
  // 进程内串行避免并发写交错；磁盘 temp+rename 原子替换，避免读到半截文件。
  writeChain = writeChain.then(async () => {
    const at = Date.now()
    let bytes = 0
    try {
      pruneStore(store)
      const p = storePath()
      await mkdir(dirname(p), { recursive: true })
      const text = JSON.stringify(store, null, 1)
      bytes = text.length
      const tmp = p + '.tmp-' + Math.random().toString(36).slice(2, 8)
      await writeFile(tmp, text, 'utf8')
      await rename(tmp, p)
      const st = await stat(p)
      cacheMtime = st.mtimeMs
      lastWrite = { at, ok: true, error: null, bytes }
    } catch (e) {
      // 不再静默：内存已更新但磁盘没变，必须能从设置页看到原因。
      lastWrite = { at, ok: false, error: `${e?.code ?? ''} ${e?.message ?? e}`.trim().slice(0, 300), bytes }
      void log(`saveStore FAILED path=${storePath()} err=${lastWrite.error}`)
    }
  })
  return writeChain
}

/**
 * 当前可被 restrict 限制的工具名。
 *
 * 用公开 API `tools.definitions()`（无 scope = 全局层），**不用内部的 view()**：
 * `view` 不在 ToolsService 的公开声明里，之前那版在 pre-step 里拿到空数组就直接
 * 早退，导致锁定了却完全没生效。
 */
function restrictableNames(ctx, agent) {
  let defs = []
  try {
    defs = ctx.tools.definitions() ?? []
  } catch {
    defs = []
  }
  if (defs.length === 0) {
    try {
      defs = ctx.tools.definitions(agent) ?? []
    } catch {
      defs = []
    }
  }
  const out = []
  for (const d of defs) {
    const n = d?.name
    if (typeof n === 'string' && n !== '' && n !== 'run_code') out.push(n)
  }
  return [...new Set(out)].sort()
}

function groupsOf(names) {
  const map = new Map()
  for (const n of names) {
    const g = groupOf(n)
    const arr = map.get(g) ?? []
    arr.push(n)
    map.set(g, arr)
  }
  return [...map.entries()]
    .map(([g, tools]) => ({ group: g, label: labelOf(g), tools }))
    .sort((a, b) => b.tools.length - a.tools.length || a.group.localeCompare(b.group))
}

/**
 * 旧组名 → 新组名。
 *
 * 组名现在来自插件包名（`ue-asset` / `blender-plugin`），早期版本用的是手写短名
 * （`uea` / `blender` / `core`）。存档里留着的旧名字如果不迁移，会变成「一个都不匹配」，
 * 结果是把所有可限制工具全隐藏 —— 所以这里必须映射。
 */
const LEGACY_ALIASES = {
  uea: 'ue-asset',
  blender: 'blender-plugin',
  core: 'other',
  'ds-opt': 'ds-optimize',
  // 注意：不要再给 MCP 的组做别名。MCP 组名就是 server 名原样（unreal_editor 带下划线），
  // 早期误加了 'unreal_editor' → 'unreal-editor'，会造出一个根本不存在的组名。
}

function migrateGroup(name) {
  return LEGACY_ALIASES[name] ?? name
}

/** v1 的纯数组 = 只有 groups；v2 是对象。统一成 `{groups, denyTools}`。 */
export function normalizeLock(raw) {
  if (Array.isArray(raw)) return raw.length > 0 ? { groups: [...new Set(raw.map(migrateGroup))], denyTools: [] } : null
  if (raw && typeof raw === 'object') {
    const groups = Array.isArray(raw.groups)
      ? [...new Set(raw.groups.filter((g) => typeof g === 'string' && g !== '').map(migrateGroup))]
      : []
    const denyTools = Array.isArray(raw.denyTools) ? raw.denyTools.filter((t) => typeof t === 'string' && t !== '') : []
    if (groups.length === 0 && denyTools.length === 0) return null
    return { groups, denyTools }
  }
  return null
}

/** 已应用到 live agent 的 restrict：{dispose, key}；插件卸载时统一撤销。 */
const LIVE = new Map()

/** 当前 agent 视角下仍注册着的工具名，用于过滤 deny。 */
export function liveNames(ctx, agent) {
  // 全局层与「该 agent 的作用域」必须合并：预设里嵌套声明的工具（例如 pwsh）只出现在
  // 作用域层，只看全局层会把它当未知名字滤掉，deny 就永远落不到它身上。
  const out = new Set()
  let seen = false
  const add = (defs) => {
    if (!Array.isArray(defs)) return
    seen = true
    for (const d of defs) {
      const n = d?.name
      if (typeof n === 'string' && n !== '') out.add(n)
    }
  }
  try { add(ctx.tools.definitions()) } catch { /* ignore */ }
  if (agent !== undefined) {
    try { add(ctx.tools.definitions(agent)) } catch { /* ignore */ }
  }
  return seen ? out : null
}

export function applyRestrict(ctx, agent, deny) {
  const prev = LIVE.get(agent)
  if (prev !== undefined) {
    try { prev.dispose() } catch { /* ignore */ }
    LIVE.delete(agent)
  }
  if (deny.length === 0) return undefined
  // restrict 对未知名字整体 throw；先滤掉已不再注册的名字，避免一个失效名字让整锁静默失效。
  const known = liveNames(ctx, agent)
  const effective = known === null ? deny : deny.filter((n) => known.has(n))
  if (effective.length === 0) return undefined
  const dispose = agent.ctx.tools.restrict({ deny: effective })
  LIVE.set(agent, { dispose, key: deny.join('|') })
  return dispose
}

export function installToolset(ctx) {
  initToolGroups(ctx, restrictableNames(ctx, undefined))
  // 预热缓存：下面的 turn/start 监听必须是同步的，不能 await。
  void loadStore()

  ctx.effect(() => () => {
    for (const { dispose } of LIVE.values()) {
      try { dispose() } catch { /* ignore */ }
    }
    LIVE.clear()
  }, 'dsh-ds-optimize: release live toolset restrictions')

  // ① 新 agent：有锁定就立刻 restrict（同步优先，缓存温了就当场生效）
  ctx.on('agent/created', ({ agent }) => {
    const sessionId = agent?.session?.id
    if (sessionId === undefined) return

    const run = (store) => {
      const own = normalizeLock(store[sessionId])
      const dflt = normalizeLock(store[DEFAULT_KEY])
      const locked = own ?? dflt
      if (locked === null) return
      const deny = expandDenied(ctx, locked)
      if (deny.length === 0) return
      try {
        const disposed = applyRestrict(ctx, agent, deny)
        if (disposed !== undefined) void log(`agent/created applied session=${sessionId} deny=${deny.length}`)
      } catch (e) {
        void log(`agent/created FAILED session=${sessionId} err=${e?.message ?? e}`)
      }
    }

    if (cache !== null) { run(cache); return }
    void loadStore().then(run)
  })

  // ①a' 关键：turn/start 同步应用。
  //
  // agent-loop 的顺序是：
  //   session.append('turn/start') → preStep() 里先 tools.resolve() 再走 agent/pre-step 瀑布
  // 也就是说 pre-step 里再 restrict 已经晚了 —— 那一步的工具集和 system prompt 已经组装完。
  // turn/start 在 resolve 之前，且 restrict 是同步的，所以这里才是唯一能影响"第一步"的位置。
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/start') return
    const store = cache
    if (store === null) return
    const sessionId = session?.id
    if (sessionId === undefined) return
    const locked = normalizeLock(store[sessionId]) ?? normalizeLock(store[DEFAULT_KEY])
    if (locked === null) return

    const agent = ctx.agents?.get?.(sessionId) ?? undefined
    if (agent === undefined) return

    const deny = expandDenied(ctx, locked)
    if (deny.length === 0) return
    // 每轮重算：锁定后新注册的工具会进 deny；与上次相同则跳过，避免无谓 churn。
    const key = deny.join('|')
    if (LIVE.get(agent)?.key === key) return
    try {
      applyRestrict(ctx, agent, deny)
      void log(`turn/start applied session=${sessionId} deny=${deny.length}`)
    } catch (e) {
      void log(`turn/start FAILED session=${sessionId} err=${e?.message ?? e}`)
    }
  })

  // ①b 兜底：agent 可能在锁定之前就已创建（比如先建会话再点锁定），
  //    所以每一步开始前再检查一次，尚未应用过的 agent 就地 restrict。
  const applied = new WeakSet()
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    const sessionId = agent?.session?.id
    if (sessionId === undefined || applied.has(agent)) return decision

    const store = await loadStore()
    const locked = normalizeLock(store[sessionId])
    if (locked === null) return decision

    const deny = expandDenied(ctx, locked)
    await log(`pre-step session=${sessionId} locked=${JSON.stringify(locked)} deny=${deny.length}`)
    if (deny.length === 0) { applied.add(agent); return decision }

    applied.add(agent)
    try {
      const disposed = applyRestrict(ctx, agent, deny)
      if (disposed !== undefined) await log(`pre-step applied session=${sessionId} deny=${deny.length}`)
    } catch (e) {
      applied.delete(agent)
      await log(`pre-step FAILED session=${sessionId} err=${e?.message ?? e}`)
    }
    return decision
  })

  // ② /toolset 命令
  ctx.inject(['commands'], (c) => {
    c.commands.register({
      name: 'toolset',
      description: '选择本会话启用的工具组（可随时修改；修改会使缓存失效）',
      input: { hint: '[组名,组名…|all]' },
      handler: async ({ agent, rawInput }) => {
        const sessionId = agent?.session?.id
        if (sessionId === undefined) return { kind: 'error', text: 'no session' }

        const store = await loadStore()
        const own = normalizeLock(store[sessionId])
        const dflt = normalizeLock(store[DEFAULT_KEY])
        const locked = own ?? dflt ?? undefined
        const names = restrictableNames(ctx, agent)
        const groups = groupsOf(names)
        const input = String(rawInput ?? '').trim()

        if (input === '') {
          const lines = [
            own !== null
              ? `本会话工具集：${own.groups.join(', ')}${own.denyTools.length > 0 ? `（另关 ${own.denyTools.length} 个）` : ''}（可随时修改）`
              : dflt !== null
                ? `本会话工具集：继承默认 → ${dflt.groups.join(', ')}（可随时修改）`
                : '本会话工具集：未设置（默认全保留）',
            '',
            '可用组（按工具数排序）：',
            ...groups.slice(0, 20).map((g) => `  ${String(g.label ?? g.group).padEnd(14)} ${String(g.tools.length).padStart(3)} 个  (${g.group})`),
            '',
            '用法：/toolset uea,其他   或   /toolset all',
          ]
          return { kind: 'success', text: lines.join('\n') }
        }

        const wanted = input.toLowerCase() === 'all'
          ? groups.map((g) => g.group)
          : input.split(/[,，\s]+/).map((s) => migrateGroup(s.trim())).filter((s) => s !== '')

        const known = new Set(groups.map((g) => g.group))
        const unknown = wanted.filter((g) => !known.has(g))
        if (unknown.length > 0) {
          return {
            kind: 'error',
            text: `未知的组：${unknown.join(', ')}。可用：${[...known].join(', ')}`,
          }
        }

        const lock = { groups: wanted, denyTools: [] }
        store[sessionId] = { ...lock, ts: Date.now() } // 只锁本会话；默认值归设置页
        await saveStore(store)

        const deny = expandDenied(ctx, lock)
        applyRestrict(ctx, agent, deny)

        return {
          kind: 'success',
          text: `工具集已应用为 [${wanted.join(', ')}]，隐藏 ${deny.length} 个工具。下次请求生效；修改会使本会话 KV 缓存前缀失效。`,
        }
      },
    })
  })
}

// ── 供 Web 路由复用的导出 ────────────────────────────────────────────────────

/** 全局（无 agent）可见的工具分组。 */
export function listGroups(ctx) {
  initToolGroups(ctx, restrictableNames(ctx, undefined))
  const names = restrictableNames(ctx, undefined)
  return groupsOf(names)
}

const DEFAULT_KEY = '__default__'

/** 该会话生效的锁定：自己的条目优先，否则继承 __default__。 */
export async function readLock(sessionId) {
  const store = await loadStore()
  return normalizeLock(store[sessionId]) ?? normalizeLock(store[DEFAULT_KEY])
}

/** 该会话是不是「自己显式设过」，还是继承来的。 */
export async function readOwnLock(sessionId) {
  const store = await loadStore()
  return normalizeLock(store[sessionId])
}

export async function writeLock(sessionId, lock, alsoDefault = true) {
  const store = await loadStore()
  const normalized = normalizeLock(lock) ?? { groups: [], denyTools: [] }
  const entry = { ...normalized, ts: Date.now() }
  if (sessionId !== '') store[sessionId] = entry
  if (alsoDefault) store[DEFAULT_KEY] = entry
  await saveStore(store)
}

/** 只读默认值（设置页用）。 */
export async function readDefault() {
  const store = await loadStore()
  return normalizeLock(store[DEFAULT_KEY])
}

/** 只改默认值（设置页用），不动任何会话自己的锁定。 */
export async function writeDefault(lock) {
  const store = await loadStore()
  store[DEFAULT_KEY] = { ...(normalizeLock(lock) ?? { groups: [], denyTools: [] }), ts: Date.now() }
  await saveStore(store)
}

/**
 * 未选中组里的工具名 + 组内被单独关掉的工具 —— 用 deny 而不是 allow。
 *
 * allow 的语义是「只保留这些」，一旦我们的枚举漏掉某个全局工具（例如条件注册的
 * plugin_manager），它就会被误隐藏。deny 只点名要移除的，漏掉的保持可见，安全得多。
 */
export function expandDenied(ctx, lock) {
  const names = restrictableNames(ctx, undefined)
  const groups = Array.isArray(lock?.groups) ? lock.groups : []
  const denyTools = new Set(Array.isArray(lock?.denyTools) ? lock.denyTools : [])
  // 未归属任何组的工具（新注册、扫描未覆盖）不参与 groups deny：groupOf 会把它归到
  // other 从而被静默隐藏，违背「漏掉的保持可见」的 fail-open 契约。显式 denyTools 仍然生效。
  return names.filter((n) => denyTools.has(n) || (hasKnownGroup(n) && !groups.includes(groupOf(n))))
}

/** 把组名展开成具体工具名（用于展示"会保留多少个"）。 */
export function expandGroups(ctx, wanted) {
  const names = restrictableNames(ctx, undefined)
  return names.filter((n) => wanted.includes(groupOf(n)))
}

/** 无 agent 场景下把组名展开成具体工具名（供 Web 路由 dry-run）。 */
export function expandForGroups(ctx, wanted) {
  const names = restrictableNames(ctx, undefined)
  return names.filter((n) => wanted.includes(groupOf(n)))
}
