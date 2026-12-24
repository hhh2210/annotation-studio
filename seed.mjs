import { readFileSync } from 'node:fs'
import { blank } from './model.mjs'

// These are the only records available to a public demo session.
const examples = readFileSync(new URL('./examples/tasks.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
const samples = [
  [
    0,
    '切回项目后筛选状态丢失',
    '已有的筛选保存行为失效。',
    '重新进入项目后应保持原筛选。',
    '切换前后的列表和筛选按钮',
  ],
  null,
  [
    2,
    '询问平板如何单独静音',
    '已有按设备静音的设置。',
    '给出仅关闭平板声音的设置路径。',
    '按设备静音的说明',
  ],
  [
    0,
    '撤销删除导致重复展示',
    '恢复一项却产生两条记录。',
    '撤销后同一任务只出现一次。',
    '恢复记录和页面行数',
  ],
  [1, '建议增加游标分页', '现有接口没有游标选项。', '用返回的游标请求下一页。', '分页请求与响应示例'],
  null,
  [2, '核实访客的编辑权限', '现有权限表已给出限制。', '能回答改名和上传这两个问题。', '访客权限表'],
  [1, '让主题跟随系统', '当前只支持手动切换。', '系统主题变化后应用同步切换。', '主题设置界面'],
  [0, '响应中的时间缺少时区', '接口现象与文档不符。', '时间包含约定的 UTC 标志。', '时间字段的实际值'],
  null,
  null,
  [2, '确认增量同步参数', '现有文档已有说明。', '明确应传 updated_after。', '查询参数表'],
]
export function seed() {
  return examples.map((e, i) => {
    const sample = samples[i]
    const owner = sample ? i % 4 : null
    const status = !sample ? 'open' : i === 0 ? 'draft' : [2, 7].includes(i) ? 'review' : 'approved'
    const t = {
      ...e,
      source: e.id,
      id: String(i + 1).padStart(3, '0'),
      status,
      owner,
      reviewer: status === 'approved' ? (owner + 1) % 4 : null,
      note: '',
      version: 0,
      comments: [],
      items: [],
    }
    if (sample) {
      const [level, summary, reason, criterion, evidence] = sample
      t.items = [{ ...blank(), level, summary, reason, criterion, evidence }]
    }
    return t
  })
}
