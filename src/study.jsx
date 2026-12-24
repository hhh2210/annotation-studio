import React, { useState, useEffect } from 'react'
import { LockKeyhole, BookOpen, MessageSquare, ArrowRight } from 'lucide-react'
import { people, fields, levels } from '../model.mjs'
import { Bench, State } from './ui.jsx'
export const team = location.pathname === '/team'
export const study = team || location.pathname === '/study'
let active
const str = new TextEncoder()
const bytes = (s) =>
  Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
const encode = (arr) => btoa(String.fromCharCode(...arr))
const inviteKey = 'studio.study.seat'
const invite = !team && study ? location.hash.slice(1) || sessionStorage.getItem(inviteKey) : ''
if (study) history.replaceState({}, '', location.pathname + location.search)

async function request(token, body) {
  const res = await fetch(team ? '/team-api' : '/study-api', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(team ? {} : { Authorization: 'Bearer ' + token }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  })
  if (team && active && [401, 403].includes(res.status)) location.replace('/team?error=expired')
  if (!res.ok) throw Error((await res.json().catch(() => null))?.error || '无法连接讨论区')
  return res.json()
}
async function decrypt(key, data, aad) {
  const b = bytes(data)
  const text = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b.slice(0, 12), additionalData: str.encode(aad) },
    key,
    b.slice(12),
  )
  return new TextDecoder().decode(text)
}
async function unlock(value) {
  const code = value.trim().split('#').pop()
  if (!/^[\w-]{43}\.[\w-]{43}$/.test(code)) throw Error('请使用完整的专属邀请链接')
  const [token, k] = code.split('.')
  const { user, id, payload, labels } = await request(token, { action: 'unlock' })
  const key = await crypto.subtle.importKey('raw', bytes(k), 'AES-GCM', false, ['encrypt', 'decrypt'])
  const sources = JSON.parse(await decrypt(key, payload, id))
  levels.splice(0, levels.length, ...labels)
  active = { token, key, room: id, user, sources: new Map(sources.map((r) => [r.id, r])) }
  sessionStorage.setItem(inviteKey, code)
  people.splice(0, people.length, '成员 A', '成员 B')
}
export function datasetInfo() {
  return team && active ? { version: active.version, usage: active.usage } : null
}
export function identity() {
  return { room: active.room, user: active.user }
}
export async function logout() {
  if (team) {
    const r = await fetch('/auth/feishu/logout', { method: 'POST' })
    if (r.ok) location.replace('/team')
    else throw Error('退出失败')
    return
  }
  sessionStorage.removeItem(inviteKey)
  location.replace('/study')
}
async function field(text, id, seal) {
  if (!text) return text
  const aad = active.room + ':' + id
  if (!seal) return text.startsWith('v1:') ? decrypt(active.key, text.slice(3), aad) : text
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: str.encode(aad) },
    active.key,
    str.encode(text),
  )
  return 'v1:' + encode([...iv, ...new Uint8Array(data)])
}
async function convert(row, id, seal) {
  if (row.note) row.note = await field(row.note, id, seal)
  for (const item of row.items || [])
    for (const k of fields) if (item[k]) item[k] = await field(item[k], id, seal)
  for (const sub of [...(row.comments || []), ...(row.rounds || [])]) await convert(sub, id, seal)
  return row
}
export async function studyApi(data) {
  const body = structuredClone(data)
  if (team) body.datasetVersion = active.version
  if (body.action === 'export') body.action = 'read'
  const result = await request(active.token, await convert(body, body.id, true))
  if (result.tasks)
    result.tasks = await Promise.all(
      result.tasks.map(async (t) => {
        const source = active.sources.get(t.id)
        try {
          return { ...source, ...(await convert(t, t.id, false)) }
        } catch {
          return {
            ...source,
            id: t.id,
            status: 'unreadable',
            owner: t.owner,
            comments: [],
            items: [],
            version: t.version,
          }
        }
      }),
    )
  if (data.action !== 'export') return result
  if (active.user !== 0) throw Error('仅负责人可以导出')
  if (result.tasks.some((t) => t.status === 'unreadable'))
    throw Error('有记录无法解密，请联系管理员后再导出')
  return result.tasks
    .filter((t) => t.status === 'approved')
    .flatMap((t) =>
      t.items.map((o, i) => {
        const base = { id: (t.stable_id || t.id) + '-' + (i + 1), summary: o.summary }
        return data.type === 'summaries'
          ? base
          : {
              ...base,
              source_id: t.source,
              ...(team
                ? {
                    stable_id: t.stable_id,
                    variant: t.variant,
                    task_version: t.task_version,
                    dataset_version: active.version,
                    usage: active.usage,
                  }
                : {}),
              dataset: t.dataset,
              project: active.room,
              label: levels[o.level][0],
              reason: o.reason,
              criterion: o.criterion,
              evidence: o.evidence,
              author: people[t.owner],
              reviewer: people[t.reviewer],
              review_history: t.rounds,
              version: t.version,
            }
      }),
    )
}
function FeishuGate({ children }) {
  const [ok, ready] = useState(false),
    [busy, working] = useState(true),
    [err, fail] = useState('')
  useEffect(() => {
    const error = new URLSearchParams(location.search).get('error')
    history.replaceState({}, '', location.pathname)
    if (error) {
      const messages = {
        state: '登录请求已过期，请重新登录。',
        expired: '会话已结束，请重新登录。',
        denied: '飞书授权未完成。',
        'not-member': '当前账号不在指定群组中。',
        'not-listed': '当前账号不在项目名单内。',
      }
      const reason = /^(token|identity|membership)(?:-(\d+))?$/.exec(error)
      const stage = { token: '应用换取凭证', identity: '获取账号身份', membership: '核验群成员' }
      fail(
        messages[error] ||
          (reason
            ? stage[reason[1]] +
              '失败' +
              (reason[2] ? '（飞书 ' + reason[2] + '）' : '') +
              '，请联系工作台管理员。'
            : '账号验证未完成，请稍后重试。'),
      )
      working(false)
      return
    }
    async function load() {
      const {
        user,
        id,
        payload,
        labels,
        names,
        datasetVersion,
        usage,
        key: secret,
      } = await request(null, { action: 'unlock' })
      const key = await crypto.subtle.importKey('raw', bytes(secret), 'AES-GCM', false, [
        'encrypt',
        'decrypt',
      ])
      const sources = JSON.parse(await decrypt(key, payload, id))
      levels.splice(0, levels.length, ...labels)
      active = {
        key,
        version: datasetVersion,
        usage,
        room: id,
        user,
        sources: new Map(sources.map((r) => [r.id, r])),
      }
      people.splice(0, people.length, ...names)
      ready(true)
    }
    load()
      .catch((e) => {
        if (e.message !== '请使用飞书登录') fail('暂时无法打开讨论区，请重新登录。')
      })
      .finally(() => working(false))
  }, [])
  if (ok) return children
  return (
    <main className="gate panel">
      <div className="brand">
        <img src="/mark.svg" alt="" />
        Annotation Studio
      </div>
      <h1>团队标注工作台</h1>
      <p>使用项目所在群组的飞书或 Lark 账号登录，即可浏览原文、留言和交叉复核。</p>
      <div className="hint">仅核对账号身份与在群状态，不读取聊天内容。</div>
      {err && (
        <p className="warn" role="alert">
          {err}
        </p>
      )}
      <button
        className="primary"
        style={{ width: '100%' }}
        disabled={busy}
        onClick={() => location.assign('/auth/feishu/start')}
      >
        <LockKeyhole />
        {busy ? '正在验证…' : '飞书 / Lark 登录'}
      </button>
    </main>
  )
}
export function Gate({ children }) {
  return team ? <FeishuGate>{children}</FeishuGate> : <InvitationGate>{children}</InvitationGate>
}
function InvitationGate({ children }) {
  const [ok, ready] = useState(false),
    [busy, working] = useState(!!invite),
    [error, fail] = useState('')
  async function enter(code) {
    working(true)
    try {
      await unlock(code)
      ready(true)
    } catch (e) {
      fail(e.name === 'Error' ? e.message : '链接不完整或无法连接，请重试')
      sessionStorage.removeItem(inviteKey)
    } finally {
      working(false)
    }
  }
  useEffect(() => {
    if (invite) enter(invite)
  }, [])
  if (ok) return children
  return (
    <main className="gate panel">
      <button className="brand">
        <img alt="" src="/mark.svg" />
        Annotation Studio
      </button>
      <h1>双人讨论区</h1>
      <p>请使用自己的邀请链接进入。任务材料仅供两位成员内部讨论。</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          enter(e.currentTarget.elements.invite.value)
        }}
      >
        <input
          name="invite"
          className="url"
          type="password"
          autoComplete="off"
          aria-label="邀请链接"
          placeholder="粘贴专属邀请链接"
          required
        />
        {error && (
          <p role="alert" className="warn">
            {error}
          </p>
        )}
        <button disabled={busy} className="primary">
          <LockKeyhole />
          {busy ? '正在打开…' : '进入工作台'}
        </button>
      </form>
    </main>
  )
}
export function Source({ task: t }) {
  return (
    <>
      <h3>待标注原文</h3>
      <blockquote>{t.query}</blockquote>
      {t.context && (
        <>
          <div className="party">
            <BookOpen size={16} />
            背景信息
          </div>
          <p>{t.context}</p>
        </>
      )}
      <div className="provenance">
        {t.dataset} · {t.source}
      </div>
    </>
  )
}
export function Preview({ t, mutate, user, start, close }) {
  const [draft, write] = useState(''),
    [saving, lock] = useState(false),
    [error, fail] = useState('')
  async function post() {
    lock(true)
    try {
      await mutate(t, 'comment', { note: draft.trim() })
      write('')
      fail('')
    } catch (e) {
      fail(e.message)
    } finally {
      lock(false)
    }
  }
  const reviewing = t.status === 'review' && t.owner !== user
  return (
    <div className="preview">
      <div className="detail">
        <div className="meta">
          <Bench name={t.dataset} />
          <span>#{t.id}</span>
          <State name={t.status} />
        </div>
        <h2>{t.title}</h2>
        <Source task={t} />
      </div>
      <div className="discussion">
        <h2>
          <MessageSquare />
          讨论 {t.comments.length || ''}
        </h2>
        {t.status === 'unreadable' ? (
          <p>这条记录无法解密，请联系管理员。</p>
        ) : reviewing ? (
          <p>请先完成独立复核，再查看讨论。</p>
        ) : (
          <>
            <div className="thread">
              {t.comments.length ? (
                t.comments.map((m, i) => (
                  <div key={i}>
                    <b>{people[m.user]}</b>
                    <small>
                      {new Date(m.time).toLocaleString('zh-CN', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </small>
                    <p>{m.note}</p>
                  </div>
                ))
              ) : (
                <p>可在领题前讨论材料。为方便独立判断，请避免透露自己的标签。</p>
              )}
            </div>
            <textarea
              rows={3}
              aria-label="讨论留言"
              value={draft}
              maxLength={1000}
              placeholder="写下你对这道题的想法…"
              onChange={(e) => write(e.target.value)}
            />
            <button className="outline" onClick={post} disabled={!draft.trim() || saving}>
              {saving ? '发送中…' : '发送留言'}
            </button>
          </>
        )}
        {error && <p className="warn">{error}</p>}
        {t.status !== 'unreadable' && (t.status === 'open' || reviewing || t.owner === user) && (
          <button
            className="primary"
            disabled={saving || !!draft.trim()}
            onClick={() => {
              close()
              start(t)
            }}
          >
            {t.status === 'open'
              ? '领取标注'
              : reviewing
                ? '开始复核'
                : t.status === 'draft' || t.status === 'revise'
                  ? '继续标注'
                  : '查看标注'}
            <ArrowRight />
          </button>
        )}
      </div>
    </div>
  )
}
export function Sources() {
  const sources = Array.from(active.sources.values())
  const groups = [...new Set(sources.map((t) => t.dataset))]
  return (
    <div className="guide">
      <p>本项目包含 {sources.length} 条原文。任务编号用于当前项目，导出时可用原始 ID 关联输入文件。</p>
      {groups.map((g) => (
        <p key={g}>
          <strong>{g}</strong> · {sources.filter((t) => t.dataset === g).length} 条
        </p>
      ))}
    </div>
  )
}
