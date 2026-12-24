// Local tool only. No network calls. Never put invitation links or roster data in public/.
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, realpathSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, sep, dirname, relative } from 'node:path'
import { stableId } from './catalog.mjs'
import { levels, checkLabels } from './model.mjs'
import { validateConfig, memberHash } from './feishu.mjs'

function requireText(value, max, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw Error('Invalid ' + field)
  return value.trim()
}
export function parseTasks(text) {
  const rows = [],
    seen = new Set()
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      const source = requireText(row.source ?? row.id, 100, 'id')
      const variant = requireText(row.variant ?? 'default', 100, 'variant')
      const dataset = requireText(row.dataset, 64, 'dataset')
      const sid = stableId(dataset, source, variant)
      if (seen.has(sid)) throw Error('Duplicate ID on line ' + (i + 1))
      seen.add(sid)
      rows.push({
        id: String(rows.length + 1).padStart(3, '0'),
        source,
        variant,
        title: requireText(row.title, 120, 'title'),
        dataset,
        query: requireText(row.query, 12000, 'query'),
        context:
          row.context == null || row.context === '' ? '' : requireText(row.context, 8000, 'context'),
      })
    } catch {
      throw Error('Invalid task or duplicate id on line ' + (i + 1))
    }
  }
  if (!rows.length || rows.length > 500 || Buffer.byteLength(text) > 4 * 1024 * 1024)
    throw Error('Expected 1–500 tasks, up to 4 MiB')
  return rows
}
export function pack(rows, labels = levels) {
  checkLabels(labels)
  const key = randomBytes(32)
  const iv = randomBytes(12)
  const id = randomBytes(16).toString('hex')
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(id))
  const payload = Buffer.concat([
    iv,
    cipher.update(JSON.stringify(rows), 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64')
  return { key: key.toString('base64url'), data: { id, count: rows.length, labels, payload } }
}

export function makeTeam(input, sealed) {
  const { origin, region, appId, chatId, members } = input
  if (!Array.isArray(members) || members.length < 2)
    throw Error('Provide at least two members. First member is the export owner.')
  const roster = members.map((m) => ({
    name: requireText(m.name, 60, 'name'),
    hash: memberHash(
      requireText(m.tenant_key, 150, 'tenant_key'),
      requireText(m.union_id, 150, 'union_id'),
    ),
  }))
  const config = { origin, region, appId, chatId, roster, id: sealed.data.id, key: sealed.key }
  validateConfig(config)
  return config
}
export function prepare(mode, taskPath, root, settings, labels = levels) {
  if (!['team', 'pair'].includes(mode)) throw Error('Use team or pair mode')
  requireText(root, 1024, 'private output directory')
  const dest = resolve(root)
  // Resolve existing ancestors, including symlinks, before creating a destination.
  let parent = dest
  while (!existsSync(parent)) parent = dirname(parent)
  const real = resolve(realpathSync(parent), relative(parent, dest))
  const repo = realpathSync(import.meta.dirname)
  const pathKey = (p) => (p + sep).toLowerCase()
  if (
    pathKey(real).startsWith(pathKey(repo)) &&
    !pathKey(real).startsWith(pathKey(join(repo, 'private')))
  )
    throw Error('Inside this repository, use private/ for all generated files')
  if (
    pathKey(real).startsWith(pathKey(join(repo, 'private'))) &&
    existsSync(join(repo, 'private')) &&
    realpathSync(join(repo, 'private')) !== join(repo, 'private')
  )
    throw Error('Do not use symlinks for private data')
  if (existsSync(dest)) throw Error('Choose a new directory. Refusing to overwrite a project.')
  const sealed = pack(parseTasks(readFileSync(taskPath, 'utf8')), labels)
  const files = {}
  if (mode === 'team') {
    files['team.json'] = makeTeam(settings, sealed)
    files['group.json'] = sealed.data
  } else {
    const url = new URL(settings)
    if (
      url.origin !== settings ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))
      )
    )
      throw Error('Expected HTTPS origin or loopback origin, no trailing slash')
    const tokens = [randomBytes(32), randomBytes(32)].map((b) => b.toString('base64url'))
    files['project.json'] = {
      ...sealed.data,
      hashes: tokens.map((t) => createHash('sha256').update(t).digest('hex')),
    }
    files['invitations.json'] = tokens.map((token) => settings + '/study#' + token + '.' + sealed.key)
  }
  mkdirSync(dest, { recursive: true, mode: 0o700 })
  for (const [name, data] of Object.entries(files))
    writeFileSync(join(dest, name), JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 })
  return sealed.data.count
}
if (import.meta.main) {
  try {
    const [mode, source, dir, config, labels] = process.argv.slice(2)
    const json = (path) => {
      try {
        return JSON.parse(readFileSync(path, 'utf8'))
      } catch {
        throw Error('Cannot read input JSON. Check paths and syntax.')
      }
    }
    const count = prepare(
      mode,
      source,
      dir,
      mode === 'team' ? json(config) : config,
      labels ? json(labels) : levels,
    )
    console.log('Prepared ' + count + ' tasks. Keep the generated files private.')
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
