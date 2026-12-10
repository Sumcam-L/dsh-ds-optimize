import { setStepState } from './appendix.js'

/** 每个 step 的 pre-step 更新一次会话状态：附录计算靠它判断轮次/步骤。 */
export function installStepTracker(ctx) {
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      setStepState(payload?.agent?.session?.id, payload?.turn, payload?.step)
    } catch { /* 状态更新失败不影响本步 */ }
    return next()
  }, { prepend: true })
}
