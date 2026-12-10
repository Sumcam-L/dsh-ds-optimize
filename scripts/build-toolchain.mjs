#!/usr/bin/env node
/**
 * 可复现构建 POSIX 工具链（路线 B：源码构建）。
 * 跑法（full-access 上下文，如 pwsh / Electron node；不经 rubash 沙箱）：
 *   node scripts/build-toolchain.mjs            # 全部组件
 *   TC_ONLY=coreutils node scripts/build-toolchain.mjs   # 只重建 coreutils
 * 组件：uutils coreutils 0.12.0（windows,stat）/ findutils 0.11.0 / grep 0.2.0 / sed 0.3.0 / jaq 3.1.2 / goawk。
 * 每个 Rust 组件：MIT 功能补丁 + path-alias 注入 + wild-stub 替换（jaq 除外）+ cargo build --release。
 * 直接 spawn curl/tar/git/cargo/go（不经 bash），避免 rubash 子进程沙箱拒写 D:/C:。
 * 产物硬链接成各命令名装入 vendor/bash-native/toolchain/win32-x64，写 toolchain.lock.json。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, linkSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve, dirname, delimiter, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TC = join(ROOT, 'vendor', 'bash-native', 'toolchain', 'win32-x64')
const PATCH_BASE = 'https://raw.githubusercontent.com/SpookyWaste/dsh-bash-native/main/patches'
const cargoHome = process.env.CARGO_HOME || 'D:/Sumcam/Rust/.cargo'
const rustupHome = process.env.RUSTUP_HOME || 'D:/Sumcam/Rust/.rustup'
const SYS32 = (process.env.SystemRoot || 'C:\\Windows') + '\\System32'
const CURL = join(SYS32, 'curl.exe')
const TAR = join(SYS32, 'tar.exe')
const GIT = existsSync('C:/Program Files/Git/cmd/git.exe') ? 'C:/Program Files/Git/cmd/git.exe' : 'git'
const CARGO = join(cargoHome, 'bin', 'cargo.exe')
const GO = existsSync('E:/Program Files/Go/bin/go.exe') ? 'E:/Program Files/Go/bin/go.exe' : 'go'
const ONLY = process.env.TC_ONLY || ''

const work = join(ROOT, 'vendor', 'bash-native', '.tc-build')
rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true })
mkdirSync(join(work, 'patches'), { recursive: true })

function run(exe, args, cwd, env) {
  console.log('[run] ' + basename(exe) + ' ' + args.join(' '))
  return execFileSync(exe, args, { cwd, env: env || process.env, encoding: 'utf8', stdio: ['ignore', 'inherit', 'inherit'], maxBuffer: 64 * 1024 * 1024 })
}
// bsdtar 在 Windows 建符号链接（如 coreutils 各 LICENSE）会报 Invalid argument，但源码已完整解出；
// LICENSE 对构建无用，容错忽略 symlink 错误，仅校验目标目录确实解出。
function extract(tarball, expectDir) {
  try { run(TAR, ['xzf', tarball, '-C', work], work) }
  catch (e) { console.log('[tar] tolerated symlink errors: ' + String(e?.message ?? e).slice(0, 120)) }
  if (!existsSync(expectDir)) throw new Error('extraction failed: ' + expectDir + ' missing')
}
const cargoEnv = {
  ...process.env, CARGO_HOME: cargoHome, RUSTUP_HOME: rustupHome,
  PATH: join(cargoHome, 'bin') + delimiter + dirname(GO) + delimiter + (process.env.PATH || ''),
}

// wild-stub + path-alias assets
mkdirSync(join(work, 'wild-stub', 'src'), { recursive: true })
run(CURL, ['-sL', '-o', join(work, 'wild-stub', 'Cargo.toml'), PATCH_BASE + '/wild-stub/Cargo.toml'], work)
run(CURL, ['-sL', '-o', join(work, 'wild-stub', 'src', 'lib.rs'), PATCH_BASE + '/wild-stub/src/lib.rs'], work)
run(CURL, ['-sL', '-o', join(work, 'dsh_path_alias.rs'), PATCH_BASE + '/toolchain/path-alias/dsh_path_alias.rs'], work)
run(CURL, ['-sL', '-o', join(work, 'dsh_path_alias.go'), PATCH_BASE + '/toolchain/path-alias/dsh_path_alias.go'], work)
const wildPath = join(work, 'wild-stub').replace(/\\/g, '/')

const COMPONENTS = [
  { name: 'coreutils', repo: 'uutils/coreutils', tag: '0.12.0', wild: true, features: 'windows', patches: ['toolchain/coreutils/0001-path-alias-in-argv', 'toolchain/coreutils/0002-keep-the-os-error-code', 'toolchain/coreutils/0003-tail-reads-the-last-block', 'toolchain/coreutils/0004-refuse-a-final-dot', 'toolchain/coreutils/0005-du-windows-directory-enumeration'], applets: 'multi' },
  { name: 'grep', repo: 'uutils/grep', tag: '0.2.0', wild: true, patches: ['toolchain/grep/0001-path-alias-in-argv'], applets: ['grep'] },
  { name: 'sed', repo: 'uutils/sed', tag: '0.3.0', wild: true, patches: ['toolchain/sed/0002-path-alias-in-argv', 'toolchain/sed/0003-word-boundary-escape'], applets: ['sed'] },
  { name: 'findutils', repo: 'uutils/findutils', tag: '0.11.0', wild: true, patches: ['toolchain/findutils/0001-xargs-backslash-is-a-separator-on-windows', 'toolchain/findutils/0002-path-alias-in-argv'], applets: ['find', 'xargs', 'locate', 'updatedb'] },
  { name: 'jaq', repo: '01mf02/jaq', tag: 'v3.1.2', wild: false, patches: ['toolchain/jaq/0001-path-alias-in-argv'], applets: { jaq: 'jq' } },
]
mkdirSync(TC, { recursive: true })
for (const c of COMPONENTS) {
  if (ONLY && c.name !== ONLY) continue
  console.log('===== ' + c.name + ' =====')
  run(CURL, ['-sL', '-o', join(work, c.name + '.tar.gz'), 'https://codeload.github.com/' + c.repo + '/tar.gz/refs/tags/' + c.tag], work)
  const dir = join(work, c.name + '-' + c.tag.replace(/^v/, ''))
  extract(join(work, c.name + '.tar.gz'), dir)
  run(GIT, ['init', '-q', '.'], dir)
  run(GIT, ['add', '-A'], dir)
  run(GIT, ['-c', 'user.email=b@b', '-c', 'user.name=b', 'commit', '-qm', 'base'], dir)
  for (const p of c.patches) {
    const pf = join(work, 'patches', p.replace(/\//g, '_') + '.patch')
    run(CURL, ['-sL', '-o', pf, PATCH_BASE + '/' + p + '.patch'], work)
    run(GIT, ['apply', pf], dir)
  }
  copyFileSync(join(work, 'dsh_path_alias.rs'), join(dir, 'dsh_path_alias.rs'))
  if (c.wild) {
    const manifest = join(dir, 'Cargo.toml'); let t = readFileSync(manifest, 'utf8')
    if (!t.includes('[patch.crates-io]')) writeFileSync(manifest, t.trimEnd() + '\n\n[patch.crates-io]\nwild = { path = "' + wildPath + '" }\n')
    run(CARGO, ['update', '-p', 'wild'], dir, cargoEnv)
  }
  run(CARGO, ['build', '--release', ...(c.features ? ['--features', c.features] : [])], dir, cargoEnv)
  const rel = join(dir, 'target', 'release')
  if (c.applets === 'multi') {
    const cu = join(rel, 'coreutils.exe'); copyFileSync(cu, join(TC, 'coreutils.exe'))
    const names = JSON.parse(execFileSync(join(TC, 'coreutils.exe'), ['--list'], { encoding: 'utf8' }).replace(/[\[\],]/g, ' ').trim().split(/\s+/).filter(x => /^[a-z_]/.test(x)).map(x => '"' + x + '"').join(','))
    for (const n of names) { if (n === 'coreutils') continue; const d = join(TC, n + '.exe'); if (existsSync(d)) rmSync(d); linkSync(join(TC, 'coreutils.exe'), d) }
    console.log('[coreutils] applets: ' + names.length + (names.includes('stat') ? ' (stat INCLUDED)' : ' (stat MISSING)'))
  } else if (Array.isArray(c.applets)) {
    for (const n of c.applets) copyFileSync(join(rel, n + '.exe'), join(TC, n + '.exe'))
  } else {
    for (const [from, to] of Object.entries(c.applets)) copyFileSync(join(rel, from + '.exe'), join(TC, to + '.exe'))
  }
}
// goawk (Go)
if (!ONLY || ONLY === 'goawk') {
  console.log('===== goawk =====')
  run(CURL, ['-sL', '-o', join(work, 'goawk.tar.gz'), 'https://codeload.github.com/benhoyt/goawk/tar.gz/refs/heads/master'], work)
  const gdir = join(work, 'goawk-master')
  extract(join(work, 'goawk.tar.gz'), gdir)
  run(GIT, ['init', '-q', '.'], gdir); run(GIT, ['add', '-A'], gdir); run(GIT, ['-c', 'user.email=b@b', '-c', 'user.name=b', 'commit', '-qm', 'base'], gdir)
  for (const p of ['toolchain/goawk/0001-no-windows-wildcard-expansion', 'toolchain/goawk/0002-path-alias-in-argv']) {
    const pf = join(work, 'patches', p.replace(/\//g, '_') + '.patch')
    run(CURL, ['-sL', '-o', pf, PATCH_BASE + '/' + p + '.patch'], work); run(GIT, ['apply', pf], gdir)
  }
  copyFileSync(join(work, 'dsh_path_alias.go'), join(gdir, 'dsh_path_alias.go'))
  run(GO, ['build', '-o', 'goawk.exe', '.'], gdir, cargoEnv)
  copyFileSync(join(gdir, 'goawk.exe'), join(TC, 'awk.exe'))
}
// lock（从完整 TC 再生，含未重建组件）
const files = readdirSync(TC).filter(f => f.endsWith('.exe')); const byHash = {}
for (const f of files) { const b = readFileSync(join(TC, f)); const h = createHash('sha256').update(b).digest('hex'); (byHash[h] ||= { bytes: b.length, names: [] }).names.push(f.replace(/\.exe$/, '')) }
writeFileSync(join(ROOT, 'vendor', 'bash-native', 'toolchain.lock.json'), JSON.stringify({ version: 1, target: 'x86_64-pc-windows-msvc', build: 'source (route B): uutils coreutils 0.12.0 (windows) / findutils 0.11.0 / grep 0.2.0 / sed 0.3.0 / jaq 3.1.2 / goawk; wild-stub + path-alias + per-component MIT patches; uucore errno override skipped', binaries: Object.entries(byHash).map(([sha256, v]) => ({ sha256, bytes: v.bytes, names: v.names.sort() })), namesTotal: files.length }, null, 2) + '\n')
console.log('[done] ' + files.length + ' names, ' + Object.keys(byHash).length + ' distinct binaries')
