/**
 * 工具分组 —— 全部来自「能查到的事实」，不做名字前缀猜测。
 *
 * 归属判定优先级：
 *   ① 插件自己声明：package.json 的 `dsh.toolGroups`
 *         { "dsh": { "toolGroups": { "ds-opt": ["list_funcs"] } } }
 *   ② 本地补声明：<DSH_PROFILE_DIR>/.dsh-ds-optimize/toolGroups.json（完整工具名清单，可选）
 *   ③ 读插件源码：顺着插件入口文件 + 相对 import 递归，找 `name: 'xxx'` 的注册语句，
 *      命中真实工具名的，就归到该插件（组名 = 包名去掉 dsh-/@scope/）
 *   ④ MCP 命名空间：`mcp__<server>__<tool>` → 组名 <server>
 *   ⑤ 都没有 → `other`（「其他」）
 *
 * ②③ 的结果会缓存到 <DSH_PROFILE_DIR>/.dsh-ds-optimize/toolOwners.json，
 * 仅供排查；插件集合变化（entry 名单变化）时自动重扫。
 */

import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { readFile as readFileAsync, readdir as readdirAsync, stat as statAsync } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve, extname } from 'node:path'

/** 扫描算法版本：改了解析逻辑就加一，旧缓存自动失效。 */
const SCAN_VERSION = 11

const OTHER = 'other'
const OFFICIAL = 'deepseek-ai'
const GROUP_LABELS = { other: '其他', 'deepseek-ai': 'deepseek-ai（官方）' }

const MAP = new Map() // toolName -> group
const LABELS = { ...GROUP_LABELS }
const SOURCES = new Map() // toolName -> 'pkg-decl' | 'local' | 'source:<pkg>' | 'mcp' | 'fallback'
let scanned = false

function profileDir() {
  const env = process.env.DSH_PROFILE_DIR || process.env.DSH_HOME
  if (env) return env
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return `${home}/.dsh/profiles/desktop`
}

function stateDir() {
  return join(profileDir(), '.dsh-ds-optimize')
}

function findPackageJson(fromFile) {
  let dir = dirname(fromFile)
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, 'package.json')
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

function packageMeta(pkgJsonPath) {
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
    const dir = dirname(pkgJsonPath)
    let main = null
    const exportsField = pkg.exports
    if (typeof exportsField === 'string') main = exportsField
    else if (exportsField && typeof exportsField === 'object') {
      const dot = exportsField['.']
      if (typeof dot === 'string') main = dot
      else if (dot && typeof dot === 'object' && typeof dot.default === 'string') main = dot.default
    }
    if (main === null && typeof pkg.main === 'string') main = pkg.main
    return { name: pkg.name, version: pkg.version, dir, main: main === null ? null : resolve(dir, main), pkg }
  } catch {
    return null
  }
}

/** 包名 → 组名：@scope/dsh-ue-asset → ue-asset；dsh-blender-plugin → blender-plugin */
export function groupNameForPackage(pkgName) {
  if (typeof pkgName !== 'string' || pkgName === '') return OTHER
  // 官方插件全部折叠到一个组：@deepseek-ai/* 是宿主自带的一整套细粒度包，
  // 每个包往往只注册 1–4 个工具，摊开会让组列表变成一长串噪音。
  if (pkgName.startsWith('@deepseek-ai/')) return OFFICIAL
  let n = pkgName
  const slash = n.lastIndexOf('/')
  if (slash >= 0) n = n.slice(slash + 1)
  // 反复剥掉这些没有信息量的前缀：dsh- / experimental- / tool- / plugin-
  for (let i = 0; i < 4; i++) {
    const before = n
    n = n.replace(/^(dsh|experimental|tool|plugin)-/, '')
    if (n === before) break
  }
  return n === '' ? OTHER : n
}

/** 能解析插件包名的 require 基座：profile 与 app.asar/dsh 两处。 */
function requireBases() {
  const out = [resolve(profileDir(), 'package.json')]
  const res = process.resourcesPath
  if (typeof res === 'string' && res !== '') out.push(join(res, 'app.asar', 'dsh', 'package.json'))
  try {
    out.push(join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json'))
  } catch {
    /* ignore */
  }
  return out
}

const REQUIRES = []

/** 在多个基座里解析包，返回 package.json 绝对路径。 */
function resolvePkgJson(name) {
  if (REQUIRES.length === 0) for (const b of requireBases()) { try { REQUIRES.push(createRequire(b)) } catch { /* ignore */ } }
  for (const req of REQUIRES) {
    try {
      return req.resolve(`${name}/package.json`)
    } catch {
      /* try next */
    }
  }
  for (const req of REQUIRES) {
    try {
      return findPackageJson(req.resolve(name))
    } catch {
      /* try next */
    }
  }
  return null
}

/** 客户端 UI 包不注册宿主工具，扫描与归属都跳过（否则会把宿主工具算到 UI 包头上）。 */
function isClientOnlyPackage(pkgName) {
  if (typeof pkgName !== 'string') return false
  return /-client(-ui)?-|-client$|\/client-/.test(pkgName)
}

const NAME_RE = /\bname\s*:\s*["'`]([A-Za-z][A-Za-z0-9_]*)["'`]/g
/** 任意被引号包住的标识符：用于「这个工具名在哪个包里出现过」的兜底。 */
const QUOTED_RE = /["'`]([A-Za-z][A-Za-z0-9_]{2,})["'`]/g
/** 同一文件里出现注册调用的痕迹。 */
const REGISTER_HINT = /tools\.register|\.register\(\s*\{|defineTool\(/
const SKIP_DIR = new Set(['node_modules', '.git', 'test', 'tests', '__tests__', 'docs', 'locale', 'types', 'coverage'])
const SKIP_FILE = new Set(['client.js', 'client.mjs', 'client.cjs'])

/**
 * 收集一个包里的服务端源码文件。
 *
 * 不做 import 图遍历：工具注册语句分散在 lib/tools/*.js 这种子目录里，
 * 跟着 import 走会漏（动态装配、注册表间接引用都会断链）。直接按目录扫，
 * 跳过客户端 bundle / 类型声明 / 测试 / sourcemap，用文件数与字节数双上限兜住成本。
 */
async function collectPackageFiles(dir, maxFiles = 600, maxBytes = 40_000_000) {
  const out = []
  let bytes = 0
  const walk = async (current, depth) => {
    if (depth > 6 || out.length >= maxFiles || bytes >= maxBytes) return
    let items
    try {
      items = await readdirAsync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items) {
      if (out.length >= maxFiles || bytes >= maxBytes) return
      const full = join(current, item.name)
      if (item.isDirectory()) {
        if (SKIP_DIR.has(item.name)) continue
        await walk(full, depth + 1)
        continue
      }
      if (!item.isFile()) continue
      if (SKIP_FILE.has(item.name)) continue
      const ext = extname(item.name)
      if (ext !== '.js' && ext !== '.mjs' && ext !== '.cjs') continue
      let st
      try {
        st = await statAsync(full)
      } catch {
        continue
      }
      if (st.size > 8_000_000) continue
      bytes += st.size
      out.push(full)
    }
  }
  await walk(dir, 0)
  return out
}

/** ① 插件 package.json 自带声明。 */
function scanPackageDeclarations(ctx) {
  const entries = safeEntries(ctx)
  const seen = new Set()
  for (const entry of entries) {
    const name = entry?.options?.name
    if (typeof name !== 'string' || name === '' || name.startsWith('cordis:')) continue
    if (seen.has(name)) continue
    seen.add(name)
    const pkgPath = resolvePkgJson(name)
    if (pkgPath === null) continue
    const meta = packageMeta(pkgPath)
    if (meta === null) continue
    const tg = meta.pkg?.dsh?.toolGroups
    if (tg !== null && typeof tg === 'object') {
      for (const [group, names] of Object.entries(tg)) {
        if (!Array.isArray(names)) continue
        for (const n of names) {
          if (typeof n !== 'string' || n === '' || MAP.has(n)) continue
          MAP.set(n, String(group))
          SOURCES.set(n, 'pkg-decl:' + name)
        }
      }
    }
    const labels = meta.pkg?.dsh?.toolGroupLabels
    if (labels !== null && typeof labels === 'object') {
      for (const [g, l] of Object.entries(labels)) if (typeof l === 'string') LABELS[g] = l
    }
  }
}

/** ② 本地补声明（可选，覆盖源码推断）。 */
function scanLocal() {
  const path = join(stateDir(), 'toolGroups.json')
  if (!existsSync(path)) return
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'))
    if (data === null || typeof data !== 'object') return
    for (const [group, names] of Object.entries(data)) {
      if (!Array.isArray(names)) continue
      for (const n of names) {
        if (typeof n !== 'string' || n === '') continue
        if (SOURCES.get(n)?.startsWith('pkg-decl:')) continue
        MAP.set(n, group)
        SOURCES.set(n, 'local')
      }
    }
  } catch {
    /* 坏文件就当没有 */
  }
}

/** ③ 读插件源码，按 `name: 'tool'` 注册语句归属到插件。 */
async function scanSources(ctx, knownTools) {
  const entries = safeEntries(ctx)
  // 签名带插件版本：升级后旧缓存自动失效（只比 entry 名单会漏掉版本变化）。
  const sigParts = []
  const seenSig = new Set()
  for (const e of entries) {
    const n = e?.options?.name
    if (typeof n !== 'string' || n === '' || n.startsWith('cordis:') || seenSig.has(n)) continue
    seenSig.add(n)
    let v = ''
    const pj = resolvePkgJson(n)
    if (pj !== null) { const m = packageMeta(pj); v = m?.version ?? '' }
    sigParts.push(n + '@' + v)
  }
  const sig = 'v' + SCAN_VERSION + '|' + sigParts.sort().join('|')
  const cachePath = join(stateDir(), 'toolOwners.json')

  // 缓存：entry 名单没变就直接用，省得每次启动把几百个包读一遍
  if (existsSync(cachePath)) {
    try {
      const cache = JSON.parse(readFileSync(cachePath, 'utf8'))
      const map = cache?.map
      // 缓存只在「签名一致 且 覆盖了当前全部已知工具」时可信：
      // 插件可能在扫描之后才注册工具（我们自己就是：代码导航工具是 inject 回调里注册的），
      // 缓存缺条目就必须重扫，否则那些工具会永远留在「其他」。
      const covered = map !== null && typeof map === 'object'
        && [...knownTools].every((t) => t.startsWith('mcp__') || map[t] !== undefined || MAP.has(t))
      if (cache?.sig === sig && covered) {
        for (const [tool, group] of Object.entries(map)) {
          if (MAP.has(tool)) continue
          MAP.set(tool, group)
          SOURCES.set(tool, 'source-cache')
        }
        return
      }
    } catch {
      /* ignore */
    }
  }

  const found = {}
  const diag = { resolved: [], failed: [], files: 0 }
  const mentions = new Map() // tool -> Set(pkgName)：只是提到
  const defined = new Map() // tool -> Set(pkgName)：作为常量/字段被定义
  const noteDefined = (tool, pkgName) => {
    let set = defined.get(tool)
    if (set === undefined) { set = new Set(); defined.set(tool, set) }
    set.add(pkgName)
  }
  const noteMention = (tool, pkgName) => {
    let set = mentions.get(tool)
    if (set === undefined) { set = new Set(); mentions.set(tool, set) }
    set.add(pkgName)
  }
  const seen = new Set()
  for (const entry of entries) {
    const name = entry?.options?.name
    if (typeof name !== 'string' || name === '' || name.startsWith('cordis:')) continue
    if (seen.has(name)) continue
    seen.add(name)
    const pkgPath = resolvePkgJson(name)
    if (pkgPath === null) { diag.failed.push(name); continue }
    const meta = packageMeta(pkgPath)
    if (meta === null) { diag.failed.push(name + ' (bad pkg)'); continue }
    diag.resolved.push(meta.name ?? name)
    if (isClientOnlyPackage(meta.name ?? name)) continue
    const group = groupNameForPackage(meta.name ?? name)

    const pkgFiles = await collectPackageFiles(meta.dir)
    diag.files += pkgFiles.length
    for (const file of pkgFiles) {
        let text
        try {
          text = await readFileAsync(file, 'utf8')
        } catch {
          continue
        }
        NAME_RE.lastIndex = 0
        let m
        while ((m = NAME_RE.exec(text)) !== null) {
          const tool = m[1]
          if (!knownTools.has(tool)) continue
          if (MAP.has(tool) || found[tool] !== undefined) continue
          found[tool] = group
        }
        // 间接注册：工具名写成常量（const PROPOSE_ACTION = "propose_action"）时，
        // name: 后面是变量名，只能靠「这个工具名在哪个包里出现过」兜底。
        // 只认**同一个文件里既有注册调用又提到该名字**的情况，
        // 否则文档、类型声明、测试里的字符串会把归属搅浑。
        if (REGISTER_HINT.test(text)) {
          QUOTED_RE.lastIndex = 0
          while ((m = QUOTED_RE.exec(text)) !== null) {
            const tool = m[1]
            if (!knownTools.has(tool)) continue
            noteMention(tool, meta.name ?? name)
            // 定义位：`const X = "tool"` 或 `name: "tool"` —— 比单纯提到强
            const before = text.slice(Math.max(0, m.index - 10), m.index)
            if (/(=\s*|name\s*:\s*)$/.test(before)) noteDefined(tool, meta.name ?? name)
          }
        }
        if (Object.keys(found).length >= knownTools.size) break
    }
  }

  diag.mentions = {}
  for (const [tool, pkgs] of mentions) if (pkgs.size > 1) diag.mentions[tool] = [...pkgs]
  diag.defined = {}
  for (const [tool, pkgs] of defined) if (pkgs.size > 1) diag.defined[tool] = [...pkgs]
  diag.unassigned = [...knownTools].filter((t) => !MAP.has(t) && found[t] === undefined && !t.startsWith('mcp__'))
  // 兜底一：定义位唯一 → 归该包（比「提到」更可信，先判）
  for (const [tool, pkgs] of defined) {
    if (pkgs.size !== 1) continue
    if (MAP.has(tool) || found[tool] !== undefined) continue
    found[tool] = groupNameForPackage([...pkgs][0])
  }
  // 兜底二：只在唯一一个包里出现过 → 归该包
  for (const [tool, pkgs] of mentions) {
    if (pkgs.size !== 1) continue
    if (MAP.has(tool) || found[tool] !== undefined) continue
    found[tool] = groupNameForPackage([...pkgs][0])
  }

  for (const [tool, group] of Object.entries(found)) {
    MAP.set(tool, group)
    SOURCES.set(tool, 'source')
  }
  try {
    mkdirSync(dirname(cachePath), { recursive: true })
    writeFileSync(cachePath, JSON.stringify({ sig, map: found, diag }, null, 0), 'utf8')
  } catch {
    /* 缓存写不了不影响功能 */
  }
}

function safeEntries(ctx) {
  try {
    return [...ctx.loader.entries()]
  } catch {
    return []
  }
}

/** 启动时调用；已知工具变多时会重扫一次（插件可能在之后才注册工具）。 */
let lastKnownSize = -1
/** 上一次全量重扫时的工具名单签名：数量相同但成员变化时同样需要重扫。 */
let lastKnownSig = ''
/** 因「存在未映射工具」而触发重扫时记录的签名，同一签名只补扫一次，避免反复重扫。 */
let unmappedRetrySig = ''
/** 最近一次扫描的错误（诊断用）。 */
let LAST_ERROR = null
export function lastScanError() { return LAST_ERROR }
let scanPending = false
/** 异步重扫是否仍在进行（缓存命中时瞬时完成）。供路由/测试等待分组就绪。 */
export function isScanPending() { return scanPending }
export function initToolGroups(ctx, knownToolNames) {
  const names = knownToolNames ?? []
  if (scanPending) return
  // 增量重读声明（不清空已有 source 归属）：工具改名/新声明即时生效，且稳态不闪烁。
  scanPackageDeclarations(ctx)
  scanLocal()
  const sigFull = names.length + '#' + names.join('\u0001')
  const changed = sigFull !== lastKnownSig
  // 未映射工具会被 groupOf 归到 other、进而被 deny 隐藏；发现就补扫一次。
  const unmapped = names.some((n) => !hasKnownGroup(n))
  const retryUnmapped = unmapped && unmappedRetrySig !== sigFull
  if (scanned && !changed && !retryUnmapped) return
  scanned = true
  lastKnownSize = names.length
  lastKnownSig = sigFull
  if (changed) unmappedRetrySig = ''
  if (unmapped) unmappedRetrySig = sigFull
  MAP.clear()
  SOURCES.clear()
  for (const k of Object.keys(LABELS)) delete LABELS[k]
  Object.assign(LABELS, GROUP_LABELS)
  scanPackageDeclarations(ctx)
  scanLocal()
  // 重扫异步进行，不阻塞启动/请求；缓存命中路径在首个 await 前就填好 MAP。
  scanPending = true
  void scanSources(ctx, new Set(names))
    .catch((e) => { LAST_ERROR = String(e?.stack ?? e) })
    .finally(() => { scanPending = false })
}

/** 该工具名是否已有确定的组归属（显式映射，或可推导的 mcp__<server>__）。未归属的工具按 fail-open 处理。 */
export function hasKnownGroup(name) {
  if (typeof name !== 'string' || name === '') return false
  if (MAP.has(name)) return true
  if (!name.startsWith('mcp__')) return false
  const parts = name.split('__')
  return parts.length > 2 && (parts[1] ?? '') !== ''
}

export function groupOf(name) {
  if (typeof name !== 'string' || name === '') return OTHER
  const declared = MAP.get(name)
  if (declared !== undefined) return declared
  if (name.startsWith('mcp__')) {
    const parts = name.split('__')
    if (parts.length > 2 && parts[1] !== '') return parts[1]
  }
  return OTHER
}

export function labelOf(group) {
  return LABELS[group] ?? group
}

export function sourceOf(name) {
  return SOURCES.get(name) ?? (typeof name === 'string' && name.startsWith('mcp__') ? 'mcp' : 'fallback')
}

export { OTHER }
