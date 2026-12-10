/**
 * Web 路由：给「工具集选择」UI 提供读写入口。
 *
 * 客户端不能直接调用宿主服务，所以开 HTTP 路由：
 *   GET  /ds-opt/toolset?session=<id>  → { groups, locked, own, default }
 *   POST /ds-opt/toolset               → body { sessionId, groups, denyTools } → 写本会话锁定
 *   GET  /ds-opt/settings              → { groups, default, plugin }（设置页用）
 *   POST /ds-opt/settings              → body { groups?, denyTools?, plugin? }
 */

import {
  listGroups, readLock, readOwnLock, writeLock, expandGroups, expandForGroups,
  readDefault, writeDefault, debugLog, dsOptStateDir, lastStoreWrite, applyRestrict, expandDenied,
} from './toolset.js'
import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DEFAULTS, CONFIG_KEYS } from './defaults.js'
import { lastScanError, sourceOf, isScanPending } from './groups.js'
import { bashTimings } from './bash-native.js'
import { requestLog } from './request-monitor.js'
import { condensedLog } from './condense-log.js'
import { deriveLog } from './derive-patch.js'
import { appendixDebug } from './appendix.js'

const BASE = '/ds-opt/toolset'
const SETTINGS = '/ds-opt/settings'
const REQUESTS = '/ds-opt/requests'
const CONDENSED = '/ds-opt/condensed'
const DERIVE = '/ds-opt/derive'

function send(res, status, body) {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(text)
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** POST 必须是 application/json：挡掉跨站 text/plain 表单 CSRF。 */
export function isJsonPost(req) {
  return String(req.headers['content-type'] ?? '').toLowerCase().includes('application/json')
}

/** 浏览器跨站 POST 会带 foreign Origin；同源/无 Origin（本地客户端、测试）放行。 */
export function sameOrigin(c, req) {
  const origin = req.headers.origin
  if (origin === undefined || origin === null || origin === '') return true
  let allowed = null
  try { allowed = c.webServer.getOrigin() } catch { allowed = null }
  return allowed === null || origin === allowed
}

/** 组列表带上成员工具名，UI 可以展开看每组到底有什么，并单独关掉某几个。 */
function groupPayload(c) {
  return listGroups(c).map((g) => ({ name: g.group, label: g.label, count: g.tools.length, tools: g.tools }))
}

/** 当前插件生效配置 + 设置页能不能写回。 */
function pluginConfigOf(c) {
  const ce = c.get?.('configEditor') ?? c.configEditor
  if (ce === undefined || ce === null) {
    return { available: false, config: { ...DEFAULTS } }
  }
  try {
    const item = ce.configuration().find((x) => x?.entry?.options?.id === 'ds-opt')
    return { available: true, config: { ...DEFAULTS, ...(item?.entry?.options?.config ?? {}) } }
  } catch {
    return { available: false, config: { ...DEFAULTS } }
  }
}

/**
 * 校验并归一化 { groups, denyTools }。
 *
 * 组是**会消失的**：MCP server 断开、插件卸载之后，它那一组就没了。存档里还留着旧名字时，
 * 直接 400 会把用户卡死（连别的组都改不了），所以这里把不存在的组**丢掉并如实回报**，
 * 只有当丢完之后一个有效组都不剩才报错。
 */
function parseLock(c, body) {
  const all = listGroups(c)
  const knownGroups = new Set(all.map((g) => g.group))
  const knownTools = new Set(all.flatMap((g) => g.tools))

  const rawGroups = Array.isArray(body?.groups) ? body.groups.filter((g) => typeof g === 'string' && g !== '') : []
  const groups = [...new Set(rawGroups.filter((g) => knownGroups.has(g)))]
  const droppedGroups = [...new Set(rawGroups.filter((g) => !knownGroups.has(g)))]

  if (groups.length === 0) {
    return {
      error: droppedGroups.length > 0
        ? `没有有效的组（这些组已不存在：${droppedGroups.join(', ')}）`
        : 'groups required',
    }
  }

  const rawDeny = Array.isArray(body?.denyTools) ? body.denyTools.filter((t) => typeof t === 'string' && t !== '') : []
  // 不做存在性过滤：预设作用域里注册的工具（如 pwsh）不在全局分组清单里，滤掉就等于
  // 「用户点了但设置没保存」。真正未知的名字由 applyRestrict 兜底滤除。
  const denyTools = [...new Set(rawDeny)]
  const droppedTools = [...new Set(rawDeny.filter((t) => !knownTools.has(t)))]

  return { lock: { groups, denyTools }, droppedGroups, droppedTools }
}

/** 把存档里的组名按「当前实际存在的组」过滤，并回报失效的那些。 */
function pruneLock(lock, knownGroups) {
  if (lock === null || lock === undefined) return { lock: null, stale: [] }
  const groups = Array.isArray(lock.groups) ? lock.groups : []
  const kept = groups.filter((g) => knownGroups.has(g))
  const stale = groups.filter((g) => !knownGroups.has(g))
  return { lock: { groups: kept, denyTools: Array.isArray(lock.denyTools) ? lock.denyTools : [] }, stale }
}

function countKept(c, lock) {
  const keep = new Set(expandGroups(c, lock.groups))
  for (const t of lock.denyTools) keep.delete(t)
  return keep.size
}



/** 注册「请求内容」查询：监控面板用，只读。 */
function installRequestRoute(c) {
  c.effect(() => c.webServer.register({
    kind: 'exact',
    path: REQUESTS,
    async handler(req, res) {
      try {
        if (req.method !== 'GET') { send(res, 405, { error: 'method not allowed' }); return }
        const url = new URL(req.url ?? REQUESTS, 'http://localhost')
        const sessionId = url.searchParams.get('session') ?? ''
        send(res, 200, { items: requestLog(sessionId) })
      } catch (e) {
        send(res, 500, { error: String(e?.message ?? e).slice(0, 200) })
      }
    },
  }))
}

function installCondensedRoute(c) {
  c.effect(() => c.webServer.register({
    kind: 'exact',
    path: CONDENSED,
    async handler(req, res) {
      try {
        if (req.method !== 'GET') { send(res, 405, { error: 'method not allowed' }); return }
        const url = new URL(req.url ?? CONDENSED, 'http://localhost')
        const sessionId = url.searchParams.get('session') ?? ''
        send(res, 200, { items: condensedLog(sessionId) })
      } catch (e) {
        send(res, 500, { error: String(e?.message ?? e).slice(0, 200) })
      }
    },
  }))
}

function installDeriveRoute(c) {
  c.effect(() => c.webServer.register({
    kind: 'exact',
    path: DERIVE,
    async handler(req, res) {
      try {
        if (req.method !== 'GET') { send(res, 405, { error: 'method not allowed' }); return }
        const url = new URL(req.url ?? DERIVE, 'http://localhost')
        const sessionId = url.searchParams.get('session') ?? ''
        send(res, 200, { items: ({ calls: deriveLog(), appendix: appendixDebug(sessionId) }) })
      } catch (e) {
        send(res, 500, { error: String(e?.message ?? e).slice(0, 200) })
      }
    },
  }))
}

export function installToolsetRoute(ctx) {
  ctx.inject(['webServer', 'tools'], (c) => {
    installRequestRoute(c)

    installCondensedRoute(c)


    installDeriveRoute(c)
    c.effect(() => c.webServer.register({
      kind: 'exact',
      path: BASE,
      async handler(req, res) {
        try {
          if (req.method === 'GET') {
            const url = new URL(req.url ?? BASE, 'http://localhost')
            const sessionId = url.searchParams.get('session') ?? ''
            const groups = groupPayload(c)
            const knownGroups = new Set(groups.map((g) => g.name))
            const rawLocked = sessionId === '' ? null : await readLock(sessionId)
            const rawOwn = sessionId === '' ? null : await readOwnLock(sessionId)
            const prunedLocked = pruneLock(rawLocked, knownGroups)
            const prunedOwn = pruneLock(rawOwn, knownGroups)
            const locked = prunedLocked.lock
            const own = prunedOwn.lock
            const stale = [...new Set([...prunedLocked.stale, ...prunedOwn.stale])]
            const dflt = pruneLock(await readDefault(), knownGroups).lock
            const dry = url.searchParams.get('dry') === '1'
            const allow = dry && locked !== null ? expandForGroups(c, locked.groups) : undefined
            void debugLog(`route GET session=${sessionId} groups=${groups.length} locked=${JSON.stringify(locked)} own=${JSON.stringify(own)}`)
            send(res, 200, {
              groups,
              locked,
              own,
              stale,
              default: dflt,
              ...(dry ? { allowCount: allow?.length ?? 0, allowSample: (allow ?? []).slice(0, 8) } : {}),
            })
            return
          }

          if (req.method === 'POST') {
            if (!isJsonPost(req)) { send(res, 415, { error: 'content-type must be application/json' }); return }
            if (!sameOrigin(c, req)) { send(res, 403, { error: 'cross-origin request blocked' }); return }
            const raw = await readBody(req)
            let body
            try {
              body = JSON.parse(raw)
            } catch {
              send(res, 400, { error: 'invalid json' })
              return
            }
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
            if (sessionId === '') {
              send(res, 400, { error: 'sessionId required' })
              return
            }
            // 随时可改：记录是否已有本会话选择，供 UI 提示缓存失效
            const previous = await readOwnLock(sessionId)
            const parsed = parseLock(c, body)
            if (parsed.error !== undefined) {
              send(res, 400, { error: parsed.error })
              return
            }
            // 只锁本会话：默认值由「设置 → DS 优化」独占，避免点一次会话锁定就把默认改掉
            await writeLock(sessionId, parsed.lock, false)
            // 即时应用：只靠下一轮 turn/start 生效，长回合里就等于「点了没反应」。
            // 拿不到 live agent（会话未驻留）就安静跳过，turn/start 仍会兜底。
            let appliedNow = false
            try {
              const agents = c.get?.('agents') ?? c.agents
              const agent = agents?.get?.(sessionId)
              if (agent !== undefined && agent !== null) {
                applyRestrict(c, agent, expandDenied(c, parsed.lock))
                appliedNow = true
              }
            } catch (e) {
              void debugLog(`route POST apply FAILED session=${sessionId} err=${e?.message ?? e}`)
            }
            const toolCount = countKept(c, parsed.lock)
            void debugLog(`route POST session=${sessionId} lock=${JSON.stringify(parsed.lock)} toolCount=${toolCount} dropped=${JSON.stringify(parsed.droppedGroups)}`)
            send(res, 200, {
              ok: true, ...parsed.lock, toolCount, appliedNow,
              replaced: previous !== null,
              droppedGroups: parsed.droppedGroups,
              droppedTools: parsed.droppedTools,
            })
            return
          }

          send(res, 405, { error: 'method not allowed' })
        } catch (err) {
          send(res, 500, { error: err?.message ?? String(err) })
        }
      },
    }), 'dsh-ds-optimize: toolset route')

    c.effect(() => c.webServer.register({
      kind: 'exact',
      path: SETTINGS,
      async handler(req, res) {
        try {
          if (req.method === 'GET') {
            const groups = groupPayload(c)
            const knownGroups = new Set(groups.map((g) => g.name))
            const rawDefault = await readDefault()
            const prunedDefault = pruneLock(rawDefault, knownGroups)
            const dflt = prunedDefault.lock
            const plugin = pluginConfigOf(c)
            send(res, 200, {
              groups,
              default: dflt,
              stale: prunedDefault.stale,
              plugin: plugin.config,
              pluginWritable: plugin.available,
              scanError: lastScanError(),
              scanPending: isScanPending(),
              sources: Object.fromEntries(groups.flatMap((g) => g.tools.map((t) => [t, sourceOf(t)]))),
              storeWrite: lastStoreWrite(),
              bashTiming: bashTimings(),
            })
            return
          }
          if (req.method === 'POST') {
            if (!isJsonPost(req)) { send(res, 415, { error: 'content-type must be application/json' }); return }
            if (!sameOrigin(c, req)) { send(res, 403, { error: 'cross-origin request blocked' }); return }
            const raw = await readBody(req)
            let body
            try {
              body = JSON.parse(raw)
            } catch {
              send(res, 400, { error: 'invalid json' })
              return
            }

            let droppedGroups = []
            let droppedTools = []
            // ① 默认工具集（本插件自己的 JSON store）
            if (body?.groups !== undefined) {
              const parsed = parseLock(c, body)
              if (parsed.error !== undefined) {
                send(res, 400, { error: parsed.error })
                return
              }
              await writeDefault(parsed.lock)
              void debugLog(`route POST settings lock=${JSON.stringify(parsed.lock)} dropped=${JSON.stringify(parsed.droppedGroups)}`)
              droppedGroups = parsed.droppedGroups
              droppedTools = parsed.droppedTools
            }

            // ② 插件配置（写回 profile patch，走 Loader 热重载）
            let pluginPatch = null
            if (body?.plugin !== undefined && typeof body.plugin === 'object' && body.plugin !== null) {
              pluginPatch = {}
              for (const k of CONFIG_KEYS) {
                if (body.plugin[k] === undefined) continue
                if (typeof DEFAULTS[k] === 'boolean') {
                  const v = body.plugin[k]
                  pluginPatch[k] = typeof v === 'string' ? !['false', '0', 'no', 'off', ''].includes(v.toLowerCase()) : Boolean(v)
                } else if (typeof DEFAULTS[k] === 'string') {
                  pluginPatch[k] = String(body.plugin[k])
                } else {
                  const n = Number(body.plugin[k])
                  if (!Number.isFinite(n) || n <= 0) { send(res, 400, { error: `invalid numeric config: ${k}` }); return }
                  pluginPatch[k] = n
                }
              }
            }

            if (pluginPatch !== null) {
              const ce = c.get?.('configEditor') ?? c.configEditor
              if (ce === undefined || ce === null) {
                send(res, 501, { error: 'configEditor 不可用，无法写回插件配置（工具集默认值已保存）' })
                return
              }
              const item = ce.configuration().find((x) => x?.entry?.options?.id === 'ds-opt')
              if (item === undefined) {
                send(res, 404, { error: '找不到 ds-opt 配置项' })
                return
              }
              // 先回包：edit 会触发热重载，把本插件的路由一起卸掉。
              send(res, 200, { ok: true, plugin: pluginPatch, reloading: true })
              setTimeout(() => {
                ce.edit(item.entry, (current) => ({ ...current, ...pluginPatch }))
                  .then(() => debugLog(`route POST settings plugin=${JSON.stringify(pluginPatch)} applied`))
                  .catch((err) => debugLog(`route POST settings plugin FAILED ${err?.message ?? err}`))
              }, 80)
              return
            }

            send(res, 200, { ok: true, droppedGroups, droppedTools })
            return
          }
          send(res, 405, { error: 'method not allowed' })
        } catch (err) {
          send(res, 500, { error: err?.message ?? String(err) })
        }
      },
    }), 'dsh-ds-optimize: settings route')

    // 落盘当前监听 origin，供测试/外部发现端口（端口每次启动会变）。
    try {
      const origin = c.webServer.getOrigin()
      const ep = join(dsOptStateDir(), 'endpoint.json')
      void mkdir(dirname(ep), { recursive: true }).then(() => writeFile(ep, JSON.stringify({ origin }), 'utf8')).catch(() => {})
    } catch { /* 尚未监听等 */ }
  })
}
