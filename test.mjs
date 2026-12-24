import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { join } from 'node:path'
import { apply, visible, exportData, start } from './server.mjs'
import { levels } from './model.mjs'
import { seed } from './seed.mjs'
const change = (t, user, action, extra = {}) => apply(t, user, { action, version: t.version, ...extra })

test('reject stale claims, self review and draft edits by a different seat', () => {
  const t = seed()[1]
  change(t, 0, 'claim')
  assert.throws(() => apply(t, 1, { action: 'claim', version: 0 }), { status: 409 })
  assert.throws(() => change(t, 1, 'save', { items: t.items }), { status: 403 })
  assert.throws(() => change(t, 0, 'submit', { items: t.items }), { status: 400 })
  change(t, 0, 'submit', { items: seed()[0].items })
  assert.throws(() => change(t, 0, 'approve', { choices: [0] }), { status: 403 })
  assert.deepEqual(Object.keys(visible(t, 2).items[0]), ['summary', 'criterion', 'evidence'])
})
test('a disagreement survives revisions, never appears in blind review or summary-only export', () => {
  const t = seed()[0]
  const other = seed()[2].items[0]
  change(t, 0, 'submit', { items: [t.items[0], other] })
  assert.throws(() => change(t, 1, 'approve', { choices: [0] }), { status: 400 })
  change(t, 1, 'approve', { choices: [0, 1] })
  assert.equal(t.status, 'revise')
  assert.deepEqual(exportData([t], 'full'), [])
  change(t, 0, 'submit', { items: t.items })
  const blind = visible(t, 3)
  for (const key of ['rounds', 'note', 'choices']) assert.ok(!(key in blind))
  change(t, 3, 'approve', { choices: [0, 2] })
  assert.equal(t.status, 'approved')
  const rows = exportData([t], 'full')
  assert.equal(rows.length, 2)
  assert.deepEqual(
    rows[0].review_history.map((r) => r.verdict),
    ['revise', 'approved'],
  )
  assert.equal(rows[0].review_history[0].items[1].reviewer_label, '功能请求')
  assert.deepEqual(
    exportData([t], 'summaries'),
    rows.map(({ id, summary }) => ({ id, summary })),
  )
})
test('distinguish skip, send back, discard and approval', () => {
  const t = seed()[1]
  change(t, 0, 'claim')
  change(t, 0, 'release')
  assert.equal(t.status, 'open')
  change(t, 1, 'claim')
  change(t, 1, 'submit', { items: seed()[0].items })
  assert.throws(() => change(t, 2, 'return', { choices: [0] }))
  change(t, 2, 'return', { choices: [0], note: '判据不完整' })
  assert.equal(t.status, 'revise')
  assert.throws(() => change(t, 1, 'discard'))
  change(t, 1, 'discard', { note: '无法验证' })
  assert.deepEqual(exportData([t], 'summaries'), [])
})
test('parallel requests have one winner, rooms stay isolated across restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'annotation-test-'))
  let app = start(dir, 0, join(dir, 'no-invite.json'))
  const call = async (params) => {
    const res = await fetch('http://127.0.0.1:' + app.address().port + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ user: 0, ...params }),
    })
    return { status: res.status, ...(await res.json()) }
  }
  try {
    await once(app, 'listening')
    const { room } = await call({ action: 'new' })
    const room2 = (await call({ action: 'new' })).room
    const results = await Promise.all(
      [0, 1].map((user) => call({ room, user, action: 'claim', id: '002', version: 0 })),
    )
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
    await new Promise((done) => app.close(done))
    app = start(dir, 0, join(dir, 'no-invite.json'))
    await once(app, 'listening')
    assert.equal((await call({ room, action: 'read' })).tasks[1].status, 'draft')
    assert.equal((await call({ room: room2, action: 'read' })).tasks[1].status, 'open')
  } finally {
    await new Promise((done) => app.close(done))
    rmSync(dir, { recursive: true, force: true })
  }
})
test('study invites bind seats, anonymous calls cannot open a private room', async () => {
  const { writeFileSync } = await import('node:fs')
  const { createHash } = await import('node:crypto')
  const dir = mkdtempSync(join(tmpdir(), 'annotation-study-'))
  const path = join(dir, 'project.json')
  const room = 'a'.repeat(32)
  const hashes = ['seat-a', 'seat-b'].map((t) => createHash('sha256').update(t).digest('hex'))
  writeFileSync(path, JSON.stringify({ id: room, hashes, labels: levels, count: 1, payload: 'opaque' }))
  const app = start(dir, 0, path)
  try {
    await once(app, 'listening')
    const base = 'http://127.0.0.1:' + app.address().port
    const call = async (body, token = 'seat-a', url = '/study-api') =>
      fetch(base + url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ room, ...body }),
      })
    assert.equal((await call({ action: 'unlock' }, '')).status, 403)
    assert.equal((await call({ action: 'unlock' }, 'seat-b').then((r) => r.json())).user, 1)
    assert.equal((await call({ action: 'read', user: 1 })).status, 403)
    assert.equal(
      (await call({ action: 'read', room: 'study:' + room, user: 0 }, '', '/api')).status,
      404,
    )
    assert.equal((await fetch(base + '/private/project.json')).status, 404)
    assert.equal((await call({ action: 'comment', id: '001', note: 'unsealed' })).status, 400)
    assert.equal(
      (await call({ action: 'comment', id: '001', note: 'v1:' + 'x'.repeat(40) })).status,
      200,
    )
    const state = await call({ action: 'read' }, 'seat-b').then((r) => r.json())
    assert.equal(state.tasks[0].comments.length, 1)
    assert.equal(state.tasks[0].status, 'open')
    assert.equal(state.tasks[0].version, 0)
  } finally {
    await new Promise((done) => app.close(done))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Feishu callback is browser-bound, single-use and requires live membership', async () => {
  const { feishu } = await import('./feishu.mjs')
  const { createHash } = await import('node:crypto')
  let challenge
  let now = Date.now(),
    member = true,
    union = 'member',
    calls = 0
  const cfg = {
    region: 'feishu',
    appId: 'test',
    origin: 'https://example.org',
    chatId: 'test-chat',
    appSecret: 'test-only',
    roster: [{ name: 'owner', hash: createHash('sha256').update('org:member').digest('hex') }],
  }
  const auth = feishu(
    cfg,
    async (url, options) => {
      calls++
      if (url.endsWith('/token')) {
        assert.equal(url, 'https://open.feishu.cn/open-apis/authen/v2/oauth/token')
        const form = JSON.parse(options.body)
        assert.equal(form.redirect_uri, cfg.origin + '/auth/feishu/callback')
        assert.equal(form.client_secret, cfg.appSecret)
        assert.equal(createHash('sha256').update(form.code_verifier).digest('base64url'), challenge)
        return Response.json({ access_token: 'test-token', expires_in: 7200 })
      }
      assert.equal(options.headers.Authorization, 'Bearer test-token')
      if (url.endsWith('/user_info'))
        return Response.json({ data: { tenant_key: 'org', union_id: union } })
      assert.ok(url.endsWith('/chats/test-chat/members/is_in_chat'))
      return Response.json({ data: { is_in_chat: member } })
    },
    () => now,
  )
  async function route(url, cookie = '', method = 'GET') {
    let headers
    await auth.route(
      { url, method, headers: { cookie, origin: cfg.origin } },
      {
        writeHead: (_, h) => {
          headers = h
        },
        end() {},
      },
    )
    return headers
  }
  async function begin() {
    const h = await route('/auth/feishu/start')
    const a = new URL(h.Location).searchParams
    challenge = a.get('code_challenge')
    assert.equal(a.get('scope'), 'im:chat.members:read')
    assert.equal(a.get('code_challenge_method'), 'S256')
    return ['/auth/feishu/callback?code=one&state=' + a.get('state'), h['Set-Cookie'][0].split(';')[0]]
  }
  const args = await begin()
  assert.equal((await route(args[0])).Location, '/team?error=state')
  assert.equal(calls, 0)
  const logged = await route(...args)
  assert.equal(logged.Location, '/team')
  const cookie = logged['Set-Cookie'][1].split(';')[0]
  const req = { headers: { origin: cfg.origin, cookie } }
  assert.equal(await auth.access(req), 0)
  await assert.rejects(auth.access({ headers: { cookie } }), { status: 403 })
  assert.equal((await route(...args)).Location, '/team?error=state')
  member = false
  now += 61000
  await assert.rejects(auth.access(req), { status: 403 })
  assert.equal((await route(...(await begin()))).Location, '/team?error=not-member')
  member = true
  union = 'other'
  assert.equal((await route(...(await begin()))).Location, '/team?error=not-listed')
  await assert.rejects(auth.access(req), { status: 401 })
})

test('data preparation keeps input IDs, separates keys, validates custom labels and does not overwrite', async () => {
  const { readFileSync, writeFileSync, existsSync } = await import('node:fs')
  const { parseTasks, prepare } = await import('./prepare.mjs')
  const { createDecipheriv } = await import('node:crypto')
  const temp = mkdtempSync(join(tmpdir(), 'studio-pack-'))
  try {
    const row = {
      id: 'external-id',
      dataset: 'Sample',
      title: 'sample',
      query: 'unique input from private corpus',
      extra: 'drop me',
    }
    const path = join(temp, 'sample.jsonl'),
      folder = join(temp, 'participants')
    const line = JSON.stringify(row)
    writeFileSync(path, line)
    assert.throws(() => parseTasks(line + '\n' + line), /line 2/)
    assert.throws(() => parseTasks('{"id":"missing"}'), /line 1/)
    const invalid = join(temp, 'bad')
    assert.throws(() => prepare('pair', path, invalid, 'http://example.org'))
    assert.equal(existsSync(invalid), false)
    const labels = [
      ['Positive', 'Helpful'],
      ['Negative', 'Not helpful'],
    ]
    const args = ['pair', path, folder, 'http://127.0.0.1:8080', labels]
    assert.equal(prepare(...args), 1)
    assert.throws(() => prepare(...args), /overwrite/)
    const load = (file) => JSON.parse(readFileSync(join(folder, file), 'utf8'))
    const data = load('project.json'),
      links = load('invitations.json')
    assert.notEqual(links[0], links[1])
    const key = links[0].split('#')[1].split('.')[1]
    assert.ok(!JSON.stringify(data).includes(key))
    assert.ok(!JSON.stringify(data).includes(row.query))
    assert.deepEqual(data.labels, labels)
    const bytes = Buffer.from(data.payload, 'base64')
    const dec = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), bytes.subarray(0, 12))
    dec.setAAD(Buffer.from(data.id))
    dec.setAuthTag(bytes.subarray(-16))
    const [task] = JSON.parse(Buffer.concat([dec.update(bytes.subarray(12, -16)), dec.final()]))
    assert.equal(task.source, row.id)
    assert.equal(task.query, row.query)
    assert.ok(!('extra' in task))
    const t = seed()[0]
    assert.throws(
      () =>
        apply(
          t,
          0,
          { action: 'save', items: [{ ...t.items[0], level: 2 }], version: 0 },
          false,
          [],
          labels,
        ),
      { status: 400 },
    )
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

test('Lark group login to the team API, revocation and seat stability (mock upstream)', async () => {
  const { pack, makeTeam } = await import('./prepare.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'studio-team-'))
  const sealed = pack([
    { id: '001', source: 'sample-1', dataset: 'Inbox', title: 'Sample', query: 'Example item' },
  ])
  const cfg = makeTeam(
    {
      origin: 'https://test.example.org',
      appId: 'example',
      chatId: 'chat',
      region: 'lark',
      members: ['owner', 'reviewer'].map((name) => ({ name, tenant_key: 'org', union_id: name })),
    },
    sealed,
  )
  const config = { ...cfg, appSecret: 'test-only' }
  const request = async (url, options) => {
    const { hostname, pathname } = new URL(url)
    assert.equal(hostname, 'open.larksuite.com')
    if (pathname.endsWith('/token'))
      return Response.json({ access_token: 'mock-only', expires_in: 5000 })
    assert.equal(options.headers.Authorization, 'Bearer mock-only')
    if (pathname.endsWith('/user_info'))
      return Response.json({ data: { tenant_key: 'org', union_id: 'reviewer' } })
    assert.equal(pathname, '/open-apis/im/v1/chats/chat/members/is_in_chat')
    return Response.json({ data: { is_in_chat: true } })
  }
  const launch = (c) => start(dir, 0, join(dir, 'no-invites'), { config: c, pack: sealed.data, request })
  const app = launch(config)
  try {
    await once(app, 'listening')
    const base = 'http://127.0.0.1:' + app.address().port
    const get = (path, cookie = '') => fetch(base + path, { redirect: 'manual', headers: { cookie } })
    const post = (path, body, cookie = '') =>
      fetch(base + path, {
        method: 'POST',
        headers: { cookie, origin: config.origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const unlock = { action: 'unlock' }
    assert.equal((await get('/')).headers.get('location'), '/team')
    assert.equal((await post('/team-api', unlock)).status, 401)
    assert.equal((await post('/api', { user: 0, action: 'new' })).status, 404)
    const begin = await get('/auth/feishu/start')
    const login = new URL(begin.headers.get('location'))
    assert.equal(login.hostname, 'accounts.larksuite.com')
    assert.equal(login.searchParams.get('scope'), 'im:chat.members:read')
    const flow = begin.headers.get('set-cookie').split(';')[0]
    const res = await get(
      '/auth/feishu/callback?code=example&state=' + login.searchParams.get('state'),
      flow,
    )
    assert.equal(res.headers.get('location'), '/team')
    const header = res.headers.getSetCookie()[1]
    assert.match(header, /Secure; HttpOnly; SameSite=Lax/)
    const cookie = header.split(';')[0]
    const response = await post('/team-api', unlock, cookie)
    const dto = await response.json()
    assert.equal(dto.user, 1)
    assert.deepEqual(dto.names, ['owner', 'reviewer'])
    assert.equal(dto.key, sealed.key)
    assert.equal((await post('/team-api', { ...unlock, user: 0 }, cookie)).status, 403)
    assert.equal((await post('/auth/feishu/logout', {}, cookie)).status, 204)
    assert.equal((await post('/team-api', unlock, cookie)).status, 401)
  } finally {
    await new Promise((done) => app.close(done))
    try {
      assert.throws(() => launch({ ...config, roster: [...config.roster].reverse() }), /seats/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})
