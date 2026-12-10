/**
 * 从 src/defaults.js 生成 cordis.patch.yml 的 config 块，避免文档与默认值漂移。
 * 跑法：node scripts/gen-config.mjs
 */
import { DEFAULTS } from '../src/defaults.js'
const lines = ['- id: ds-opt', '  name: dsh-ds-optimize', '  config:']
for (const [k, v] of Object.entries(DEFAULTS)) lines.push('    ' + k + ': ' + v)
console.log(lines.join('\n'))
