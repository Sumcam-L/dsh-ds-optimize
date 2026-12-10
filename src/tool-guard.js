/**
 * 运行时工具守卫：按名字直接拒绝执行。
 *
 * 为什么不靠 toolset 的 restrict：预设里嵌套声明的工具（例如 ptc 预设的 pwsh）注册在
 * 子作用域，全局 definitions() 看不到它，restrict({deny}) 也就拦不住；而 PTC 的 SDK
 * 命名空间仍然能调到它。guard 挂在执行链路上，与注册在哪个作用域无关。
 *
 * 代价：它只能「拒绝」，不能让工具从工具表里消失（模型仍看得到名字）。
 */
export function parseToolList(raw) {
  if (Array.isArray(raw)) return [...new Set(raw.filter((v) => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()))]
  if (typeof raw !== 'string') return []
  return [...new Set(raw.split(',').map((v) => v.trim()).filter((v) => v !== ''))]
}

/** 安装守卫。返回 true 表示装上了（宿主提供 tools.guard）。 */
export function installToolGuard(ctx, names) {
  const blocked = new Set(names)
  if (blocked.size === 0) return false
  if (typeof ctx.tools?.guard !== 'function') return false
  ctx.effect(
    () => ctx.tools.guard((exec) => {
      const name = exec?.name
      if (typeof name !== 'string' || !blocked.has(name)) return undefined
      return `tool "${name}" is disabled by dsh-ds-optimize (denyToolsGlobal)`
    }),
    'dsh-ds-optimize: denyToolsGlobal guard',
  )
  return true
}
