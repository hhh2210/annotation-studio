// Team catalogs are versioned independently from per-task editing counters.
// A slot is the legacy display/AEAD id. Never derive it from a new file's order.
import { createHash, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto'
import { fields } from './model.mjs'

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function check(value, message, status = 400) {
  if (!value) throw Object.assign(Error(message), { status })
}
function text(value, max = 160, optional = false) {
  check(
    typeof value === 'string' && value.length <= max && (optional || value.trim()),
    'Missing or invalid task field',
  )
  return value
}
function identifier(v) {
  const raw = text(v)
  check(raw === raw.trim() && !/[\x00-\x1f]/.test(raw), 'Invalid identity field')
  return raw.normalize('NFC')
}
export function stableId(dataset, source, variant = 'default') {
  return 't_' + digest([identifier(dataset), identifier(source), identifier(variant)]).slice(0, 32)
}
export function normalize(row, format = {}) {
  check(row && typeof row === 'object' && !Array.isArray(row), 'Expected a record')
  const dataset = format.dataset || 'dataset'
  const source = identifier(row.source ?? (format.requireSource ? null : row.id))
  const variant = identifier(row.variant ?? 'default')
  if (format.requireSource) text(row.context, 16000)
  const record = {
    [dataset]: identifier(row[dataset]),
    source,
    variant,
    title: text(row.title, 240),
    query: text(row.query, 20000),
    context: text(row.context ?? '', 16000, true),
  }
  for (const field of format.required || []) record[field] = text(row[field], 2000)
  for (const field of format.optional || [])
    if (row[field] != null) record[field] = text(row[field], 16000, true)
  if (format.split) check(record.split === format.split, 'Unexpected data split')
  record.stable_id = stableId(record[dataset], source, variant)
  if (row.stable_id !== undefined)
    check(row.stable_id === record.stable_id, 'Source key changed. Add a new task explicitly.')
  return record
}
function seal(value, key, aad) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(aad))
  return Buffer.concat([
    iv,
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64')
}
function unseal(payload, key, aad, plain = false) {
  const b = Buffer.from(payload, 'base64')
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12))
  d.setAAD(Buffer.from(aad))
  d.setAuthTag(b.subarray(-16))
  const bytes = Buffer.concat([d.update(b.subarray(12, -16)), d.final()])
  return plain ? bytes.toString('utf8') : JSON.parse(bytes)
}
function summarize(states) {
  const statuses = {}
  let comments = 0,
    reviews = 0,
    items = 0
  for (const t of states) {
    statuses[t.status] = (statuses[t.status] || 0) + 1
    comments += t.comments.length
    reviews += t.rounds?.length || 0
    items += t.items.length
  }
  return { total: states.length, statuses, comments, reviews, items, annotationDigest: digest(states) }
}
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
function strip(row) {
  const { id, task_version, archived, ...rest } = row
  return rest
}
const active = (rows) => rows.filter((r) => !r.archived)
function fresh(id) {
  return {
    id,
    status: 'open',
    owner: null,
    reviewer: null,
    note: '',
    version: 0,
    items: [],
    comments: [],
  }
}
function verify(state, rows) {
  check(
    Array.isArray(state) &&
      rows.length === state.length &&
      rows.every((r, i) => r.id === state[i].id) &&
      new Set(rows.map((r) => r.id)).size === rows.length &&
      new Set(rows.map((r) => r.stable_id)).size === rows.length,
    'Dataset and annotation slots do not match',
    409,
  )
}

export function createCatalog({
  db,
  room,
  pack,
  config,
  labels,
  format = {},
  usage = 'team',
  baseline,
}) {
  const key = Buffer.from(config.key, 'base64url')
  const project = pack.id
  const roster = config.roster.map((m) => m.hash)
  const read = () => JSON.parse(db.prepare('SELECT data FROM rooms WHERE id=?').get(room).data)
  const bootstrap = unseal(pack.payload, key, project)
  const schema = digest([pack.payload, labels, fields])
  const versionData = (v) =>
    db.prepare('SELECT * FROM dataset_versions WHERE room=? AND v=?').get(room, v)
  const latest = () => db.prepare('SELECT MAX(v) AS v FROM dataset_versions WHERE room=?').get(room).v
  const decryptVersion = (v) => {
    const row = versionData(v)
    check(row, 'Unknown version', 404)
    return unseal(row.payload, key, room + '/v/' + v)
  }
  const readFreeze = (name) => {
    const row = db.prepare('SELECT * FROM dataset_freezes WHERE room=? AND name=?').get(room, name)
    check(row, 'Unknown freeze', 404)
    const snap = unseal(row.payload, key, room + '/f/' + name)
    check(digest(snap) === row.hash, 'Snapshot verification failed', 409)
    return snap
  }
  function materialize(version, rows) {
    const ids = new Set(active(rows).map((r) => r.id))
    return { version, rows, ids, usage, payload: seal(active(rows), key, project) }
  }
  let head
  function freeze(name, states) {
    check(
      typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name),
      'Invalid freeze name',
    )
    check(
      !db.prepare('SELECT 1 FROM dataset_freezes WHERE room=? AND name=?').get(room, name),
      'Freeze name already exists',
      409,
    )
    verify(states, head.rows)
    const snapshot = {
      project,
      usage,
      version: head.version,
      name,
      at: new Date().toISOString(),
      labels,
      roster: config.roster,
      rows: head.rows,
      states,
    }
    const hash = digest(snapshot)
    db.prepare('INSERT INTO dataset_freezes VALUES (?,?,?,?,?,?)').run(
      room,
      name,
      head.version,
      snapshot.at,
      hash,
      seal(snapshot, key, room + '/f/' + name),
    )
    return {
      project,
      name,
      hash,
      version: head.version,
      usage,
      ...summarize(states.filter((t) => head.ids.has(t.id))),
    }
  }
  function saveVersion(v, rows, before, changes, kind) {
    const meta = { changes, kind, usage }
    const payload = seal({ rows, before, roster, schema, usage }, key, room + '/v/' + v)
    db.prepare('INSERT INTO dataset_versions VALUES (?,?,?,?,?)').run(
      room,
      v,
      new Date().toISOString(),
      JSON.stringify(meta),
      payload,
    )
  }
  transaction(db, () => {
    db.exec(`CREATE TABLE IF NOT EXISTS dataset_versions(room TEXT,v INTEGER,created TEXT,meta TEXT,payload TEXT NOT NULL,PRIMARY KEY(room,v));
    CREATE TABLE IF NOT EXISTS dataset_freezes(room TEXT,name TEXT,v INTEGER,created TEXT,hash TEXT,payload TEXT NOT NULL,PRIMARY KEY(room,name));`)
    const states = read()
    const v = latest()
    if (v == null) {
      const rows = bootstrap.map((r, i) => {
        check(r.id === String(i + 1).padStart(3, '0'), 'Invalid legacy ordering')
        return { ...normalize(r, format), id: r.id, task_version: 1, archived: false }
      })
      verify(states, rows)
      head = materialize(1, rows)
      saveVersion(1, rows, states, { imported: rows.length }, 'bootstrap')
      if (baseline) freeze(baseline, states)
    } else {
      const saved = decryptVersion(v)
      check(
        saved.schema === schema &&
          saved.usage === usage &&
          saved.roster.every((h, i) => h === roster[i]),
        'Pack, usage or seat order changed',
        409,
      )
      verify(states, saved.rows)
      head = materialize(v, saved.rows)
    }
  })
  function atVersion(version) {
    check(
      Number.isSafeInteger(version) && version > 0 && version <= head.version,
      'Unknown version',
      404,
    )
    const { rows } = decryptVersion(version)
    const states = version === head.version ? read() : decryptVersion(version + 1).before
    verify(states, rows)
    return { rows, states, version, usage, project, labels, roster: config.roster }
  }
  function plan(req, states) {
    const rows = structuredClone(head.rows)
    const next = structuredClone(states)
    const byKey = new Map(rows.map((r, i) => [r.stable_id, i]))
    const seen = new Set()
    const details = []
    const counts = { added: 0, changed: 0, archived: 0, restored: 0, unchanged: 0 }
    const dataset = format.dataset || 'dataset'
    const restore = req.action === 'rollback' ? atVersion(req.to) : null
    const input = restore ? restore.rows : req.rows
    check(
      Array.isArray(input) && (input.length > 0 || req.action === 'archive') && input.length <= 5000,
      'Expected 1–5000 records',
    )
    const change = (kind, row, prev) => {
      counts[kind]++
      details.push({
        kind,
        stable_id: row.stable_id,
        slot: row.id,
        source: row.source,
        dataset: row[dataset],
        variant: row.variant,
        task_version: row.task_version,
        previous_status: prev?.status ?? null,
      })
    }
    for (const [line, raw] of input.entries()) {
      let data
      try {
        data = normalize(raw, format)
      } catch (e) {
        throw Object.assign(Error('Row ' + (line + 1) + ': ' + e.message), { status: 400 })
      }
      const sid = data.stable_id
      check(!seen.has(sid), 'Duplicate source key at row ' + (line + 1))
      seen.add(sid)
      const i = byKey.get(sid)
      if (i === undefined) {
        check(raw.task_version === undefined, 'Unknown prior revision')
        const id = String(rows.length + 1).padStart(3, '0')
        const row = { ...data, id, task_version: 1, archived: false }
        rows.push(row)
        next.push(fresh(id))
        change('added', row)
        continue
      }
      const old = rows[i],
        previous = states[i]

      const archived = restore ? raw.archived : false
      const changed = digest(strip(old)) !== digest(data)
      if ((changed || archived !== old.archived) && !restore && raw.task_version !== undefined)
        check(raw.task_version === old.task_version, 'Task revision changed. Pull fresh sources.', 409)
      if (!changed && old.archived === archived) {
        counts.unchanged++
        continue
      }
      const row = { ...data, id: old.id, task_version: old.task_version + (changed ? 1 : 0), archived }
      rows[i] = row
      if (changed) {
        if (restore) {
          check(restore.states[line].id === old.id, 'Restore slot mismatch', 409)
          next[i] = { ...restore.states[line], version: previous.version + 1 }
        } else if (previous.owner !== null) {
          // Preserve prior evidence and draft text. Require a new submission before approval.
          next[i] = {
            ...previous,
            items: previous.items.length
              ? previous.items
              : [{ level: null, ...Object.fromEntries(fields.map((k) => [k, ''])) }],
            version: previous.version + 1,
            status: 'revise',
            note: '原文或材料有更新。请重新检查标注、判据及证据。',
            reviewer: null,
          }
          delete next[i].choices
        }
      }
      change(changed ? 'changed' : archived ? 'archived' : 'restored', row, previous)
    }
    const archive = req.archive || []
    check(Array.isArray(archive), 'archive must be a list')
    for (const id of archive) check(byKey.has(id) && !seen.has(id), 'Unknown or conflicting archive ID')
    const remove = new Set(archive)
    for (const [i, row] of rows.entries()) {
      if (!row.archived && (remove.has(row.stable_id) || (restore && !seen.has(row.stable_id)))) {
        row.archived = true
        change('archived', row, states[i])
      }
    }
    verify(next, rows)
    check(
      active(rows).length > 0 &&
        rows.length <= 5000 &&
        Buffer.byteLength(JSON.stringify(rows)) <= 8 * 1024 * 1024,
      'Invalid resulting catalog size',
    )
    const planId = digest([room, head.version, req.action, req.to, rows, states])
    return {
      rows,
      next,
      report: {
        project,
        usage,
        from: head.version,
        to: head.version + Number(!!details.length),
        plan: planId,
        counts,
        details,
      },
    }
  }
  function report(snapshot, mode) {
    const openText = (v, id) =>
      typeof v === 'string' && v.startsWith('v1:')
        ? unseal(v.slice(3), key, project + ':' + id, true)
        : v
    const clear = (t, id) => {
      for (const f of [...fields, 'note']) if (t[f]) t[f] = openText(t[f], id)
      for (const item of [...(t.items || []), ...(t.comments || []), ...(t.rounds || [])])
        clear(item, id)
      return t
    }
    verify(snapshot.states, snapshot.rows)
    return snapshot.rows.flatMap((row, i) => {
      if (mode === 'tasks')
        return row.archived ? [] : [{ ...strip(row), task_version: row.task_version }]
      const state = clear(structuredClone(snapshot.states[i]), row.id)
      if (mode === 'accepted') {
        if (row.archived || state.status !== 'approved') return []
        return state.items.map((item, j) => ({
          id: row.stable_id + '-' + (j + 1),
          [fields[0]]: item[fields[0]],
        }))
      }
      return [
        {
          project,
          usage: snapshot.usage,
          version: snapshot.version,
          freeze: snapshot.name ?? null,
          source: row,
          state,
          author: snapshot.roster[state.owner]?.name ?? null,
          reviewer: snapshot.roster[state.reviewer]?.name ?? null,
          labels: snapshot.labels,
        },
      ]
    })
  }
  function execute(req) {
    check(req.project === project, 'Wrong project', 409)
    const states = read()
    verify(states, head.rows)
    if (req.action === 'status')
      return {
        project,
        usage,
        version: head.version,
        archived: states.length - head.ids.size,
        catalogDigest: digest(head.rows),
        ...summarize(states.filter((t) => head.ids.has(t.id))),
      }
    if (req.action === 'history')
      return {
        project,
        usage,
        versions: db
          .prepare('SELECT v,created,meta FROM dataset_versions WHERE room=? ORDER BY v')
          .all(room)
          .map(({ meta, ...r }) => ({ ...r, ...JSON.parse(meta) })),
        freezes: db
          .prepare('SELECT name,v,created,hash FROM dataset_freezes WHERE room=? ORDER BY created')
          .all(room),
      }
    if (req.action === 'freeze') return transaction(db, () => freeze(req.name, states))
    if (req.action === 'export') {
      check(['tasks', 'full', 'accepted'].includes(req.mode), 'Unknown export format')
      check(!(req.name && req.version), 'Choose a freeze or version')
      const snap = req.name ? readFreeze(req.name) : atVersion(req.version ?? head.version)
      return { project, usage, version: snap.version, rows: report(snap, req.mode) }
    }
    check(['sync', 'rollback', 'archive'].includes(req.action), 'Unknown command')
    if (req.action === 'archive') {
      check(Array.isArray(req.archive) && req.archive.length, 'Specify IDs')
      req = { ...req, rows: [] }
    } else check(!req.archive, 'Use archive separately')
    if (!req.apply) return { ...plan(req, states).report, applied: false }
    const result = transaction(db, () => {
      check(latest() === head.version, 'Restart required', 409)
      const current = read()
      const { rows, next, report } = plan(req, current)
      check(req.apply === report.plan, 'Plan is stale. Preview again before applying.', 409)
      if (!report.details.length) return { report }
      const updated = materialize(report.to, rows)
      saveVersion(
        report.to,
        rows,
        current,
        report.counts,
        req.action === 'rollback' ? 'rollback to ' + req.to : req.action,
      )
      db.prepare('UPDATE rooms SET data=?,updated=unixepoch() WHERE id=?').run(
        JSON.stringify(next),
        room,
      )
      return { report, updated }
    })
    if (result.updated) head = result.updated
    return { ...result.report, applied: Boolean(result.updated) }
  }
  return {
    execute,
    get current() {
      return head
    },
    checkClient(stamp) {
      check((stamp ?? 1) === head.version, '题库已更新，请先保留未保存的文字，再刷新页面。', 409)
    },
  }
}

export async function adminRequest(req, catalog, expected) {
  const token = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1]
  check(catalog && expected && /^[a-f0-9]{64}$/.test(expected), 'Not enabled', 404)
  check(
    req.method === 'POST' &&
      req.headers['content-type'] === 'application/json' &&
      token &&
      timingSafeEqual(createHash('sha256').update(token).digest(), Buffer.from(expected, 'hex')),
    'Not authorized',
    403,
  )
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    check(size <= 10 * 1024 * 1024, 'Upload too large', 413)
    chunks.push(chunk)
  }
  let body
  try {
    body = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    check(false, 'Invalid JSON')
  }
  check(body && typeof body.action === 'string', 'Malformed request')
  return catalog.execute(body)
}
