/** 插件配置默认值：index.js 与设置页路由共用，避免两处漂移。 */
export const DEFAULTS = {
  triagePrompt: true,
  // 思维链注入：系统提示段「思考方法」（教怎么想：判定标准 → 关键变量 → 结论 → 反转条件）
  reasoningSysHint: false,
  // 第 2 轮起把思考方法写进模型自己上一条推理末尾（第 1 轮由系统段 bootstrap）
  reasoningMethodAppend: true,
  // 第 1 轮把方法作为 user 消息插入问题之前（只作用于请求，不写日志）
  reasoningMethodHint: true,
  // 思维链注入：进度同步写进模型自己上一条推理末尾（deriveMessages 补丁）
  progressGate: true,
  progressSteps: 8,
  progressMaxPerTurn: 8,
  todoNudge: true,
  todoReadTool: true,
  // 请求层精简：删填充行/去加粗/收敛碎行（只改模型看到的推理）
  reasoningRewrite: false,
  // 精简时一并去掉仪式化收尾（（够了）Calling.）
  reasoningRewriteRitual: false,
  codeNavTools: true,
  sessionToolset: true,
  bashNative: false,
  bashNativeTimeoutMs: 120000,
  // 进程退出后额外等待的排空时间：0 = 立即返回（输出已由 shell 退出保证），默认 150ms 兜底最后一批输出。
  bashNativePostExitWaitMs: 150,
  denyToolsGlobal: '',
}

export const CONFIG_KEYS = Object.keys(DEFAULTS)
