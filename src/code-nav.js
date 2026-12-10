/**
 * 代码导航工具：list_funcs
 *
 * 为什么：读一个 2000 行的 .cpp 是 60K 字符，而模型往往只要其中一段。
 * list_funcs 给函数目录（~2K），再用 read 的 offset/limit 精读目标区间，约 12 倍压缩。
 *
 * 实现：正则找起点 + 括号/缩进配对找终点。不用 LSP（ctx.lsp 只有
 * locations/hover，没有 documentSymbols），不用 tree-sitter（native 依赖太重）。
 */

import { extname } from 'node:path'

const LANG_BY_EXT = {
  '.c': 'c', '.h': 'c', '.cc': 'c', '.cpp': 'c', '.cxx': 'c', '.hpp': 'c', '.hh': 'c', '.inl': 'c',
  '.cs': 'c', '.m': 'c', '.mm': 'c',
  '.py': 'py', '.pyw': 'py',
  '.lua': 'lua',
  '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'js', '.mts': 'js', '.cts': 'js', '.tsx': 'js', '.jsx': 'js',
  '.go': 'c', '.rs': 'c', '.java': 'c', '.kt': 'c', '.swift': 'c',
}

const KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'decltype',
  'new', 'delete', 'throw', 'else', 'do', 'try', 'using', 'typedef', 'template',
  'namespace', 'class', 'struct', 'enum', 'union', 'case', 'default', 'goto',
])

/** 去掉注释与字符串，保留行数（用于安全地做括号匹配）。 */
function cleanLines(text) {
  const out = []
  let inBlock = false
  let inStr = null
  for (const raw of text.split('\n')) {
    let line = ''
    let i = 0
    while (i < raw.length) {
      const c = raw[i]
      const n = raw[i + 1]
      if (inBlock) {
        if (c === '*' && n === '/') { inBlock = false; i += 2; continue }
        i += 1; continue
      }
      if (inStr !== null) {
        if (c === '\\') { i += 2; continue }
        if (c === inStr) inStr = null
        i += 1; continue
      }
      if (c === '/' && n === '/') break
      if (c === '/' && n === '*') { inBlock = true; i += 2; continue }
      if (c === '"' || c === "'" || c === '`') { inStr = c; i += 1; continue }
      // 反斜杠转义：丢掉转义字符本身，避免正则字面量里的转义括号被当成代码括号
      if (c === '\\') { line += (n ?? ''); i += 2; continue }
      line += c
      i += 1
    }
    // 单/双引号字符串不跨行；行末仍未闭合多为正则字面量里的引号，重置以免吞掉后续代码。
    // 反引号模板可跨行，保留状态。
    if (inStr === '"' || inStr === "'") inStr = null
    out.push(line)
  }
  return out
}

/** 从 openLine 的 '{' 开始做括号配对，返回闭括号所在行号（0-based）。 */
function matchBrace(clean, openLine, maxSpan = 2000) {
  let depth = 0
  let started = false
  const stop = Math.min(clean.length, openLine + maxSpan)
  for (let i = openLine; i < stop; i += 1) {
    const line = clean[i]
    for (let k = 0; k < line.length; k += 1) {
      const c = line[k]
      if (c === '\\') { k += 1; continue }
      if (c === '{') { depth += 1; started = true }
      else if (c === '}') {
        depth -= 1
        if (started && depth === 0) return i
      }
    }
  }
  return -1
}

function findBraceLine(clean, from) {
  for (let i = from; i < Math.min(from + 8, clean.length); i += 1) {
    const t = clean[i].trim()
    if (t.includes('{')) return i
    // 先遇到分号说明这是声明，不是定义
    if (t.endsWith(';')) return -1
    if (t === '') continue
  }
  return -1
}

const C_SIG = /^\s*(?:[\w~][\w:<>,*&\s\[\]~]*?)?\s*([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\s*\(/

function parseC(clean) {
  const out = []
  for (let i = 0; i < clean.length; i += 1) {
    const line = clean[i]
    if (!line.includes('(')) continue
    const t = line.trim()
    if (t === '' || t.startsWith('#') || t.startsWith('*') || t.startsWith('/')) continue
    const head = (t.match(/^([A-Za-z_]\w*)/) ?? [])[1] ?? ''
    if (KEYWORDS.has(head)) continue
    const m = C_SIG.exec(line)
    if (m === null) continue
    const name = m[1]
    if (KEYWORDS.has(name)) continue
    const brace = findBraceLine(clean, i)
    if (brace === -1) continue
    const end = matchBrace(clean, brace)
    if (end <= brace) continue
    out.push({ name, start: i + 1, end: end + 1, sig: t })
  }
  return out
}

function parsePy(clean) {
  const out = []
  for (let i = 0; i < clean.length; i += 1) {
    const m = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(clean[i])
    if (m === null) continue
    const indent = m[1].length
    let end = clean.length - 1
    for (let j = i + 1; j < clean.length; j += 1) {
      if (clean[j].trim() === '') continue
      const ind = clean[j].length - clean[j].trimStart().length
      if (ind <= indent) { end = j - 1; break }
    }
    out.push({ name: m[2], start: i + 1, end: end + 1, sig: clean[i].trim() })
  }
  return out
}

function parseLua(clean) {
  const out = []
  for (let i = 0; i < clean.length; i += 1) {
    const m = /^\s*(?:local\s+)?function\s+([\w.:]+)\s*\(/.exec(clean[i])
    if (m === null) continue
    let depth = 1
    let end = clean.length - 1
    for (let j = i + 1; j < clean.length; j += 1) {
      const t = clean[j].trim()
      if (/^(function|if|for|while|do)\b/.test(t)) depth += 1
      if (/^end\b/.test(t)) { depth -= 1; if (depth === 0) { end = j; break } }
    }
    out.push({ name: m[1], start: i + 1, end: end + 1, sig: clean[i].trim() })
  }
  return out
}

function parseJs(clean) {
  const out = []
  for (let i = 0; i < clean.length; i += 1) {
    const line = clean[i]
    let name = null
    let m = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(line)
    if (m !== null) name = m[1]
    if (name === null) {
      m = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*)?\(/.exec(line)
      if (m !== null) name = m[1]
    }
    if (name === null) {
      m = /^\s{0,4}(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*$/.exec(line)
      if (m !== null && !KEYWORDS.has(m[1])) name = m[1]
    }
    if (name === null) continue
    const brace = findBraceLine(clean, i)
    if (brace === -1) continue
    const end = matchBrace(clean, brace)
    if (end <= brace) continue
    out.push({ name, start: i + 1, end: end + 1, sig: line.trim() })
  }
  return out
}

export function parseFile(text, ext) {
  const lang = LANG_BY_EXT[ext.toLowerCase()]
  if (lang === undefined) return null
  const clean = cleanLines(text)
  const fns = lang === 'py' ? parsePy(clean) : lang === 'lua' ? parseLua(clean) : lang === 'js' ? parseJs(clean) : parseC(clean)
  const total = clean.length
  const seen = new Set()
  const kept = []
  for (const f of fns.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const k = `${f.name}@${f.start}`
    if (seen.has(k)) continue
    // 跨度夸张的多半是括号配对失败（正则/宏/模板）
    if (f.end - f.start + 1 > Math.max(800, total * 0.8)) continue
    // 与前一个已接受区间重叠：多为嵌套函数，保留外层、跳过内层（作目录足够）
    const prev = kept[kept.length - 1]
    if (prev !== undefined && f.start <= prev.end) continue
    seen.add(k)
    kept.push(f)
  }
  return kept
}

const LIST_PARAMS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    file_path: { type: 'string', description: 'Source file to outline.' },
    pattern: { type: 'string', description: 'Only return functions whose name or signature contains this substring (case-insensitive).' },
    limit: { type: 'number', description: 'Maximum functions to return. Defaults to 200.' },
    signature: { type: 'boolean', description: 'Include the signature line. Default true; false returns names only (most compact).' },
  },
  required: ['file_path'],
}

function textOut(text) {
  return [{ type: 'text', text }]
}

/** 走宿主 fs 服务读源码：继承 sandbox 策略，并登记 fs/observed（与 read 工具同一条路）。 */
async function readSource(ctx, path, exec) {
  const target = await ctx.fs.resolve(path, { signal: exec?.signal })
  const info = await ctx.fs.stat(target, exec?.signal)
  if (info === undefined) throw new Error('not found')
  if (info.type !== 'file') throw new Error('not a regular file')
  const text = await ctx.fs.readText(target, exec?.signal)
  try { ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec) } catch { /* 观测登记失败不影响读取 */ }
  return text
}

export function registerCodeNav(ctx, cfg, resolvePath) {
  ctx.tools.register({
    name: 'list_funcs',
    description:
      'List every function/method in a source file with its line range and size. '
      + 'Use this BEFORE reading a large source file (>~300 lines): it gives you the map, then read with offset/limit fetches the target range. '
      + 'Supports pattern filtering and signature=false for names only.',
    parameters: LIST_PARAMS,
    output: { schema: { type: 'string' }, render: (_a, v) => textOut(v) },
    async execute(args, exec) {
      const path = await resolvePath(args.file_path, exec)
      const ext = extname(path)
      let text
      try {
        text = await readSource(ctx, path, exec)
      } catch (e) {
        throw new Error(`cannot read "${args.file_path}": ${e.message}`)
      }
      const fns = parseFile(text, ext)
      if (fns === null) throw new Error(`unsupported file type "${ext}" — use read with offset/limit instead`)

      const pat = (args.pattern ?? '').toLowerCase()
      const filtered = pat === '' ? fns : fns.filter((f) => f.name.toLowerCase().includes(pat) || f.sig.toLowerCase().includes(pat))
      const limit = Number.isFinite(args.limit) && args.limit > 0 ? Math.floor(args.limit) : 200
      const shown = filtered.slice(0, limit)
      const withSig = args.signature !== false
      const totalLines = text.split('\n').length

      const lines = [
        `<path>${args.file_path}</path>`,
        '<type>file</type>',
        '<content>',
        `total ${totalLines} lines, ${fns.length} functions${pat === '' ? '' : `, ${filtered.length} matching "${args.pattern}"`}`,
      ]
      for (const f of shown) {
        const size = f.end - f.start + 1
        const head = `L${String(f.start).padStart(5)}-${String(f.end).padStart(5)} (${String(size).padStart(4)})`
        lines.push(withSig ? `${head}  ${f.sig.replace(/\s+/g, ' ').slice(0, 160)}` : `${head}  ${f.name}`)
      }
      if (filtered.length > shown.length) lines.push(`… ${filtered.length - shown.length} more (raise limit or narrow pattern)`)
      if (shown.length === 0) lines.push('(no functions found — the file may use macros or an unsupported style)')
      lines.push('</content>')
      return lines.join('\n')
    },
  })

}
