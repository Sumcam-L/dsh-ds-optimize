/** 插件配置默认值：index.js 与设置页路由共用，避免两处漂移。 */
export const DEFAULTS = {
  triagePrompt: true,
  // 英文推理（拉丁占比 > 阈值）时，在该条思维链末尾补一句中文自我提醒
  reasoningLangGuard: false,
  reasoningLangThreshold: 0.8,
  // 追加文案改用结构化三段式（①结论 ②依据 ③验证），实测能把推理长度砍一半
  reasoningLangStructured: false,
  // 首轮空注入：轮结束后把首轮 reasoning 换成提示词，再自动开第二轮
  reasoningKickoff: false,
  // 首轮注入：pre-step 里追加一条 user 提示（不写会话日志）
  reasoningHint: false,
  // 测试：把前 5 步推理整段替换成无意义词堆叠
  reasoningJunkTest: false,
  // 请求层精简：删填充行/去加粗/收敛碎行（只改模型看到的推理）
  reasoningRewrite: false,
  // 精简时一并去掉仪式化收尾（（够了）Calling.）
  reasoningRewriteRitual: false,
  // 构造思维链：在请求最前面插入几段「只带 reasoning」的示范对话（按线路自动选择承载方式）
  reasoningSeed: false,
  reasoningSeedRounds: 2,
  derivePatchTest: false,
  // 系统提示段：要求用中文写推理
  reasoningSysHint: false,
  // 进度闸门（原 silenceGate）：连续 N 步只调工具 → 注入 todo 状态 + 最近用户要求
  progressGate: true,
  progressSteps: 8,
  progressMaxPerTurn: 8,
  todoNudge: true,
  todoReadTool: true,
  // 手动 /prune-reasoning 命令：删除旧回合推理里的填充行（默认只预览，apply 才改写）
  // assistant/message 不能 surface-replace（session 硬约束），逐字裁剪不可行 → 默认关闭
  reasoningPrune: false,
  reasoningPruneKeepTurns: 2,
  reasoningPruneAuto: false,
  reasoningPruneAutoMinChars: 100,
  codeNavTools: true,
  sessionToolset: true,
  bashNative: false,
  bashNativeTimeoutMs: 120000,
  // 进程退出后额外等待的排空时间：0 = 立即返回（输出已由 shell 退出保证），默认 150ms 兜底最后一批输出。
  bashNativePostExitWaitMs: 150,
  denyToolsGlobal: '',
}

export const CONFIG_KEYS = Object.keys(DEFAULTS)
