import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, createCipheriv, createHash } from 'node:crypto'
import { createCatalog, stableId, adminRequest } from './catalog.mjs'
import { fields, levels } from './model.mjs'
import { Readable } from 'node:stream'

function fixture() {
  const db = new DatabaseSync(':memory:')
  const project = 'a'.repeat(32),
    room = 'room',
    key = randomBytes(32)
  const config = {
    key: key.toString('base64url'),
    roster: [
      { hash: 'one', name: 'Owner' },
      { hash: 'two', name: 'Reviewer' },
    ],
  }
  const rows = ['first', 'second'].map((source, i) => ({
    id: '00' + (i + 1),
    source,
    dataset: 'Inbox',
    query: 'private question ' + i,
    title: source,
    context: 'initial',
  }))
  function seal(value, id) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(id ? project + ':' + id : project))
    const bytes = Buffer.concat([
      iv,
      cipher.update(id ? value : JSON.stringify(value)),
      cipher.final(),
      cipher.getAuthTag(),
    ])
    return (id ? 'v1:' : '') + bytes.toString('base64')
  }
  const item = Object.fromEntries(fields.map((f) => [f, seal('original ' + f, '001')]))
  const states = rows.map(({ id }, i) => ({
    id,
    status: i ? 'open' : 'approved',
    owner: i ? null : 0,
    reviewer: i ? null : 1,
    note: '',
    version: i ? 0 : 7,
    comments: i ? [] : [{ note: seal('comment', id) }],
    items: i ? [] : [{ ...item, level: 0 }],
    rounds: i ? [] : [{ note: seal('review', id), items: [item] }],
  }))
  const pack = { id: project, payload: seal(rows) }
  db.exec('CREATE TABLE rooms(id TEXT PRIMARY KEY,data TEXT,updated INTEGER)')
  db.prepare('INSERT INTO rooms VALUES(?,?,0)').run(room, JSON.stringify(states))
  const boot = () => createCatalog({ db, config, room, pack, labels: levels, baseline: 'initial' })
  const catalog = boot()
  const run = (action, options = {}) => catalog.execute({ action, project, ...options })
  const apply = (action, params) => run(action, { ...params, apply: run(action, params).plan })
  const dump = (options = {}) => run('export', { mode: 'full', ...options }).rows
  return { catalog, run, apply, rows, states, pack, dump, boot, db }
}

test('bootstrap preserves raw annotations and original IDs across restarts', () => {
  const { db, boot, run, states, rows, dump } = fixture()
  const before = db.prepare('SELECT data FROM rooms').get().data
  assert.equal(before, JSON.stringify(states))
  assert.equal(boot().current.version, 1)
  assert.equal(run('history').freezes.length, 1)
  const snapshot = dump({ name: 'initial' })
  assert.equal(snapshot[0].state.comments[0].note, 'comment')
  assert.equal(snapshot[0].state.rounds[0].note, 'review')
  assert.equal(snapshot[0].source.stable_id, stableId('Inbox', 'first'))
  assert.notEqual(stableId('Inbox', 'first'), stableId('Inbox', 'first', 'b'))
  assert.notEqual(stableId('Inbox', 'first'), stableId('Archive', 'first'))
  assert.equal(run('sync', { rows: [...rows].reverse() }).counts.unchanged, 2)
  assert.equal(run('status').version, 1)
  assert.equal(db.prepare('SELECT data FROM rooms').get().data, before)
  assert.ok(
    !db.prepare('SELECT payload FROM dataset_versions').get().payload.includes('private question'),
  )
  assert.throws(() => run('freeze', { name: 'initial' }), { status: 409 })
  assert.throws(() => run('sync', { rows: [rows[0], rows[0]] }), { status: 400 })
  assert.throws(() => run('sync', { rows: [{ ...rows[0], stable_id: 'different' }] }), { status: 400 })
  assert.throws(() => run('sync', { rows: [] }), { status: 400 })
  db.close()
})

test('append, revise, archive and rollback preserve frozen exports and unchanged edits', () => {
  const { catalog, db, run, apply, rows, dump, boot } = fixture()
  const old = dump({ name: 'initial' })
  const firstId = old[0].source.stable_id
  const insert = { rows: [{ ...rows[0], source: 'third' }] }
  assert.equal(apply('sync', insert).counts.added, 1)
  assert.equal(apply('sync', insert).applied, false)
  assert.equal(run('status').version, 2)
  assert.equal(boot().current.rows.length, 3)
  assert.throws(() => catalog.checkClient(1), { status: 409 })
  assert.throws(() => catalog.checkClient(undefined), { status: 409 })
  assert.equal(dump()[2].source.id, '003')
  assert.deepEqual(dump()[0].state, old[0].state)
  const update = { rows: [{ ...rows[0], query: 'updated' }] }
  const preview = run('sync', update)
  assert.equal(preview.details[0].previous_status, 'approved')
  assert.equal(dump()[0].state.status, 'approved')
  assert.equal(apply('sync', update).counts.changed, 1)
  const revised = dump()[0]
  assert.equal(revised.state.status, 'revise')
  assert.equal(revised.state.items[0][fields[0]], 'original ' + fields[0])
  assert.equal(revised.source.task_version, 2)
  assert.equal(revised.source.stable_id, firstId)
  assert.equal(run('export', { mode: 'accepted' }).rows.length, 0)
  assert.equal(dump({ version: 2 })[0].state.status, 'approved')
  assert.equal(apply('archive', { archive: [firstId] }).counts.archived, 1)
  assert.equal(run('status').total, 2)
  assert.equal(run('export', { mode: 'tasks' }).rows.length, 2)
  assert.equal(apply('sync', update).counts.restored, 1)
  const states = JSON.parse(db.prepare('SELECT data FROM rooms').get().data)
  states[1].status = 'draft'
  states[1].owner = 1
  db.prepare('UPDATE rooms SET data=?').run(JSON.stringify(states))
  assert.equal(apply('rollback', { to: 1 }).to, 6)
  const restored = dump()
  assert.equal(restored[0].state.status, 'approved')
  assert.equal(restored[0].state.rounds[0].note, 'review')
  assert.equal(restored[1].state.status, 'draft')
  assert.equal(restored[2].source.archived, true)
  assert.equal(restored[0].source.task_version, 3)
  assert.deepEqual(dump({ name: 'initial' }), old)
  assert.equal(run('history').versions.length, 6)
  assert.equal(boot().current.version, 6)
  db.close()
})

test('plan is bound to the source diff and current annotation state; writes are atomic', () => {
  const { db, run, rows } = fixture()
  const change = { rows: [{ ...rows[0], title: 'new title' }] }
  const preview = run('sync', change)
  assert.throws(() => run('sync', { apply: preview.plan, rows }), { status: 409 })
  const states = JSON.parse(db.prepare('SELECT data FROM rooms').get().data)
  states[0].comments.push({ note: 'concurrent change' })
  db.prepare('UPDATE rooms SET data=?').run(JSON.stringify(states))
  assert.throws(() => run('sync', { apply: preview.plan, ...change }), { status: 409 })
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON rooms BEGIN SELECT RAISE(ABORT,'full'); END")
  assert.throws(() => run('sync', { apply: run('sync', change).plan, ...change }), /full/)
  assert.equal(run('history').versions.length, 1)
  assert.equal(run('status').comments, 2)
  db.close()
})

test('admin API is disabled by default and pinned to a project and token', async () => {
  const { catalog, db } = fixture()
  const token = randomBytes(32).toString('base64url')
  const hash = createHash('sha256').update(token).digest('hex')
  const request = (project = 'a'.repeat(32), bearer = token) =>
    Object.assign(Readable.from([Buffer.from(JSON.stringify({ project, action: 'status' }))]), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + bearer },
    })
  await assert.rejects(adminRequest(request(), catalog), { status: 404 })
  await assert.rejects(adminRequest(request('a'.repeat(32), 'incorrect'), catalog, hash), { status: 403 })
  await assert.rejects(adminRequest(request('wrong'), catalog, hash), { status: 409 })
  assert.equal((await adminRequest(request(), catalog, hash)).version, 1)
  db.close()
})

test('CLI previews before writes, uses separate credentials and refuses to overwrite exports', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { createServer } = await import('node:http')
  const { promisify } = await import('node:util')
  const { execFile } = await import('node:child_process')
  const { once } = await import('node:events')
  const { catalog, run, db } = fixture()
  const dir = mkdtempSync(join(tmpdir(), 'cli-fixture-'))
  const path = join(dir, 'profile.json')
  const token = randomBytes(32).toString('base64url')
  const hash = createHash('sha256').update(token).digest('hex')
  const service = createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/admin/catalog')
      res.end(JSON.stringify(await adminRequest(req, catalog, hash)))
    } catch (e) {
      res.writeHead(e.status || 500)
      res.end(JSON.stringify({ error: e.message }))
    }
  }).listen(0, '127.0.0.1')
  try {
    await once(service, 'listening')
    const url = 'http://127.0.0.1:' + service.address().port
    writeFileSync(path, JSON.stringify({ project: 'a'.repeat(32), url, token }), { mode: 0o600 })
    const cli = async (...argv) =>
      JSON.parse(
        (await promisify(execFile)(process.execPath, ['cli.mjs', '--config', path, ...argv])).stdout,
      )
    const f = join(dir, 'sources.jsonl')
    await cli('pull', '--out', f)
    await assert.rejects(cli('pull', '--out', f), /EEXIST/)
    const rows = readFileSync(f, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    const added = { id: 'third', dataset: 'Inbox', query: 'Third task', title: 'Third' }
    writeFileSync(f, [...rows, added].map((row) => JSON.stringify(row)).join('\n'))
    const report = await cli('sync', f, '--dataset', 'Inbox', '--dry-run')
    assert.equal(report.counts.added, 1)
    assert.equal(run('status').version, 1)
    await cli('sync', f, '--apply', report.plan)
    assert.equal((await cli('freeze', 'snapshot')).version, 2)
    const out = join(dir, 'approved.jsonl')
    assert.equal(
      (await cli('export', '--mode', 'accepted', '--freeze', 'snapshot', '--out', out)).count,
      1,
    )
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(out, 'utf8'))), ['id', fields[0]])
    assert.equal((await cli('history')).versions.length, 2)
  } finally {
    await new Promise((done) => service.close(done))
    rmSync(dir, { recursive: true, force: true })
    db.close()
  }
})
