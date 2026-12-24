import { createCatalog, adminRequest } from './catalog.mjs'
import { createServer } from 'node:http'
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { feishu } from './feishu.mjs'
import { seed } from './seed.mjs'
import { blank, complete, fields, people, levels, validLevel, checkLabels } from './model.mjs'

const members = ['成员 A', '成员 B']
const sealed = (v) => typeof v === 'string' && /^v1:[A-Za-z0-9+/]{38,5400}={0,2}$/.test(v)
function authorize(req, project) {
  const digest = createHash('sha256')
    .update(req.headers.authorization?.replace(/^Bearer /, '') || '')
    .digest()
  const seat = project?.hashes.findIndex((h) => timingSafeEqual(digest, Buffer.from(h, 'hex'))) ?? -1
  check(seat >= 0, '邀请无效，请重新打开专属链接', 403)
  return seat
}
function initial(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: String(i + 1).padStart(3, '0'),
    status: 'open',
    owner: null,
    reviewer: null,
    note: '',
    version: 0,
    items: [],
    comments: [],
  }))
}
// Preview identities simulate roles only. A demo link opens its own isolated dataset.
function check(ok, message = '请求无效', status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status })
}

function sanitize(items, submit, study, labels) {
  check(Array.isArray(items) && items.length > 0 && items.length <= 5)
  return items.map((row) => {
    check(row && (row.level === null || validLevel(row.level, labels)))
    const item = { level: row.level }
    for (const k of fields) {
      check(
        study ? row[k] === '' || sealed(row[k]) : typeof row[k] === 'string' && row[k].length <= 1000,
        '每项最多 1000 字',
      )
      item[k] = submit ? row[k].trim() : row[k]
    }
    if (submit) check(complete(item, labels), '请填写所有标注的必填项')
    return item
  })
}

export function apply(t, user, req, study = false, names = study ? members : people, labels = levels) {
  const { action, version, items, choices } = req
  check(t && (version === t.version || action === 'comment'), '这道题已被更新，请刷新后重试', 409)
  const note = typeof req.note === 'string' ? req.note.trim() : ''
  check(study ? !note || sealed(note) : note.length <= 1000)
  if (action === 'comment') {
    check(note && t.comments.length < 100, '请填写留言，每题最多 100 条')
    t.comments.push({ user, note, time: Date.now() })
    return t
  }
  if (action === 'claim') {
    check(t.status === 'open', '这道题已被领取', 409)
    Object.assign(t, { owner: user, status: 'draft', items: [blank()] })
  } else if (['approve', 'return'].includes(action)) {
    check(t.status === 'review' && t.owner !== user, '需要由其他成员复核', 403)
    check(
      Array.isArray(choices) &&
        choices.length === t.items.length &&
        choices.every((n) => validLevel(n, labels)),
      '请独立选择每个标注的标签',
    )
    const match = choices.every((v, i) => v === t.items[i].level)
    check(action !== 'return' || note, '请说明需要修改的地方')
    t.status = action === 'approve' && match ? 'approved' : 'revise'
    t.note = note || (match ? '' : '复核标签与原标注不一致，请重新检查标注和依据。')
    t.choices = choices
    t.reviewer = user
  } else {
    check(['draft', 'revise'].includes(t.status) && t.owner === user, '当前身份无法修改这道题', 403)
    if (action === 'release') {
      check(
        t.status === 'draft' &&
          t.items.every((o) => o.level === null && fields.every((k) => !o[k].trim())),
        '仅空白任务可放回',
      )
      Object.assign(t, { owner: null, status: 'open', items: [] })
    } else if (action === 'discard') {
      check(note, '请填写弃题原因')
      Object.assign(t, { status: 'discarded', note })
    } else {
      check(['save', 'submit'].includes(action))
      t.items = sanitize(items, action === 'submit', study, labels)
      if (action === 'submit') {
        Object.assign(t, { status: 'review', note: '', reviewer: null })
        delete t.choices
      }
    }
  }
  t.touched = Date.now()
  if (action === 'approve' || action === 'return') {
    t.rounds ??= []
    check(t.rounds.length < 30, '演示任务已达复核次数上限')
    t.rounds.push({
      version: t.version,
      reviewed_at: new Date(t.touched).toISOString(),
      reviewer: names[user],
      verdict: t.status,
      note: t.note,
      items: t.items.map((o, i) => ({
        summary: o.summary,
        reason: o.reason,
        criterion: o.criterion,
        evidence: o.evidence,
        author_label: labels[o.level][0],
        reviewer_label: labels[choices[i]][0],
      })),
    })
  }
  t.version++
  return t
}

export function visible({ rounds, ...t }, user) {
  if (['approved', 'open'].includes(t.status) || t.owner === user) return t
  const { choices, note, items, ...rest } = t
  if (t.status === 'review' && rest.comments) rest.comments = []
  return {
    ...rest,
    items:
      t.status === 'review'
        ? items.map(({ summary, criterion, evidence }) => ({ summary, criterion, evidence }))
        : [],
  }
}
export function exportData(tasks, type) {
  return tasks
    .filter((t) => t.status === 'approved')
    .flatMap((t) =>
      t.items.map((o, i) => {
        const base = { id: t.id + '-' + (i + 1), summary: o.summary }
        return type === 'summaries'
          ? base
          : {
              ...base,
              source_id: t.source,
              dataset: t.dataset,
              query: t.query,
              context: t.context,
              label: levels[o.level][0],
              reason: o.reason,
              criterion: o.criterion,
              evidence: o.evidence,
              author: people[t.owner],
              reviewer: people[t.reviewer],
              version: t.version,
              synthetic: true,
              review_history: t.rounds ?? [],
            }
      }),
    )
}

export function start(dir, port = 0, studyFile = 'private/project.json', options = {}) {
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'preview.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, updated INTEGER, data TEXT NOT NULL);`)
  const get = db.prepare('SELECT data FROM rooms WHERE id=?')
  const put = db.prepare('UPDATE rooms SET data=?, updated=unixepoch() WHERE id=?')
  const insert = db.prepare('INSERT INTO rooms VALUES (?,unixepoch(),?)')
  db.exec('PRAGMA max_page_count=81920;')
  const expire = db.prepare(
    "DELETE FROM rooms WHERE id NOT LIKE '%:%' AND updated < unixepoch('now','-30 days')",
  )

  const project = existsSync(studyFile) ? JSON.parse(readFileSync(studyFile, 'utf8')) : null
  if (project && !get.get('study:' + project.id))
    insert.run('study:' + project.id, JSON.stringify(initial(project.count)))

  const config = options.config
  const pack = options.pack
  const auth = config ? feishu(config, options.request) : null
  if (auth) {
    if (!pack || !/^[A-Za-z0-9_-]{43}$/.test(config.key) || pack.id !== config.id)
      throw Error('Wrong team pack')
    const index = 'team:' + pack.id
    if (!get.get(index)) insert.run(index, JSON.stringify(initial(pack.count)))
    db.exec('CREATE TABLE IF NOT EXISTS seats (room TEXT PRIMARY KEY, roster TEXT NOT NULL)')
    const snapshot = db.prepare('SELECT roster FROM seats WHERE room=?').get(index)
    const hashes = config.roster.map((member) => member.hash)
    if (snapshot && JSON.parse(snapshot.roster).some((hash, i) => hash !== hashes[i]))
      throw Error('Do not reorder or reuse seats')
    db.prepare('INSERT OR REPLACE INTO seats VALUES (?, ?)').run(index, JSON.stringify(hashes))
  }
  for (const source of [project, pack])
    if (source) {
      checkLabels(source.labels)
      if (!Number.isInteger(source.count) || source.count < 1 || source.count > 500)
        throw Error('Invalid dataset size')
    }
  const privateMode = auth || project
  const catalog = auth
    ? createCatalog({ db, room: 'team:' + pack.id, pack, config, labels: pack.labels })
    : null
  const assets = new Map()
  for (const f of readdirSync('dist', { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue
    const path = join(f.parentPath, f.name).replaceAll('\\', '/')
    assets.set(path.slice(4), readFileSync(path))
  }
  const types = {
    txt: 'text/plain; charset=utf-8',
    html: 'text/html; charset=utf-8',
    js: 'text/javascript',
    css: 'text/css',
    svg: 'image/svg+xml',
    woff2: 'font/woff2',
  }
  const app = createServer(async (req, res) => {
    const send = (data, status = 200, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
        'Content-Security-Policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      })
      res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data))
    }
    try {
      if (req.url === '/admin/catalog')
        return send(await adminRequest(req, catalog, process.env.STUDIO_ADMIN_SHA256))
      if (req.url.startsWith('/auth/feishu/')) {
        check(auth, '未设置飞书登录', 503)
        return await auth.route(req, res)
      }
      if (req.url === '/health')
        return send({ ok: db.prepare('SELECT 1 AS healthy').get().healthy === 1 })
      if (req.method === 'GET' || req.method === 'HEAD') {
        const p = req.url.split('?')[0] || '/'
        if (privateMode && p === '/') {
          res.writeHead(302, { Location: auth ? '/team' : '/study' })
          return res.end()
        }
        const key = p === '/' || p === '/study' || p === '/team' ? '/index.html' : p
        check(assets.has(key), '无此页面', 404)
        return send(assets.get(key), 200, types[key.split('.').at(-1)])
      }
      check(
        req.method === 'POST' &&
          ['/api', '/study-api', '/team-api'].includes(req.url) &&
          req.headers['content-type'] === 'application/json',
      )
      if (privateMode && req.url === '/api') check(false, '演示已停用', 404)
      const parts = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        check(size < 150000, '内容太长', 413)
        parts.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(parts).toString())
      const team = req.url === '/team-api'
      const study = team || req.url === '/study-api'
      if (team) check(auth, '飞书登录尚未配置', 503)
      const user = team ? await auth.access(req) : study ? authorize(req, project) : body?.user
      const names = team ? auth.names : study ? members : people
      const source = team ? pack : project
      check(
        body &&
          !Array.isArray(body) &&
          typeof body.action === 'string' &&
          Number.isInteger(user) &&
          user >= 0 &&
          user < names.length,
      )
      const action = body.action
      const room = study ? (team ? 'team:' : 'study:') + source.id : body.room
      if (study) {
        check(body.user === undefined || user === body.user, '身份不匹配', 403)
        if (team && action !== 'unlock') catalog.checkClient(body.datasetVersion)
        if (action === 'unlock')
          return send({
            user,
            id: source.id,
            payload: team ? catalog.current.payload : source.payload,
            ...(team ? { datasetVersion: catalog.current.version, usage: catalog.current.usage } : {}),
            labels: source.labels,
            ...(team ? { names, key: config.key } : {}),
          })
        check(body.room === source.id && !['new', 'export'].includes(action), '讨论空间不匹配', 403)
      }
      if (action === 'new') {
        expire.run()
        check(db.prepare('SELECT COUNT(*) n FROM rooms').get().n < 1000, '演示空间暂时已满', 429)
        const id = randomBytes(18).toString('hex')
        insert.run(id, JSON.stringify(seed()))
        return send({ room: id })
      }
      if (!study) check(typeof room === 'string' && /^[0-9a-f]{36}$/.test(room))
      // Single process. No awaits between read, version check and write.
      const record = get.get(room)
      check(record, '此演示已过期，请新建演示', 404)
      const allTasks = JSON.parse(record.data)
      const tasks = team ? allTasks.filter((t) => catalog.current.ids.has(t.id)) : allTasks
      if (action === 'export') {
        check(['summaries', 'full'].includes(body.type))
        return send(exportData(tasks, body.type))
      }
      if (action !== 'read') {
        apply(
          tasks.find((t) => t.id === body.id),
          user,
          body,
          study,
          names,
          source?.labels,
        )
        put.run(JSON.stringify(allTasks), room)
      }
      const rev = tasks.reduce((n, t) => n + t.version + (t.comments?.length || 0), 0)
      return send({
        rev,
        tasks:
          rev === body.since && action === 'read'
            ? null
            : tasks.map((t) => {
                const row = visible(t, user)
                if (study && user === 0 && t.status === 'approved') row.rounds = t.rounds
                return row
              }),
      })
    } catch (e) {
      const code = e.status || (e instanceof SyntaxError ? 400 : 500)
      if (code === 500) console.error(e.message)
      send({ error: e.status ? e.message : '请求处理失败，请重试' }, code)
    }
  })
  app.on('close', () => db.close())
  return app.listen(
    port,
    process.env.RAILWAY_SERVICE_ID || process.env.PUBLIC_BIND === '1' ? '0.0.0.0' : '127.0.0.1',
  )
}
if (import.meta.main) {
  const path = process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.DATA_DIR
  if (process.env.RAILWAY_SERVICE_ID && !path) throw Error('Mount a persistent volume before starting.')
  const root = process.env.PRIVATE_DIR || 'private'
  const file = join(root, 'group.json')
  const secret = process.env.LARK_APP_SECRET
  const credentials =
    process.env.TEAM_CONFIG ||
    (existsSync(join(root, 'team.json')) && readFileSync(join(root, 'team.json'), 'utf8'))
  const options = {}
  if (secret || credentials || existsSync(file)) {
    if (!secret || !credentials || !existsSync(file))
      throw Error('Team mode requires LARK_APP_SECRET, team.json or TEAM_CONFIG, and group.json')
    try {
      options.config = { ...JSON.parse(credentials), appSecret: secret }
      options.pack = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      throw Error('Invalid team configuration')
    }
  }
  if (!options.config && !existsSync(join(root, 'project.json')) && process.env.REQUIRE_AUTH === '1')
    throw Error('Private workspace required')
  start(path || 'data', Number(process.env.PORT || 8080), join(root, 'project.json'), options)
}
