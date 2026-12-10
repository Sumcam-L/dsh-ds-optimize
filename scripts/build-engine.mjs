#!/usr/bin/env node
/**
 * 可复现构建 rubash 引擎（路线 B：源码构建 + 启动优化）。
 * 跑法（必须在 full-access 上下文，如 pwsh / Electron node，不能经 rubash 沙箱）：
 *   node scripts/build-engine.mjs
 * 环境变量：
 *   RUBASH_TAG / RUBASH_REF  pinned 源码（默认 v1.5.0）
 *   RUBASH_OUT               输出 exe 路径（默认 vendor 引擎；设 candidate 路径则不覆盖现引擎、不写 lock）
 *   RUBASH_OPT=0             关闭优化 profile（默认开启：thin-LTO/cgu=1/panic=abort/strip）
 *   CARGO_HOME / RUSTUP_HOME Rust 安装（默认探测 D:/Sumcam/Rust）
 * 步骤：下载 pinned tarball → 应用 3 个 MIT 补丁 → cargo build --release（优化 profile）→ 输出 + sha256。
 * 直接 spawn curl/tar/git/cargo（不经 bash），避免 rubash 子进程沙箱拒写 D:/C:。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, copyFileSync, statSync } from 'node:fs'
import { join, resolve, dirname, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const TAG = process.env.RUBASH_TAG || 'v1.5.0'
const REF = process.env.RUBASH_REF || '29bbf52481c36fc477135fee08d6fb0a8435b8a9'
const PATCH_BASE = 'https://raw.githubusercontent.com/SpookyWaste/dsh-bash-native/main/patches/rubash'
const PATCHES = [
  '150-001-cd-into-virtual-roots-with-a-real-directory.patch',
  '150-002-default-a-unset-locale-family-to-utf-8-on-windows.patch',
  '150-003-identity-tools-answer-without-a-path-program.patch',
]
const OPT = process.env.RUBASH_OPT !== '0'
const FINAL_ENGINE = join(ROOT, 'vendor', 'bash-native', 'engine', 'win32-x64', 'rubash.exe')
const OUT = process.env.RUBASH_OUT ? resolve(process.env.RUBASH_OUT) : FINAL_ENGINE
const IS_FINAL = resolve(OUT) === resolve(FINAL_ENGINE)

function rustEnv() {
  const cargoHome = process.env.CARGO_HOME || (existsSync('D:/Sumcam/Rust/.cargo') ? 'D:/Sumcam/Rust/.cargo' : join(process.env.USERPROFILE || process.env.HOME, '.cargo'))
  const rustupHome = process.env.RUSTUP_HOME || cargoHome.replace(/\.cargo$/, '.rustup')
  return { cargoHome, rustupHome, bin: cargoHome + '/bin' }
}
const { cargoHome, rustupHome, bin } = rustEnv()
const SYS32 = (process.env.SystemRoot || 'C:\\Windows') + '\\System32'
const CURL = join(SYS32, 'curl.exe')
const TAR = join(SYS32, 'tar.exe')
const GIT = existsSync('C:/Program Files/Git/cmd/git.exe') ? 'C:/Program Files/Git/cmd/git.exe' : 'git'
const CARGO = join(bin, 'cargo.exe')

// 工作区内的构建目录（可清理；full-access 下也可写 D:/C:，但统一放工作区便于收尾）
const work = join(ROOT, 'vendor', 'bash-native', '.build')
const targetDir = join(work, 'target')
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
mkdirSync(join(work, 'patches'), { recursive: true })

function run(exe, args, cwd, env) {
  console.log('[run] ' + exe + ' ' + args.join(' '))
  return execFileSync(exe, args, { cwd, env: env || process.env, encoding: 'utf8', stdio: ['ignore', 'inherit', 'inherit'], maxBuffer: 64 * 1024 * 1024 })
}

console.log('[build-engine] tag=' + TAG + ' opt=' + OPT + ' out=' + OUT + ' cargoHome=' + cargoHome)

console.log('[1/5] download source tarball')
run(CURL, ['-sL', '-o', join(work, 'src.tar.gz'), 'https://codeload.github.com/unixwin/rubash/tar.gz/refs/tags/' + TAG], work)
run(TAR, ['xzf', join(work, 'src.tar.gz'), '-C', work], work)
const src = join(work, 'rubash-' + TAG.replace(/^v/, ''))
if (!existsSync(src)) throw new Error('source dir not found: ' + src)

console.log('[2/5] fetch + apply patches')
for (const p of PATCHES) run(CURL, ['-sL', '-o', join(work, 'patches', p), PATCH_BASE + '/' + p], work)
run(GIT, ['init', '-q', '.'], src)
run(GIT, ['add', '-A'], src)
run(GIT, ['-c', 'user.email=b@b', '-c', 'user.name=b', 'commit', '-qm', 'base'], src)
for (const p of PATCHES) run(GIT, ['apply', join(work, 'patches', p)], src)

console.log('[3/5] cargo build --release --bin rubash (opt=' + OPT + ', may take many minutes)')
const cargoEnv = {
  ...process.env,
  CARGO_HOME: cargoHome,
  RUSTUP_HOME: rustupHome,
  CARGO_TARGET_DIR: targetDir,
  PATH: bin + delimiter + (process.env.PATH || process.env.Path || ''),
}
if (OPT) {
  cargoEnv.CARGO_PROFILE_RELEASE_OPT_LEVEL = '3'
  cargoEnv.CARGO_PROFILE_RELEASE_LTO = 'thin'
  cargoEnv.CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '1'
  cargoEnv.CARGO_PROFILE_RELEASE_PANIC = 'abort'
  cargoEnv.CARGO_PROFILE_RELEASE_STRIP = 'symbols'
}
const t0 = Date.now()
run(CARGO, ['build', '--release', '--bin', 'rubash'], src, cargoEnv)
const buildSec = Math.round((Date.now() - t0) / 1000)

console.log('[4/5] copy artifact + sha256')
let built = join(targetDir, 'release', 'rubash.exe')
if (!existsSync(built)) built = join(src, 'target', 'release', 'rubash.exe')
if (!existsSync(built)) throw new Error('built exe not found in ' + targetDir + ' or ' + join(src, 'target'))
mkdirSync(dirname(OUT), { recursive: true })
copyFileSync(built, OUT)
const bytes = statSync(OUT).size
const sha256 = createHash('sha256').update(readFileSync(OUT)).digest('hex')

console.log('[5/5] report')
const report = {
  version: 1, repo: 'https://github.com/unixwin/rubash', tag: TAG, ref: REF, bin: 'rubash',
  build: 'source (route B): cargo build --release --bin rubash, rustc x86_64-pc-windows-msvc, ' + buildSec + 's',
  opt: OPT ? { opt_level: 3, lto: 'thin', codegen_units: 1, panic: 'abort', strip: 'symbols' } : 'default-release',
  patches: PATCHES.map(p => 'patches/rubash/' + p),
  artifact: { path: OUT, sha256, bytes },
}
if (IS_FINAL) {
  report.artifact.path = 'vendor/bash-native/engine/win32-x64/rubash.exe'
  report.note = 'Self-built from pinned upstream tag + 3 MIT behavioral patches (SpookyWaste) + startup-optimized release profile. Hash is provenance of shipped bytes; verify behaviourally.'
  writeFileSync(join(ROOT, 'vendor', 'bash-native', 'engine.lock.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('[done] FINAL ' + OUT + ' sha256=' + sha256 + ' bytes=' + bytes)
} else {
  writeFileSync(join(work, 'build-report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('[done] CANDIDATE ' + OUT + ' sha256=' + sha256 + ' bytes=' + bytes + ' (lock untouched)')
}
console.log('BUILD_REPORT ' + JSON.stringify({ out: OUT, bytes, sha256, buildSec, opt: OPT }))
