#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import { parseArgs } from 'node:util'

const usage = `annotation-studio <command> [options]
  init --url https://example.org --pack private/team/group.json
  status | history
  sync FILE [--dataset NAME] [--dry-run] [--apply PLAN]     JSONL or JSON array, "-" for stdin
  archive STABLE_ID... [--apply PLAN]
  rollback VERSION [--apply PLAN]          restore source content, keep history
  freeze NAME                              immutable snapshot of all states
  pull --out FILE [--dataset NAME] [--version N | --freeze NAME]
  export --out FILE [--mode full|accepted] [--version N | --freeze NAME]
All commands accept --config FILE or STUDIO_CONFIG. Sync, archive and rollback
only preview unless --apply supplies the exact plan digest. Files are never overwritten.`

function check(v, msg) {
  if (!v) throw Error(msg)
}
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw Error('Check JSON file and permissions')
  }
}
function records(path) {
  const raw = readFileSync(path === '-' ? 0 : path, 'utf8').trim()
  check(raw.length && Buffer.byteLength(raw) < 10 * 1024 * 1024, 'Empty input or input too large')
  if (raw.startsWith('[')) {
    try {
      return JSON.parse(raw)
    } catch {
      throw Error('Invalid JSON array')
    }
  }
  return raw.split(/\r?\n/).flatMap((line, i) => {
    if (!line.trim()) return []
    try {
      return [JSON.parse(line)]
    } catch {
      throw Error('Invalid JSONL on line ' + (i + 1))
    }
  })
}
function validateUrl(url) {
  const u = new URL(url)
  check(
    url === u.origin &&
      (u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))),
    'Use an HTTPS origin without trailing slash',
  )
}
function writePrivate(path, data) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
}
async function main() {
  const {
    values: o,
    positionals: [cmd, ...args],
  } = parseArgs({
    allowPositionals: true,
    options: {
      ...Object.fromEntries(
        'config url pack out mode version freeze apply dataset'
          .split(' ')
          .map((k) => [k, { type: 'string' }]),
      ),
      help: { type: 'boolean', short: 'h' },
      'dry-run': { type: 'boolean' },
    },
  })
  if (!cmd || o.help) return console.log(usage)
  const commands = {
    init: ['url', 'pack'],
    status: [],
    history: [],
    freeze: [],
    pull: ['out', 'version', 'freeze', 'dataset'],
    export: ['out', 'version', 'freeze', 'mode'],
    sync: ['dry-run', 'apply', 'dataset'],
    archive: ['dry-run', 'apply'],
    rollback: ['dry-run', 'apply'],
  }
  check(Object.hasOwn(commands, cmd), 'Unknown command. See --help.')
  for (const name of Object.keys(o))
    check(name === 'config' || commands[cmd].includes(name), 'Unexpected option: ' + name)
  if (cmd === 'archive') check(args.length > 0, 'Missing stable ID')
  else
    check(
      args.length === Number(['freeze', 'sync', 'rollback'].includes(cmd)),
      'Unexpected arguments. See --help.',
    )
  const path = resolve(
    o.config || process.env.STUDIO_CONFIG || homedir() + '/.config/annotation-studio/config.json',
  )
  if (cmd === 'init') {
    validateUrl(o.url)
    const { id } = readJson(o.pack)
    check(/^[0-9a-f]{32}$/.test(id), 'Expected team group.json')
    const token = randomBytes(32).toString('base64url')
    writePrivate(path, JSON.stringify({ project: id, url: o.url, token }) + '\n')
    return console.log('STUDIO_ADMIN_SHA256=' + createHash('sha256').update(token).digest('hex'))
  }
  check(
    process.platform === 'win32' || !(statSync(path).mode & 0o077),
    'Limit permissions on the CLI config (chmod 600)',
  )
  const cfg = readJson(path)
  validateUrl(cfg.url)
  check(
    /^[\w-]{43}$/.test(cfg.token) && /^[a-f0-9]{32}$/.test(cfg.project),
    'Invalid local CLI configuration',
  )
  const body = { project: cfg.project, action: cmd }
  if (cmd === 'sync') {
    const rows = records(args[0])
    check(Array.isArray(rows), 'Expected a list of tasks')
    body.rows = o.dataset ? rows.filter((row) => (row.dataset ?? row.bench) === o.dataset) : rows
    check(body.rows.length > 0, 'No tasks matched')
  }
  if (cmd === 'freeze') body.name = args[0]
  if (cmd === 'archive') body.archive = args
  if (cmd === 'rollback') body.to = Number(args[0])
  if (['pull', 'export'].includes(cmd)) {
    check(o.out && !o.out.startsWith('-'), 'Provide --out FILE')
    check(!(o.version && o.freeze), 'Choose a version or freeze')
    body.action = 'export'
    body.mode = cmd === 'pull' ? 'tasks' : o.mode || 'full'
    if (o.version !== undefined) {
      check(/^[1-9]\d*$/.test(o.version), 'Invalid version')
      body.version = Number(o.version)
    }
    if (o.freeze !== undefined) {
      check(o.freeze.length, 'Missing freeze name')
      body.name = o.freeze
    }
  }
  if (o.apply !== undefined) {
    check(
      !o['dry-run'] && /^[a-f0-9]{64}$/.test(o.apply),
      'Use --apply with the preview digest, without --dry-run',
    )
    body.apply = o.apply
  }
  const res = await fetch(cfg.url + '/admin/catalog', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.token },
    body: JSON.stringify(body),
  })
  const result = await res.json().catch(() => null)
  check(
    res.ok && result?.project === cfg.project,
    result?.error || 'Request failed (HTTP ' + res.status + ')',
  )
  if (o.out) {
    check(Array.isArray(result.rows), 'Missing export')
    if (o.dataset) result.rows = result.rows.filter((row) => (row.dataset ?? row.bench) === o.dataset)
    if (o.dataset) check(result.rows.length > 0, 'No tasks matched')
    writePrivate(o.out, result.rows.map((row) => JSON.stringify(row) + '\n').join(''))
    result.count = result.rows.length
    delete result.rows
  }
  console.log(JSON.stringify(result, null, 2))
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
