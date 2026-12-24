import React, { useRef, useState, useEffect, useImperativeHandle } from 'react'
import {
  ArrowLeft,
  CloudCheck,
  BookOpen,
  Plus,
  Trash2,
  Check,
  ArrowRight,
  FileText,
  ClipboardCheck,
  FilePenLine,
  SkipForward,
  CornerUpLeft,
} from 'lucide-react'
import { Source } from './study.jsx'
import { levels, complete, blank } from '../model.mjs'
import { Bench, State, Modal } from './ui.jsx'

function Text({ title, placeholder, value, onChange, rows = 2 }) {
  return (
    <label className="field">
      {title}
      <textarea
        rows={rows}
        value={value}
        maxLength={1000}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}
function Options({ value, change }) {
  return (
    <div className="levelGroup">
      <div>选择标签</div>
      <div className="options">
        {levels.map(([l, d], i) => (
          <button key={i} aria-pressed={value === i} onClick={() => change(i)}>
            <b>
              <kbd>{i + 1}</kbd>
              {l}
            </b>
            <span>{d}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
function Record({ item, hide }) {
  return (
    <div className="record">
      <h3>内容摘要</h3>
      <p>{item.summary}</p>
      {!hide && item.level != null && (
        <>
          <h3>{levels[item.level][0]}</h3>
          <p>{item.reason}</p>
        </>
      )}
      <h3>验收判据</h3>
      <p>{item.criterion}</p>
      <h3>证据位置</h3>
      <p>{item.evidence}</p>
    </div>
  )
}

export default function Editor({
  ref,
  task: t,
  canEdit,
  reviewing,
  next,
  mutate,
  close,
  guide,
  explain,
  say,
  online,
}) {
  const [items, set] = useState(t.items),
    [i, select] = useState(0)
  const [choices, choose] = useState(t.items.map(() => null)),
    [note, write] = useState('')
  const [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [saving, status] = useState('已保存')
  const [modal, show] = useState('')
  const data = useRef(t.items),
    saved = useRef(t.items),
    row = useRef(t),
    pending = useRef(),
    timer = useRef(),
    working = useRef(false)
  const item = items[i]
  function update(arr) {
    data.current = arr
    set(arr)
    status('等待保存')
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 650)
  }
  function change(patch) {
    update(items.map((o, j) => (j === i ? { ...o, ...patch } : o)))
  }
  function rate(n) {
    if (reviewing) choose(choices.map((v, j) => (j === i ? n : v)))
    else if (canEdit) change({ level: n })
  }
  async function flush() {
    if (!canEdit) return true
    clearTimeout(timer.current)
    if (pending.current) return pending.current
    if (saved.current === data.current) return true
    pending.current = (async () => {
      try {
        status('保存中…')
        while (saved.current !== data.current) {
          const snapshot = data.current
          row.current = await mutate(row.current, 'save', { items: snapshot })
          saved.current = snapshot
        }
        status('已保存')
        fail('')
        return true
      } catch (e) {
        fail(explain(e))
        status('保存失败，点击重试')
        return false
      } finally {
        pending.current = null
      }
    })()
    return pending.current
  }
  const reviewDirty = reviewing && (choices.some((v) => v != null) || note.trim())
  async function safeLeave() {
    if (working.current) return false
    if (reviewDirty && !window.confirm('离开会放弃本次未提交的复核，确认离开？')) return false
    return flush()
  }
  useImperativeHandle(ref, () => ({ flush: safeLeave }))
  useEffect(() => {
    const warn = (e) => {
      if (saved.current !== data.current || reviewDirty || working.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    function saveHidden() {
      if (document.hidden) flush()
    }
    addEventListener('beforeunload', warn)
    document.addEventListener('visibilitychange', saveHidden)
    return () => {
      clearTimeout(timer.current)
      removeEventListener('beforeunload', warn)
      document.removeEventListener('visibilitychange', saveHidden)
    }
  }, [reviewDirty])
  useEffect(() => {
    function key(e) {
      if (e.isComposing || busy || document.querySelector('dialog[open]')) return
      if (e.metaKey || e.ctrlKey) {
        if (e.key === 's' && canEdit) {
          e.preventDefault()
          flush().then((ok) => {
            if (ok) say('草稿已保存')
          })
        }
        if (e.key === 'Enter' && (canEdit || reviewing)) {
          e.preventDefault()
          submit(reviewing ? 'approve' : 'submit')
        }
      } else if (
        !e.altKey &&
        !e.shiftKey &&
        /^[1-9]$/.test(e.key) &&
        Number(e.key) <= levels.length &&
        !e.target.matches('input,textarea,select,[contenteditable]')
      )
        rate(Number(e.key) - 1)
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  })
  async function submit(action) {
    if (working.current) return
    const bad = reviewing ? choices.findIndex((v) => v === null) : items.findIndex((o) => !complete(o))
    if (action !== 'discard' && action !== 'release' && bad >= 0) {
      select(bad)
      fail(
        reviewing
          ? '请给标注 ' + (bad + 1) + ' 独立选择标签'
          : '请补齐标注 ' + (bad + 1) + ' 的标签及所有文本字段',
      )
      return
    }
    if (['discard', 'return'].includes(action) && !note.trim()) {
      fail('请填写原因')
      return
    }
    working.current = true
    lock(true)
    try {
      if (!(await flush())) return
      const result = await mutate(row.current, action, { items, choices, note })
      const msg = {
        review: '已提交，等待其他成员复核',
        approved: '复核通过',
        revise: action === 'return' ? '已退回修改' : '标签判断不一致，已退回修改',
        discarded: '已记录弃题原因',
        open: '已放回待领取列表',
      }[result.status]
      close(msg, null, next)
    } catch (e) {
      fail(explain(e))
      show('')
    } finally {
      working.current = false
      lock(false)
    }
  }
  async function skip() {
    if (!(await safeLeave())) return
    if (
      canEdit &&
      items.every(
        (o) =>
          o.level === null && [o.summary, o.reason, o.evidence, o.criterion].every((v) => !v.trim()),
      ) &&
      t.status === 'draft'
    ) {
      try {
        await mutate(row.current, 'release')
      } catch (e) {
        fail(explain(e))
        return
      }
    }
    close(canEdit && items.some((o) => o.summary) ? '草稿已保留' : '已跳过', next)
  }
  function dismiss() {
    show('')
    if (!reviewing) write('')
  }
  return (
    <main className="wrap focus">
      <div className="between taskHead">
        <button
          className="back"
          disabled={busy}
          onClick={async () => {
            if (await safeLeave()) close()
          }}
        >
          <ArrowLeft />
          返回列表
        </button>
        <div className="meta">
          <Bench name={t.dataset} />
          <span>#{t.id}</span>
          <State name={t.status} />
        </div>
        {canEdit ? (
          <button className="save" onClick={flush}>
            <CloudCheck />
            {saving}
          </button>
        ) : (
          <span className="save">{reviewing ? '独立复核' : '只读'}</span>
        )}
      </div>
      <div className="columns">
        <aside className="source panel">
          <div className="sectionName">
            <FileText />
            任务材料<span className="demo">{t.source || '示例'}</span>
          </div>
          <h1>{t.title}</h1>
          <Source task={t} />
          {t.status === 'revise' && canEdit && (
            <div className="hint warning">
              <b>复核意见</b>
              <p>{t.note}</p>
              {t.choices?.map((v, j) => (
                <div key={j}>
                  标注 {j + 1} · {levels[v][0]}
                </div>
              ))}
            </div>
          )}
          <button className="link" onClick={guide}>
            <BookOpen />
            查看标注指南
          </button>
        </aside>
        <section className="sheet panel">
          <div className="between sheetHead">
            <div className="sectionName">
              {reviewing ? <ClipboardCheck /> : <FilePenLine />}
              {reviewing ? '独立复核' : canEdit ? '填写标注' : '标注详情'}
            </div>
            {canEdit && items.length < 5 && (
              <button
                className="link"
                disabled={busy}
                onClick={() => {
                  update([...items, blank()])
                  select(items.length)
                }}
              >
                <Plus />
                添加标注
              </button>
            )}
          </div>
          {items.length > 1 && (
            <div className="itemTabs">
              {items.map((o, j) => (
                <button key={j} aria-pressed={i === j} onClick={() => select(j)}>
                  标注 {j + 1}
                  {(reviewing ? choices[j] !== null : complete(o)) && <Check size={14} />}
                </button>
              ))}
              {canEdit && (
                <button
                  className="icon"
                  disabled={busy}
                  onClick={() => show('remove')}
                  aria-label="删除当前标注"
                >
                  <Trash2 />
                </button>
              )}
            </div>
          )}
          <fieldset disabled={busy}>
            {canEdit ? (
              <>
                <Text
                  title="内容摘要"
                  value={item.summary}
                  onChange={(summary) => change({ summary })}
                  placeholder="用一句话描述原文中的一件事。"
                />
                <Options value={item.level} change={rate} />
                <Text
                  title="分类依据"
                  value={item.reason}
                  onChange={(reason) => change({ reason })}
                  placeholder="简述为何选择这个标签。"
                />
                <Text
                  title="验收判据"
                  value={item.criterion}
                  onChange={(criterion) => change({ criterion })}
                  placeholder="如何判断这件事已得到处理？"
                />
                <Text
                  rows={1}
                  title="证据位置"
                  value={item.evidence}
                  onChange={(evidence) => change({ evidence })}
                  placeholder="指出关键原句、文档或字段。"
                />
              </>
            ) : item ? (
              <>
                {reviewing && (
                  <div className="hint">
                    原标签与分类依据已隐藏。请核对摘要和判据，并独立选择标签。若判断不同，系统会退回给标注人。
                  </div>
                )}
                <Record item={item} hide={reviewing} />
                {reviewing && (
                  <>
                    <Options value={choices[i]} change={rate} />
                    <Text
                      title="复核意见"
                      value={note}
                      onChange={write}
                      placeholder="退回时必填。请注明标注编号及修改建议。"
                    />
                  </>
                )}
              </>
            ) : (
              <div className="empty">其他成员的草稿仅本人可见</div>
            )}
            {!reviewing && !canEdit && t.note && <p>备注 · {t.note}</p>}
          </fieldset>
          {(error || !online) && (
            <p role="alert" className="warn">
              {error || '正在重新连接，请确认保存状态后再离开。'}
            </p>
          )}
          {(canEdit || reviewing) && (
            <div className="sheetFoot">
              {canEdit ? (
                <button className="quiet" disabled={busy} onClick={() => show('discard')}>
                  弃题
                </button>
              ) : (
                <button className="quiet" disabled={busy} onClick={() => submit('return')}>
                  <CornerUpLeft />
                  退回修改
                </button>
              )}
              <button className="outline" onClick={skip} disabled={busy}>
                <SkipForward />
                跳过
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() => submit(reviewing ? 'approve' : 'submit')}
              >
                {reviewing ? '提交复核' : '提交标注'}
                <ArrowRight />
              </button>
            </div>
          )}
        </section>
      </div>
      {modal && (
        <Modal title={modal === 'discard' ? '确认弃题' : '删除标注 ' + (i + 1) + '？'} close={dismiss}>
          {modal === 'discard' ? (
            <>
              <p>弃题会从正常队列移除，不计入通过数。如果只是暂时没想好，请使用跳过。</p>
              <Text
                title="弃题原因"
                value={note}
                onChange={write}
                placeholder="例如，没有可核验的结果。"
              />
            </>
          ) : (
            <p>将删除当前标注和它的判据，其他标注会保留。</p>
          )}
          <div className="actions">
            <button className="outline" onClick={dismiss}>
              取消
            </button>
            <button
              className="primary danger"
              disabled={busy || (modal === 'discard' && !note.trim())}
              onClick={() => {
                if (modal === 'discard') submit('discard')
                else {
                  update(items.filter((_, j) => i !== j))
                  select(0)
                  show('')
                }
              }}
            >
              确认{modal === 'discard' ? '弃题' : '删除'}
            </button>
          </div>
        </Modal>
      )}
    </main>
  )
}
