/**
 * 持久化原生 bash（M2）：每会话一个长驻 rubash 进程（非交互，无提示符/回显），
 * cd / 导出变量跨调用保留。管道 + ASCII 哨兵协议：命令后 printf '__DSOPT_EXIT_<code>__'，
 * 读到哨兵拆出输出与退出码。工具名 bash_persistent。
 */
import { spawn } from 'node:child_process'
import { resolveEngine, resolveToolchain, resolveTmpDir } from './bash-native.js'
import { delimiter } from 'node:path'

const SESSIONS = new Map()
const MARKER = /__DSOPT_EXIT_(\d+)__/

function pEnv() {
  const tc = resolveToolchain()
  const tmp = resolveTmpDir()
  const cur = process.env.PATH ?? process.env.Path ?? ''
  const env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, PS1: '', PS2: '', TERM: 'dumb' }
  if (tc !== null) env.PATH = tc + delimiter + cur
  return env
}

function feed(s, chunk) {
  s.buf += chunk
  let m
  while ((m = MARKER.exec(s.buf)) !== null) {
    const out = s.buf.slice(0, m.index)
    s.buf = s.buf.slice(m.index + m[0].length)
    const w = s.waiters.shift()
    if (w) w({ output: out, code: m[1] })
  }
}

function ensureSession(id, cwd) {
  let s = SESSIONS.get(id)
  if (s && !s.dead) return s
  const child = spawn(resolveEngine(), ['--noprofile', '--norc'], { cwd, windowsHide: true, env: pEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
  s = { child, buf: '', waiters: [], queue: Promise.resolve(), dead: false, ready: null }
  SESSIONS.set(id, s)
  child.stdout.on('data', (d) => feed(s, d.toString('utf8')))
  child.stderr.on('data', (d) => feed(s, d.toString('utf8')))
  child.on('close', () => { s.dead = true; for (const w of s.waiters.splice(0)) w({ output: '', code: '1', exited: true }) })
  child.on('error', () => { s.dead = true })
  s.ready = new Promise((res) => { s.waiters.push(res) })
  child.stdin.write("printf '__DSOPT_EXIT_%s__\n' 0\n")
  return s
}

function runCommand(s, command, timeoutMs, signal) {
  return s.ready.then(() => new Promise((resolveP) => {
    let settled = false
    const done = (r) => { if (settled) return; settled = true; clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); resolveP(r) }
    const kill = () => { try { s.child.kill('SIGKILL') } catch {} s.dead = true }
    const timer = setTimeout(() => { kill(); done({ output: '', code: null, timedOut: true }) }, timeoutMs)
    const onAbort = () => { kill(); done({ output: '', code: null, aborted: true }) }
    if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort, { once: true }) }
    s.waiters.push(done)
    s.child.stdin.write(command + "\nprintf '__DSOPT_EXIT_%s__\n' \"$?\"\n")
  }))
}

export function installBashPersistent(ctx, cfg) {
  const toolName = 'bash_persistent'
  const defaultTimeout = cfg.bashNativeTimeoutMs || 120000
  ctx.tools.register({
    name: toolName,
    description: 'Run a POSIX bash command in a PERSISTENT native rubash shell. Current directory and exported environment variables persist across calls within the session. Supports /c/ drive dialect.',
    parameters: { type: 'object', additionalProperties: false, properties: { command: { type: 'string', description: 'The bash command to run.' }, timeoutMs: { type: 'number', description: 'Per-command timeout in ms. Default 120000.' } }, required: ['command'] },
    output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: fmt(v) }] },
    async execute(args, exec) {
      const command = String(args?.command ?? '')
      if (command === '') throw new Error('command required')
      const id = exec?.agent?.session?.id ?? 'default'
      let cwd = process.cwd()
      try { cwd = await ctx.workingDirectory.ensure(exec?.agent, exec?.signal) } catch {}
      const timeoutMs = Number.isFinite(args?.timeoutMs) && args.timeoutMs > 0 ? args.timeoutMs : defaultTimeout
      const s = ensureSession(id, cwd)
      const run = s.queue.then(() => runCommand(s, command, timeoutMs, exec?.signal))
      s.queue = run.then(() => {}, () => {})
      const r = await run
      if (r.timedOut || r.aborted || r.exited) SESSIONS.delete(id)
      return { exitCode: r.code === null ? null : Number(r.code), stdout: (r.output ?? '').replace(/\r\n/g, '\n').trim(), timedOut: !!r.timedOut, aborted: !!r.aborted }
    },
  })
  ctx.effect(() => () => { for (const s of SESSIONS.values()) { try { s.child.kill('SIGKILL') } catch {} } SESSIONS.clear() }, 'bash-native persistent cleanup')
}

function fmt(v) {
  const parts = []
  if (v.timedOut) parts.push('[timed out; shell killed]')
  if (v.aborted) parts.push('[aborted; shell killed]')
  parts.push('exit code: ' + (v.exitCode === null ? 'null' : v.exitCode))
  if (v.stdout) parts.push(v.stdout)
  return parts.join('\n')
}
