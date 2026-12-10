/**
 * 嵌入式原生 bash（rubash 引擎）—— dsh-ds-optimize 执行层。
 *
 * 注册为默认 bash。优先走宿主服务 seam（与官方 dsh-tool-bash 同构，但用 vendored rubash）：
 *   ctx.subprocess.spawn  —— collect+spill 输出（大输出落盘报 spillPath）、terminate/waitForExit 托管杀整个进程树
 *   ctx.sandbox.confine   —— 按 ctx.sandboxPolicy 的 standing mode 包 ACL runner；danger-full-access 不 confine
 *   ctx.jobs              —— run_in_background 立即返 jobId；前台超时 promoteOnTimeout 转后台而非杀
 *   ctx.shellEnv.collect  —— 注入 DSH_*  harness 事实
 * 服务缺失时优雅回退到 node:child_process 裸 spawn（旧行为，不回归）。
 * 约束：link: 安装，不能 import @deepseek-ai/*，只用 ctx 服务 + node 内置。
 * 持久化（cd/env 跨调用）归 bash_persistent；本工具每次新 shell。
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve, isAbsolute, delimiter, join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, copyFileSync, linkSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'

const HERE = dirname(fileURLToPath(import.meta.url))
const VENDOR = resolve(HERE, '../vendor/bash-native')
const ENGINE_REL = '../vendor/bash-native/engine/win32-x64/rubash.exe'
const TOOLCHAIN_REL = '../vendor/bash-native/toolchain/win32-x64'

// Staging root：放在 ~/.dsh（无 integrity 标签＝Medium，沙箱 Low 树之外），
// 使引擎+工具链跑 Medium 完整性，danger-full-access 可写任意；workspace-write 仍由 ctx.sandbox.confine 正常降 Low。
// 保留 link: 工作区源码便于开发；运行时用 staged 副本。按 lock sha 校验，缺失/漂移自动重 stage，失败回退 vendored。
const STAGE_ROOT = process.env.DSH_DS_OPT_RUNTIME || join(homedir(), '.dsh', 'dsh-ds-optimize-runtime')

function sha256File(p) { return createHash('sha256').update(readFileSync(p)).digest('hex') }
function readLock(name) { try { return JSON.parse(readFileSync(join(VENDOR, name), 'utf8')) } catch { return null } }

let stagedEngineCache
function ensureStagedEngine() {
  if (stagedEngineCache !== undefined) return stagedEngineCache
  const vendored = resolve(HERE, ENGINE_REL)
  const wantSha = readLock('engine.lock.json')?.artifact?.sha256
  const staged = join(STAGE_ROOT, 'engine', 'win32-x64', 'rubash.exe')
  try {
    if (existsSync(staged) && (!wantSha || sha256File(staged) === wantSha)) { stagedEngineCache = staged; return staged }
    if (!existsSync(vendored)) throw new Error('rubash engine not found at ' + vendored + ' (vendor it first)')
    mkdirSync(dirname(staged), { recursive: true })
    const tmp = staged + '.tmp-' + process.pid
    copyFileSync(vendored, tmp)
    if (wantSha && sha256File(tmp) !== wantSha) { rmSync(tmp, { force: true }); throw new Error('staged engine sha256 mismatch') }
    renameSync(tmp, staged)
    stagedEngineCache = staged
    return staged
  } catch (e) {
    if (existsSync(vendored)) { stagedEngineCache = vendored; return vendored }
    throw e
  }
}

let stagedToolchainCache
function ensureStagedToolchain() {
  if (stagedToolchainCache !== undefined) return stagedToolchainCache
  const vendored = resolve(HERE, TOOLCHAIN_REL)
  if (!existsSync(vendored)) { stagedToolchainCache = null; return null }
  const bins = readLock('toolchain.lock.json')?.binaries
  const staged = join(STAGE_ROOT, 'toolchain', 'win32-x64')
  try {
    if (!bins || !bins.length) { stagedToolchainCache = vendored; return vendored }
    const valid = bins.every(b => { const p = join(staged, b.names[0] + '.exe'); return existsSync(p) && sha256File(p) === b.sha256 })
    if (valid) { stagedToolchainCache = staged; return staged }
    rmSync(staged, { recursive: true, force: true })
    mkdirSync(staged, { recursive: true })
    for (const b of bins) {
      const rep = b.names[0] + '.exe'
      const dstRep = join(staged, rep)
      copyFileSync(join(vendored, rep), dstRep)
      if (sha256File(dstRep) !== b.sha256) throw new Error('staged toolchain sha256 mismatch: ' + rep)
      for (const name of b.names.slice(1)) linkSync(dstRep, join(staged, name + '.exe'))
    }
    stagedToolchainCache = staged
    return staged
  } catch (e) {
    stagedToolchainCache = vendored
    return vendored
  }
}

export function resolveEngine() { return ensureStagedEngine() }
export function resolveToolchain() { return ensureStagedToolchain() }
const TMP_REL = '../vendor/bash-native/tmp'
export function resolveTmpDir() {
  const p = resolve(HERE, TMP_REL)
  try { mkdirSync(p, { recursive: true }) } catch { /* ignore */ }
  return p
}

const SENSITIVE_ENV = /KEY|PASSWORD|SECRET|TOKEN/i
/** 宿主 scrubbedParentEnv 的等价复刻：去掉凭证形与 DSH_* _ambient 名（子进程基）。 */
function scrubbedBase() {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !SENSITIVE_ENV.test(k) && !k.toUpperCase().startsWith('DSH_')) env[k] = v
  }
  return env
}
/** 工具链 PATH 前置 + System32 + 工作区 tmp + DSH_* 事实。返回叠在 scrub 基上的覆盖层。 */
function envOverrides(dshEnv) {
  const tc = resolveToolchain()
  const tmp = resolveTmpDir()
  const base = scrubbedBase()
  const cur = base.PATH ?? base.Path ?? ''
  const sys32 = (process.env.SystemRoot ?? 'C:\\Windows') + '\\System32'
  const env = { TMPDIR: tmp, TEMP: tmp, TMP: tmp, PATH: [tc, sys32, cur].filter(x => x !== null && x !== '').join(delimiter) }
  if (dshEnv && typeof dshEnv === 'object') Object.assign(env, dshEnv)
  return env
}

const STDOUT_CAP = 256 * 1024
const SPILL_CAP = 16 * 1024 * 1024
const GRACE_MS = 5000
/**
 * 进程退出后的收尾等待上限（默认 150ms）。
 *
 * GRACE_MS（5s）原本用来等「进程范围清空」，但 Windows 上被 MSBuild 的 node reuse、
 * VBCSCompiler 这类常驻子进程占着，导致 shell 早已退出、输出也读完了，工具还要干等 5 秒。
 * 现在只保留一个很短的排空时间（避免最后一批 stdout 还没触发 data 就被截断），
 * 范围清空交给 jobs 后台自己收尾。
 */
const DEFAULT_POST_EXIT_WAIT_MS = 150

/** 最近若干次调用的分阶段耗时（供设置接口诊断，不参与逻辑）。 */
const BASH_TIMINGS = []
const MAX_BASH_TIMINGS = 30
export function bashTimings() { return BASH_TIMINGS.slice() }
function pushTiming(rec) {
  try { BASH_TIMINGS.push(rec); if (BASH_TIMINGS.length > MAX_BASH_TIMINGS) BASH_TIMINGS.shift() } catch { /* ignore */ }
}
const nowMs = () => Date.now()

/**
 * 等进程退出后的短暂排空：范围清空与超时赛跑，谁先到用谁。
 * @param handle 子进程句柄（需提供 waitForExit）
 * @param ms 排空上限
 */
export function drainAfterExit(handle, ms = DEFAULT_POST_EXIT_WAIT_MS) {
  const cap = Number.isFinite(ms) ? Math.max(0, ms) : DEFAULT_POST_EXIT_WAIT_MS
  if (cap === 0) return Promise.resolve()
  if (handle === undefined || handle === null || typeof handle.waitForExit !== 'function') return Promise.resolve()
  const drained = (async () => { try { await handle.waitForExit() } catch { /* 范围清空失败不影响结果 */ } })()
  return Promise.race([drained, new Promise((resolve) => { setTimeout(resolve, cap) })])
}

function collectStdio() {
  return {
    stdin: 'ignore',
    stdout: { maxBytes: STDOUT_CAP, spill: { maxBytes: SPILL_CAP } },
    stderr: { maxBytes: STDOUT_CAP, spill: { maxBytes: SPILL_CAP } },
  }
}

function matchesDenial(stderr, signatures) {
  if (!signatures || signatures.length === 0) return false
  const low = stderr.toLowerCase()
  return signatures.some(s => low.includes(String(s).toLowerCase()))
}

function streamDTO(read) {
  const r = read ?? { text: '', truncated: false }
  return { text: r.text ?? '', truncated: !!(r.lossy ?? r.truncated), ...(r.spillPath !== undefined ? { spillPath: r.spillPath } : {}) }
}

function foregroundResult(handle, outcome, meta) {
  const so = handle.collected?.stdout?.readFrom(0)
  const se = handle.collected?.stderr?.readFrom(0)
  const res = {
    kind: 'foreground', cwd: meta.cwd,
    exitCode: outcome.exitCode, signal: outcome.signal,
    timedOut: meta.timedOut, aborted: meta.aborted, timeoutMs: meta.timeoutMs,
    stdout: streamDTO(so), stderr: streamDTO(se),
  }
  if (meta.sandboxInfo) {
    const denied = !meta.timedOut && outcome.exitCode !== 0 && matchesDenial(se?.text ?? '', meta.sandboxInfo.denialSignatures)
    res.sandbox = { mode: meta.sandboxInfo.mode, denied, ...(meta.sandboxInfo.enforcement ? { enforcement: meta.sandboxInfo.enforcement } : {}) }
  }
  if (meta.stopped !== undefined) res.stopped = meta.stopped
  return res
}

function ringDelta(chunks) {
  const out = (chunks ?? []).filter(c => c.channel !== 'stderr').map(c => c.text).join('')
  const err = (chunks ?? []).filter(c => c.channel === 'stderr').map(c => c.text).join('')
  const sep = out.length > 0 && !out.endsWith('\n') ? '\n' : ''
  return out + (err.length > 0 ? sep + '[stderr]\n' + err : '')
}

function jobOutcome(outcome, sandboxInfo) {
  const base = outcome.signal !== null
    ? { status: 'killed', detail: 'signal: ' + outcome.signal }
    : { status: 'completed', detail: 'exit code: ' + (outcome.exitCode ?? 0) }
  if (sandboxInfo?.denied) base.detail += '; [sandbox: file access denied under ' + sandboxInfo.mode + ' mode]'
  return base
}

function abortedError() {
  const e = new Error('tool call aborted')
  e.name = 'AbortError'
  e.code = 'TOOL_ABORTED'
  return e
}

/** 经 ctx.subprocess 跑一条 rubash 命令（前台，无 job）；超时托管杀进程树。 */
async function runForeground(sub, spawnArgv, cwd, timeoutMs, exec, env, sandboxInfo, postExitWaitMs, timing) {
  const ctrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; ctrl.abort('timed out') }, timeoutMs)
  const onAbort = () => ctrl.abort(exec.signal?.reason ?? 'aborted')
  if (exec.signal) { if (exec.signal.aborted) onAbort(); else exec.signal.addEventListener('abort', onAbort, { once: true }) }
  let handle
  try {
    handle = sub.spawn({ argv: spawnArgv, cwd, stdio: collectStdio(), graceMs: GRACE_MS, signal: ctrl.signal, env })
  } catch (e) {
    clearTimeout(timer)
    return { kind: 'foreground', cwd, exitCode: null, signal: null, timedOut: false, aborted: false, timeoutMs, stdout: { text: '', truncated: false }, stderr: { text: 'spawn failed: ' + (e?.message ?? e), truncated: false }, spawnError: true, ...(sandboxInfo ? { sandbox: { mode: sandboxInfo.mode, denied: false } } : {}) }
  }
  if (timing) { timing.spawnMs = nowMs() - (timing.t0 ?? nowMs()); timing.spawned = true }
  let outcome
  try { outcome = await handle.done } catch (e) { outcome = { exitCode: null, signal: null } }
  clearTimeout(timer)
  if (timing) timing.runMs = nowMs() - (timing.t0 ?? nowMs()) - (timing.spawnMs ?? 0)
  const drainStart = nowMs()
  await drainAfterExit(handle, postExitWaitMs)
  if (timing) timing.drainMs = nowMs() - drainStart
  if (exec.signal) exec.signal.removeEventListener?.('abort', onAbort)
  if (exec.signal?.aborted) throw abortedError()
  return foregroundResult(handle, outcome, { cwd, timedOut, aborted: false, timeoutMs, sandboxInfo })
}

/** 注册一个后台 job（rubash 进程在 starter 内 spawn，admission 之后）。返回 {id, holder}。 */
function startJob(jobs, sub, spawnArgv, cwd, exec, env, sandboxInfo, command, postExitWaitMs, timing) {
  const holder = { handle: undefined, stopped: undefined }
  const source = (channel) => ({
    channel,
    read: (fromByte) => {
      const h = holder.handle
      const reader = h?.collected?.[channel]
      return reader ? reader.readFrom(fromByte) : { text: '', nextOffset: fromByte, lossy: false }
    },
  })
  const id = jobs.start({
    kind: 'bash', label: command,
    toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
    ...(exec.agent ? { owner: exec.agent.id } : {}),
    output: [source('stdout'), source('stderr')],
    run: () => {
      const ctrl = new AbortController()
      const done = (async () => {
        try {
          holder.handle = sub.spawn({ argv: spawnArgv, cwd, stdio: collectStdio(), graceMs: GRACE_MS, signal: ctrl.signal, env })
          if (timing) { timing.spawnMs = nowMs() - (timing.t0 ?? nowMs()) }
          const runStart = nowMs()
          const oc = await holder.handle.done
          if (timing) timing.runMs = nowMs() - runStart
          // 目标进程已退出、输出已拿到，就只做一次很短的排空。
          // 以前用 GRACE_MS(5s) 等「整个进程范围清空」，MSBuild node reuse worker 会让每次调用白等 5 秒。
          const drainStart = nowMs()
          await drainAfterExit(holder.handle, postExitWaitMs)
          if (timing) timing.drainMs = nowMs() - drainStart
          if (sandboxInfo) {
            const se = holder.handle.collected?.stderr?.readFrom(0)
            sandboxInfo.denied = oc.exitCode !== 0 && matchesDenial(se?.text ?? '', sandboxInfo.denialSignatures)
          }
          return jobOutcome(oc, sandboxInfo)
        } catch (e) {
          const killed = ctrl.signal.aborted && holder.handle === undefined
          return { status: killed ? 'killed' : 'failed', detail: e instanceof Error ? e.message : String(e) }
        }
      })()
      return { done, cancel: (reason) => { holder.stopped = reason; if (!ctrl.signal.aborted) ctrl.abort(reason); holder.handle?.terminate() } }
    },
  })
  return { id, holder }
}

/** 前台调用等 job：settled→收输出返 foreground；超时仍 running→promoted（job 继续跑）。 */
async function waitOnJob(jobs, id, holder, exec, timeoutMs, cwd, sandboxInfo, timing) {
  const owner = exec.agent?.id
  const waitStart = nowMs()
  let view
  try {
    view = await jobs.wait(id, timeoutMs, owner, exec.signal)
  } catch {
    jobs.kill(id, owner, 'tool call aborted')
    try { await jobs.wait(id, timeoutMs, owner) } catch { /* ignore */ }
    try { jobs.remove(id, owner) } catch { /* ignore */ }
    throw abortedError()
  }
  if (timing) timing.waitMs = nowMs() - waitStart
  if (view.status === 'running' || view.status === 'stopping') {
    const read = jobs.read(id, owner)
    return { kind: 'promoted', cwd, jobId: id, timeoutMs, output: ringDelta(read.chunks) }
  }
  try { jobs.remove(id, owner) } catch { /* ignore */ }
  const h = holder.handle
  if (!h) throw new Error(view.detail || 'bash: job failed before spawn')
  let oc
  try { oc = await h.done } catch { oc = { exitCode: null, signal: null } }
  return foregroundResult(h, oc, { cwd, timedOut: false, aborted: false, timeoutMs, sandboxInfo, stopped: holder.stopped })
}

/** 旧裸 spawn 回退（无 ctx.subprocess 时）。 */
function runRubashLegacy(engine, command, cwd, timeoutMs, signal) {
  return new Promise((resolveP) => {
    const env = { ...scrubbedBase(), ...envOverrides(undefined) }
    let child
    try { child = spawn(engine, ['--noprofile', '--norc', '-c', command], { cwd, windowsHide: true, env }) }
    catch (e) { resolveP({ kind: 'foreground', cwd, exitCode: null, signal: null, timedOut: false, aborted: false, timeoutMs, stdout: { text: '', truncated: false }, stderr: { text: 'spawn failed: ' + (e?.message ?? e), truncated: false }, spawnError: true }); return }
    let stdout = '', stderr = '', timedOut = false, settled = false
    const CAP = STDOUT_CAP
    const finish = (exitCode, sig) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener?.('abort', onAbort)
      resolveP({ kind: 'foreground', cwd, exitCode, signal: sig ?? null, timedOut, aborted: false, timeoutMs, stdout: { text: stdout.slice(0, CAP), truncated: stdout.length > CAP }, stderr: { text: stderr.slice(0, CAP), truncated: stderr.length > CAP } })
    }
    const onAbort = () => { try { child.kill('SIGKILL') } catch { /* ignore */ } }
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL') } catch { /* ignore */ } }, timeoutMs)
    child.stdout?.on('data', d => { if (stdout.length < CAP) stdout += d.toString('utf8') })
    child.stderr?.on('data', d => { if (stderr.length < CAP) stderr += d.toString('utf8') })
    child.on('error', e => { stderr += 'process error: ' + (e?.message ?? e); finish(null) })
    // 'close' 要等所有 stdio 关闭；孙进程（MSBuild node reuse 等）继承管道时它迟迟不来，
    // 于是命令早跑完了工具还在等。改成：'exit' 先到就先排空一小会儿返回，'close' 先到就用它。
    child.on('exit', (code, sig) => { setTimeout(() => finish(code, sig), DEFAULT_POST_EXIT_WAIT_MS) })
    child.on('close', (code, sig) => finish(code, sig))
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener?.('abort', onAbort, { once: true }) }
  })
}

export function formatResult(v) {
  if (v.kind === 'background') return 'started background job ' + v.jobId + ' (collect with job_output, stop with job_kill)'
  if (v.kind === 'promoted') {
    const parts = ['[timed out; command keeps running as background job ' + v.jobId + ']', 'exit code: pending']
    if (v.output) parts.push('[output so far]\n' + v.output)
    return parts.join('\n')
  }
  const parts = []
  if (v.timedOut) parts.push('[timed out; process killed]')
  if (v.spawnError) parts.push('[spawn error]')
  if (v.sandbox?.denied) parts.push('[sandbox: file access denied under ' + v.sandbox.mode + ' mode]')
  if (v.sandbox?.runnerFailed) parts.push('[sandbox: runner failed under ' + v.sandbox.mode + ' mode; command did not run]')
  parts.push('exit code: ' + (v.exitCode === null ? 'null' : v.exitCode))
  if (v.stdout?.text) parts.push('[stdout]\n' + v.stdout.text)
  if (v.stdout?.truncated && v.stdout?.spillPath) parts.push('[stdout truncated; full output: ' + v.stdout.spillPath + ']')
  if (v.stderr?.text) parts.push('[stderr]\n' + v.stderr.text)
  if (v.stderr?.truncated && v.stderr?.spillPath) parts.push('[stderr truncated; full output: ' + v.stderr.spillPath + ']')
  return parts.join('\n')
}

const PARAMS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    command: { type: 'string', description: 'The bash command to run (POSIX syntax, /c/ drive dialect supported).' },
    description: { type: 'string', description: 'Short description of what this command does (shown in the UI).' },
    workdir: { type: 'string', description: 'Working directory. Defaults to the session working directory.' },
    timeoutMs: { type: 'number', description: 'Foreground timeout in ms. With a job registry, expiry moves the command to a background job instead of killing it. Default 120000.' },
    run_in_background: { type: 'boolean', description: 'Run in the background and return a job id immediately (collect with job_output, stop with job_kill). No timeout applies. Requires a job registry.' },
  },
  required: ['command'],
}

export function installBashNative(ctx, cfg) {
  const toolName = 'bash'
  const defaultTimeout = cfg.bashNativeTimeoutMs || 120000
  const promoteOnTimeout = cfg.bashNativePromoteOnTimeout !== false
  const postExitWaitMs = Number.isFinite(cfg?.bashNativePostExitWaitMs)
    ? Math.max(0, Math.min(5000, cfg.bashNativePostExitWaitMs))
    : DEFAULT_POST_EXIT_WAIT_MS
  let engine
  try { engine = resolveEngine() } catch (e) {
    ctx.tools.register({
      name: toolName, description: 'Native bash (rubash) — ENGINE MISSING: ' + (e?.message ?? e),
      parameters: PARAMS, output: { schema: { type: 'object' } },
      async execute() { throw new Error('rubash engine not vendored: ' + (e?.message ?? e)) },
    })
    return
  }
  ctx.tools.register({
    name: toolName,
    description: 'Run a POSIX bash command on the native rubash engine (Windows, no MSYS fork per subshell; ~1000x faster command substitution than Git Bash). Supports /c/ drive dialect. Long output spills to a file; long commands can run as background jobs. This is the default bash tool.',
    parameters: PARAMS,
    output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: formatResult(v) }] },
    async execute(args, exec) {
      const t0 = nowMs()
      const timing = { t0, mode: 'unknown' }
      try {
        return await this.executeInner(args, exec, timing)
      } finally {
        timing.totalMs = nowMs() - t0
        pushTiming({ at: Date.now(), command: String(args?.command ?? '').slice(0, 80), ...timing })
      }
    },
    async executeInner(args, exec, timing) {
      const command = String(args?.command ?? '')
      if (command === '') throw new Error('command required')
      let cwd = process.cwd()
      try {
        const base = await ctx.workingDirectory.ensure(exec?.agent, exec?.signal)
        cwd = (typeof args?.workdir === 'string' && args.workdir !== '') ? (isAbsolute(args.workdir) ? args.workdir : resolve(base, args.workdir)) : base
      } catch { /* fall back to process.cwd() */ }
      const timeoutMs = Number.isFinite(args?.timeoutMs) && args.timeoutMs > 0 ? args.timeoutMs : defaultTimeout

      const sub = ctx.get('subprocess')
      if (!sub) { timing.mode = 'legacy'; return await runRubashLegacy(engine, command, cwd, timeoutMs, exec?.signal) }

      const sandbox = ctx.get('sandbox')
      const sandboxPolicy = ctx.get('sandboxPolicy')
      const shellEnv = ctx.get('shellEnv')
      const dshEnv = shellEnv?.collect ? shellEnv.collect(exec) : undefined
      const env = envOverrides(dshEnv)
      const baseArgv = [engine, '--noprofile', '--norc', '-c', command]

      let spawnArgv = baseArgv
      let sandboxInfo
      let policy
      try { policy = sandboxPolicy?.resolve ? sandboxPolicy.resolve(exec?.agent?.session ? { session: exec.agent.session } : {}) : undefined } catch { policy = undefined }
      const mode = policy?.mode
      if (mode && mode !== 'danger-full-access' && sandbox?.confine) {
        const confined = await sandbox.confine(baseArgv, policy, exec?.signal)
        spawnArgv = confined.argv
        sandboxInfo = { mode, enforcement: confined.enforcement, denialSignatures: confined.denialSignatures, denied: false }
      } else if (mode) {
        sandboxInfo = { mode, denied: false }
      }

      const jobs = ctx.get('jobs')
      if (args?.run_in_background === true) {
        if (!jobs) throw new Error('background jobs unavailable: no ctx.jobs registry composed')
        if (exec?.signal?.aborted) throw abortedError()
        timing.mode = 'background'
        const { id } = startJob(jobs, sub, spawnArgv, cwd, exec, env, sandboxInfo, command, postExitWaitMs, timing)
        return { kind: 'background', jobId: id, cwd }
      }
      if (jobs && promoteOnTimeout) {
        let attached
        try { attached = startJob(jobs, sub, spawnArgv, cwd, exec, env, sandboxInfo, command, postExitWaitMs) }
        catch (e) { ctx.logger?.warn?.('bash: job registration refused, foreground timeout kill instead: ' + String(e)) }
        if (attached) return await waitOnJob(jobs, attached.id, attached.holder, exec, timeoutMs, cwd, sandboxInfo, timing)
      }
      timing.mode = 'foreground'
      return await runForeground(sub, spawnArgv, cwd, timeoutMs, exec, env, sandboxInfo, postExitWaitMs, timing)
    },
  })
}
