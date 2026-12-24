// Shared with the browser. Use synthetic examples only here.
export const people = ['小蓝', '阿橙', '小青', '小紫']
export const levels = [
  ['故障反馈', '已有功能未按预期工作'],
  ['功能请求', '建议新增或扩展功能'],
  ['使用咨询', '询问已有功能怎么用'],
]
export const validLevel = (n, labels = levels) => Number.isInteger(n) && n >= 0 && n < labels.length
export const fields = ['summary', 'reason', 'criterion', 'evidence']
export const blank = () => ({ summary: '', level: null, reason: '', criterion: '', evidence: '' })
export const complete = (o, labels = levels) =>
  fields.every((k) => o[k].trim()) && validLevel(o.level, labels)
export const states = {
  open: '待领取',
  draft: '标注中',
  review: '待复核',
  approved: '已通过',
  revise: '待修改',
  discarded: '已弃题',
  unreadable: '无法解密',
}

export function checkLabels(labels) {
  if (
    !Array.isArray(labels) ||
    labels.length < 2 ||
    labels.length > 9 ||
    labels.some(
      (pair) =>
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        pair.some((v) => typeof v !== 'string' || !v.trim() || v.length > 120),
    ) ||
    new Set(labels.map((pair) => pair[0].trim())).size !== labels.length
  )
    throw Error('Expected 2–9 unique [label, description] pairs')
}
