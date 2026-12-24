import React, { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  BookOpen,
  LayoutGrid,
  ClipboardCheck,
  ChartColumn,
  ChevronDown,
  ArrowRight,
  Check,
  Search,
  Download,
  Link2,
  PencilLine,
  Plus,
  Users,
  ListFilter,
  ChevronRight,
  FileCheck2,
} from 'lucide-react'
import { people, states, levels } from '../model.mjs'
import {
  datasetInfo,
  team,
  study,
  Gate,
  studyApi,
  identity,
  logout,
  Preview,
  Sources,
} from './study.jsx'
import Editor from './editor.jsx'
import './style.css'

import { Bench, State, Avatar, Owner, Modal } from './ui.jsx'
const pages = [
  ['任务大厅', LayoutGrid],
  ['交叉复核', ClipboardCheck],
  ['团队进度', ChartColumn],
]
const mine = (t, u) => t.owner === u && ['draft', 'revise'].includes(t.status)
const canCheck = (t, u) => t.status === 'review' && t.owner !== u
const count = (list, state) => list.filter((t) => t.status === state).length
const api = async (body) => {
  if (study) return studyApi(body)
  const r = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(14000),
  })
  if (!r.headers.get('Content-Type')?.includes('application/json')) throw Error('服务暂时无法连接')
  const result = await r.json()
  if (!r.ok) throw Error(result.error)
  return result
}
const explain = (e) =>
  e.name === 'TimeoutError' || e instanceof TypeError ? '网络连接中断，请稍后重试' : e.message
const key = 'annotation.preview'
function session() {
  if (study) return identity()
  const hash = location.hash.slice(1)
  const room = /^[0-9a-f]{36}$/.test(hash) ? hash : localStorage.getItem(key)
  const user = Number(sessionStorage.getItem(room) || localStorage.getItem(room) || 0)
  return { room, user: people[user] ? user : 0 }
}
function choose(room, user) {
  if (study) return
  localStorage.setItem(key, room)
  localStorage.setItem(room, user)
  sessionStorage.setItem(room, user)
  history.replaceState({}, '', location.pathname + '#' + room)
}
function Guide() {
  return (
    <div className="guide">
      <p>先读原文与背景。每条标注写一件可核验的事，同时记录分类依据、验收判据和证据位置。</p>
      {levels.map(([name, description]) => (
        <p key={name}>
          <strong>{name}</strong>
          <br />
          {description}
        </p>
      ))}
      <p>
        另一位成员独立选择标签。意见不一致时自动退回，修改后可再次提交。
        {!study && '演示环境可在右上角切换身份。'}
      </p>
      <div className="hint">
        在标注页用 数字键选择标签，⌘ 或 Ctrl + S 保存，⌘ 或 Ctrl + Enter
        提交。输入文字时不触发数字快捷键。
      </div>
    </div>
  )
}
function Progress({ tasks, select }) {
  const done = count(tasks, 'approved')
  const groups = ['approved', 'review', 'draft', 'revise', 'open', 'discarded', 'unreadable']
    .map((s) => [s, count(tasks, s)])
    .filter(([, n]) => n)
  return (
    <section className="progress">
      <div className="progressInner">
        <div className="summary">
          <strong>
            {Math.round((100 * done) / tasks.length)}
            <span>%</span>
          </strong>
          <div>
            <b>团队完成度</b>
            <div className="muted">
              {done} / {tasks.length} 题已通过复核
            </div>
          </div>
        </div>
        <div className="track" aria-hidden>
          {groups.map(([s, n]) => (
            <span key={s} className={s} style={{ flex: n }} />
          ))}
        </div>
        <div className="legend">
          {groups.map(([s, n]) => (
            <button key={s} disabled={!select} className={'legendKey ' + s} onClick={() => select?.(s)}>
              <i />
              {states[s]}
              <b>{n}</b>
            </button>
          ))}
        </div>
      </div>
      <img aria-hidden src="/sheets.svg" alt="" />
    </section>
  )
}

function selectedBy(t, filter) {
  return (
    (!filter.dataset || t.dataset === filter.dataset) &&
    [t.title, t.id, t.stable_id, t.dataset, t.source]
      .join(' ')
      .toLowerCase()
      .includes(filter.q.trim().toLowerCase())
  )
}
function List({ tasks, user, review, open, preview, filter, setFilter, busy }) {
  const { q, dataset, state, own } = filter
  function change(props) {
    setFilter({ ...filter, ...props })
  }
  const pool = review ? tasks.filter((t) => canCheck(t, user)) : tasks
  const matches = pool.filter(
    (t) =>
      (review || ((!state || state === t.status) && (!own || t.owner === user))) &&
      selectedBy(t, filter),
  )
  const reset = () => setFilter(emptyFilter)
  return (
    <section className="list">
      <div className="toolbar between">
        {review ? (
          <h2>
            可复核 <small>{pool.length}</small>
          </h2>
        ) : (
          <div className="tabs">
            {['全部任务', '我的任务'].map((s, i) => (
              <button key={s} aria-pressed={own === !!i} onClick={() => change({ own: !!i, state: '' })}>
                {s}
                <small>{i ? tasks.filter((t) => t.owner === user).length : tasks.length}</small>
              </button>
            ))}
          </div>
        )}
        <div className="filters">
          <label className="search">
            <Search size={16} />
            <input
              aria-label="搜索任务"
              value={q}
              onChange={(e) => change({ q: e.target.value })}
              placeholder="搜索任务或编号"
              type="search"
            />
          </label>
          <label className="select">
            <select
              aria-label="按数据集筛选"
              value={dataset}
              onChange={(e) => change({ dataset: e.target.value })}
            >
              <option value="">全部数据集</option>
              {[...new Set(tasks.map((t) => t.dataset))].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <ChevronDown size={14} />
          </label>
          {!review && (
            <label className="select status">
              <ListFilter size={15} />
              <select
                aria-label="按状态筛选"
                value={state}
                onChange={(e) => change({ state: e.target.value })}
              >
                <option value="">全部状态</option>
                {Object.entries(states).map(([s, n]) => (
                  <option key={s} value={s}>
                    {n}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </label>
          )}
        </div>
      </div>
      <div className="tableWrap">
        <table>
          <thead>
            <tr>
              <th>编号</th>
              <th>任务名称</th>
              <th>数据集</th>
              <th>状态</th>
              {!review && <th>标注人</th>}
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {matches.map((t) => {
              const label =
                t.status === 'open'
                  ? '领取标注'
                  : mine(t, user)
                    ? t.status === 'revise'
                      ? '修改标注'
                      : '继续标注'
                    : canCheck(t, user)
                      ? '开始复核'
                      : '查看'
              return (
                <tr
                  key={t.id}
                  onClick={() => {
                    if (!busy) preview(t.id)
                  }}
                >
                  <td className="id">#{t.id}</td>
                  <td className="title">
                    <button
                      className="taskTitle"
                      onClick={(e) => {
                        e.stopPropagation()
                        preview(t.id)
                      }}
                    >
                      {t.title}
                      {!!t.comments.length && <small>{t.comments.length} 条讨论</small>}
                    </button>
                  </td>
                  <td>
                    <Bench name={t.dataset} />
                  </td>
                  <td>
                    <State name={t.status} />
                  </td>
                  {!review && (
                    <td>
                      <Owner user={t.owner} />
                    </td>
                  )}
                  <td className="act">
                    <button
                      disabled={busy}
                      className={label === '查看' ? 'dim' : ''}
                      onClick={(e) => {
                        e.stopPropagation()
                        open(t)
                      }}
                    >
                      {label}
                      <ChevronRight size={15} />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!matches.length && (
          <div className="empty">
            <FileCheck2 />
            {!pool.length ? '已处理所有可复核任务' : '没有符合条件的任务'}
            {!!pool.length && (
              <button className="link" onClick={reset}>
                清除筛选
              </button>
            )}
          </div>
        )}
        {!!matches.length && <div className="foot">共 {matches.length} 道任务</div>}
      </div>
    </section>
  )
}
function Team({ tasks, filter }) {
  const approved = tasks.filter((t) => t.status === 'approved')
  const items = approved.flatMap((t) => t.items)
  return (
    <>
      <Progress tasks={tasks} select={filter} />
      <div className="teamGrid">
        <section className="panel">
          <h2>
            <Users />
            成员进度
          </h2>
          <table>
            <thead>
              <tr>
                <th>成员</th>
                <th>进行中</th>
                <th>待复核</th>
                <th>已通过</th>
                <th>帮他人复核通过</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p, i) => {
                const own = tasks.filter((t) => t.owner === i)
                return (
                  <tr key={p}>
                    <td>
                      <Owner user={i} />
                    </td>
                    <td>{own.filter((t) => mine(t, i)).length}</td>
                    <td>{count(own, 'review')}</td>
                    <td>{count(own, 'approved')}</td>
                    <td>{approved.filter((t) => t.reviewer === i).length}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
        <section className="panel distribution">
          <h2>
            已通过的标注 <small>{items.length}</small>
          </h2>
          {levels.map(([l], i) => {
            const n = items.filter((o) => o.level === i).length
            return (
              <div key={l}>
                <div className="between">
                  {l}
                  <b>{n}</b>
                </div>
                <progress value={n} max={items.length || 1} />
              </div>
            )
          })}
          <p className="muted">一题可有多个标注，完成度按题数计算。</p>
        </section>
      </div>
      <section className="panel byBench">
        <h2>各数据集进度</h2>
        {[...new Set(tasks.map((t) => t.dataset))].map((b) => {
          const group = tasks.filter((t) => t.dataset === b)
          return (
            <button key={b} onClick={() => filter('', b)}>
              <Bench name={b} />
              <progress value={count(group, 'approved')} max={group.length} />
              {count(group, 'approved')} / {group.length} 题<ChevronRight size={16} />
            </button>
          )
        })}
      </section>
    </>
  )
}
const emptyFilter = { own: false, q: '', dataset: '', state: '' }
function App() {
  const [{ room, user }, setSession] = useState(session)
  const info = datasetInfo()
  const [tasks, set] = useState([]),
    [online, live] = useState(false),
    [err, fail] = useState('')
  const [page, go] = useState(0),
    [modal, show] = useState(''),
    [busy, lock] = useState(false)
  const [filter, setFilter] = useState(emptyFilter),
    [toast, message] = useState('')
  const [preview, setPreview] = useState(null)
  const [active, edit] = useState(null),
    timer = useRef(),
    rev = useRef(-1)
  const editor = useRef(null),
    working = useRef(false)
  function say(txt, suggest) {
    message({ txt, suggest })
    clearTimeout(timer.current)
    timer.current = setTimeout(() => message(''), suggest ? 7500 : 3400)
  }
  function update(res) {
    if (res.tasks && res.rev >= rev.current) {
      rev.current = res.rev
      set(res.tasks)
    }
    live(true)
    fail('')
  }
  async function fresh() {
    try {
      fail('')
      const data = await api({ action: 'new', user: 0 })
      choose(data.room, 0)
      rev.current = -1
      set([])
      setSession(session())
      go(0)
      show('')
      setFilter(emptyFilter)
    } catch (e) {
      fail(explain(e))
      say(explain(e))
    }
  }
  useEffect(() => {
    if (!room) {
      fresh()
      return
    }
    choose(room, user)
    let done = false,
      clock
    async function poll() {
      try {
        const res = await api({ action: 'read', room, user, since: rev.current })
        if (!done) update(res)
      } catch (e) {
        if (!done) {
          live(false)
          fail(explain(e))
        }
      }
      if (!done) clock = setTimeout(poll, document.hidden ? 15000 : 3500)
    }
    poll()
    return () => {
      done = true
      clearTimeout(clock)
    }
  }, [room, user])
  async function mutate(t, action, values = {}) {
    const res = await api({ action, room, user, id: t.id, version: t.version, ...values })
    update(res)
    return res.tasks.find((s) => s.id === t.id)
  }
  async function open(t) {
    if (t.status === 'unreadable') {
      setPreview(t.id)
      return
    }
    if (working.current) return
    working.current = true
    lock(true)
    try {
      message('')
      const row = t.status === 'open' ? await mutate(t, 'claim') : t
      edit(row)
      window.scrollTo(0, 0)
    } catch (e) {
      say(explain(e))
    } finally {
      working.current = false
      lock(false)
    }
  }
  function navigate(n, params = emptyFilter) {
    message('')
    edit(null)
    go(n)
    setFilter(params)
    window.scrollTo(0, 0)
  }
  async function leave(n) {
    if (!editor.current || (await editor.current.flush())) navigate(n)
  }
  function closed(txt, next, suggest) {
    edit(null)
    if (txt) say(txt, suggest)
    if (next) open(next)
    else window.scrollTo(0, 0)
  }
  async function download(type) {
    try {
      const rows = await api({ action: 'export', type, user, room })
      if (!rows.length) {
        show('')
        say('暂无已通过的标注')
        return
      }
      const link = document.createElement('a')
      link.href = URL.createObjectURL(
        new Blob([rows.map((r) => JSON.stringify(r)).join('\n') + '\n'], {
          type: 'application/x-ndjson',
        }),
      )
      link.download =
        (info ? info.usage + '-v' + info.version + '-' : '') +
        (study ? 'annotations-' : 'demo-') +
        type +
        '.jsonl'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 2000)
      say('已导出 ' + rows.length + ' 个标注')
      show('')
    } catch (e) {
      say(explain(e))
    }
  }
  const pending = tasks.filter((t) => canCheck(t, user))
  const queue = tasks.filter((t) => selectedBy(t, filter))
  const actionable = queue.filter(
    (t) => (!filter.own || t.owner === user) && (!filter.state || t.status === filter.state),
  )
  const reviewNext = queue.find((t) => canCheck(t, user))
  const nextTask =
    actionable.find((t) => mine(t, user) && t.status === 'revise') ||
    actionable.filter((t) => mine(t, user)).sort((a, b) => (b.touched || 0) - (a.touched || 0))[0] ||
    actionable.find((t) => t.status === 'open')
  function jump(state, dataset = '') {
    navigate(0, { ...emptyFilter, state, dataset })
    requestAnimationFrame(() => document.querySelector('.toolbar')?.scrollIntoView({ block: 'start' }))
  }
  const isReview = active && canCheck(active, user)
  const later = (isReview ? queue : actionable).filter(
    (t) => t.id !== active?.id && (isReview ? canCheck(t, user) : mine(t, user) || t.status === 'open'),
  )
  const next = later.find((t) => t.id > active?.id) || later[0]
  const selected = tasks.find((t) => t.id === preview)
  const link = location.origin + location.pathname + '#' + room
  return (
    <>
      <header>
        <div className="top wrap">
          <button className="brand" onClick={() => leave(0)}>
            <img alt="" src="/mark.svg" />
            Annotation Studio
          </button>
          <nav>
            {pages.map(([label, Icon], i) => (
              <button key={i} aria-current={page === i ? 'page' : undefined} onClick={() => leave(i)}>
                <Icon size={17} />
                {label}
                {i === 1 && !!pending.length && <small>{pending.length}</small>}
              </button>
            ))}
          </nav>
          <div className="userbar">
            {info && (
              <strong className="versionPill">
                {info.usage === 'TEST-ONLY' ? 'TEST-ONLY · ' : ''}v{info.version}
              </strong>
            )}
            <button className="book" onClick={() => show('guide')}>
              <BookOpen size={17} />
              <span>标注指南</span>
            </button>
            <button
              className="identity"
              aria-label={study ? '成员信息' : '切换演示身份'}
              onClick={() => show('user')}
            >
              <Avatar user={user} />
              {people[user]}
              <ChevronDown size={14} />
            </button>
          </div>
        </div>
      </header>
      {info && err?.includes('题库已更新') && (
        <div className="versionNotice" role="alert">
          {err}
          <button className="link" onClick={() => location.reload()}>
            刷新题库
          </button>
        </div>
      )}
      {!tasks.length ? (
        <div className="empty">
          {err || '正在读取任务…'}
          {err && (
            <>
              <button className="outline" onClick={() => location.reload()}>
                重试
              </button>
              <button className="link" onClick={study ? logout : fresh}>
                {study ? '重新进入' : '新建演示'}
              </button>
            </>
          )}
        </div>
      ) : active ? (
        <Editor
          key={active.id + ':' + active.version}
          ref={editor}
          task={active}
          user={user}
          canEdit={mine(active, user)}
          reviewing={isReview}
          next={next}
          mutate={mutate}
          close={closed}
          guide={() => show('guide')}
          explain={explain}
          say={say}
          online={online}
        />
      ) : (
        <main className="wrap">
          <div className="between pageHead">
            <div>
              <div className="headline">
                <h1>{page === 0 ? '标注工作台' : pages[page][0]}</h1>
                <span className="demo">{team ? '团队项目' : study ? '双人项目' : '示例项目'}</span>
              </div>
              <div className="sub">
                {online ? (
                  <span className="sync">
                    <i />
                    实时同步
                  </span>
                ) : (
                  <span className="warn">连接中断，正在重试</span>
                )}
                <span>
                  {page === 1
                    ? '独立判断每个标注的标签，提交前隐藏原标注'
                    : page === 2
                      ? '每道题通过复核后计入一次'
                      : new Set(tasks.map((t) => t.dataset)).size +
                        ' 个数据集 · ' +
                        tasks.length +
                        ' 道任务'}
                </span>
              </div>
            </div>
            <div className="actions">
              {page !== 1 && (
                <button className="outline" onClick={() => show('share')}>
                  {study ? <BookOpen /> : <Link2 />}
                  {study ? '题库来源' : '协作链接'}
                </button>
              )}
              {page === 2 ? (
                study && user !== 0 ? null : (
                  <button className="primary" onClick={() => show('export')}>
                    <Download />
                    导出数据
                  </button>
                )
              ) : page === 0 ? (
                <button className="primary" disabled={!nextTask || busy} onClick={() => open(nextTask)}>
                  <PencilLine />
                  {!nextTask ? '暂无可领任务' : mine(nextTask, user) ? '继续标注' : '领取下一题'}
                  <ArrowRight />
                </button>
              ) : (
                <button
                  className="primary"
                  disabled={!reviewNext || busy}
                  onClick={() => open(reviewNext)}
                >
                  <ClipboardCheck />
                  开始复核
                  <ArrowRight />
                </button>
              )}
            </div>
          </div>
          {page === 0 && <Progress tasks={tasks} select={jump} />}
          {page !== 2 && (
            <p className="tips">点任务名称查看材料、留言讨论。点击右侧操作才会领题或开始复核。</p>
          )}
          {page === 2 ? (
            <Team tasks={tasks} filter={jump} />
          ) : (
            <List
              {...{
                tasks,
                user,
                review: page === 1,
                open,
                preview: setPreview,
                filter,
                setFilter,
                busy,
              }}
            />
          )}
        </main>
      )}
      {selected && (
        <Modal title="题目讨论" close={() => setPreview(null)}>
          <Preview
            t={selected}
            user={user}
            start={open}
            close={() => setPreview(null)}
            mutate={mutate}
          />
        </Modal>
      )}
      {modal && (
        <Modal
          close={() => show('')}
          title={
            {
              guide: '标注指南',
              user: study ? '成员信息' : '切换演示身份',
              share: study ? '题库来源' : '协作链接',
              export: '导出已通过的标注',
            }[modal]
          }
        >
          {modal === 'guide' && <Guide />}
          {modal === 'user' && study && (
            <>
              <p>
                {team
                  ? '已通过飞书登录 · ' + people[user] + '。工作台定期核对在群状态。'
                  : '当前使用' +
                    people[user] +
                    '的专属链接。请将链接仅保留给自己。关闭标签页后，使用原邀请链接重新进入。'}
              </p>
              <button
                className="outline"
                onClick={async () => {
                  if (!editor.current || (await editor.current.flush()))
                    await logout().catch(() => say('退出未完成，请重试'))
                }}
              >
                退出讨论区
              </button>
            </>
          )}
          {modal === 'user' && !study && (
            <>
              <p>四个模拟席位共用当前项目。可以换个身份试试交叉复核。</p>
              {people.map((p, i) => (
                <button
                  className="option"
                  key={i}
                  disabled={busy}
                  onClick={async () => {
                    if (i !== user) {
                      if (editor.current && !(await editor.current.flush())) return
                      choose(room, i)
                      rev.current = -1
                      set([])
                      setSession({ room, user: i })
                      navigate(page)
                    }
                    show('')
                  }}
                >
                  <Owner user={i} />
                  {user === i && <Check />}
                </button>
              ))}
              {!active && (
                <button className="link fresh" onClick={fresh}>
                  <Plus />
                  创建新的独立演示
                </button>
              )}
            </>
          )}
          {modal === 'share' && study && <Sources />}
          {modal === 'share' && !study && (
            <>
              <p>用另一个浏览器打开链接，再切换到另一位成员，就可以看到同一组任务的进度。</p>
              <div className="hint">
                仅供演示。持有链接的人都可以切换身份并编辑，请勿录入真实或敏感数据。连续 30
                天未修改的演示将被清理。
              </div>
              <input
                className="url"
                aria-label="当前演示链接"
                value={link}
                onFocus={(e) => e.target.select()}
                readOnly
              />
              <button
                className="primary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(link)
                    show('')
                    say('协作链接已复制')
                  } catch {
                    document.querySelector('.url').select()
                  }
                }}
              >
                <Link2 />
                复制链接
              </button>
            </>
          )}
          {modal === 'export' && (
            <>
              <p>
                {study
                  ? '仅导出通过复核的标注，不含题面和材料。请勿公开传播。'
                  : '仅导出复核通过的示例数据。'}
                每个标注对应一行 JSONL。
              </p>
              <button className="option" onClick={() => download('summaries')}>
                <span>
                  摘要列表
                  <br />
                  <small>只包含编号与摘要，不含分类及理由</small>
                </span>
                <Download />
              </button>
              <button className="option" onClick={() => download('full')}>
                <span>
                  完整标注
                  <br />
                  <small>含分类、依据、判据和历次复核</small>
                </span>
                <Download />
              </button>
            </>
          )}
        </Modal>
      )}
      {toast && (
        <div role="status" className="toast">
          {toast.txt}
          {toast.suggest && (
            <button onClick={() => open(toast.suggest)}>
              下一题 <ArrowRight />
            </button>
          )}
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')).render(
  study ? (
    <Gate>
      <App />
    </Gate>
  ) : (
    <App />
  ),
)
