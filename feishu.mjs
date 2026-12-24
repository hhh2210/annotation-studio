import { randomBytes, createHash } from 'node:crypto'

const scope = 'im:chat.members:read'
const fresh = () => randomBytes(32).toString('base64url')
const sha = (v) => createHash('sha256').update(v).digest()
const cookie = (req, k) =>
  req.headers.cookie
    ?.split(/;\s*/)
    .find((x) => x.startsWith(k + '='))
    ?.slice(k.length + 1)
const setCookie = (name, value, age) =>
  name + '=' + value + '; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + age
const flow = '__Host-annotation-flow',
  session = '__Host-annotation-session'
function refuse(reason, status = 403) {
  throw Object.assign(new Error(reason), { status })
}

export const memberHash = (tenant, union) => sha(tenant + ':' + union).toString('hex')
export function validateConfig(cfg) {
  const origin = new URL(cfg.origin)
  if (
    origin.protocol !== 'https:' ||
    origin.origin !== cfg.origin ||
    !['feishu', 'lark'].includes(cfg.region) ||
    !/^[a-zA-Z0-9_-]+$/.test(cfg.appId || '') ||
    !/^[a-zA-Z0-9_-]+$/.test(cfg.chatId || '') ||
    !Array.isArray(cfg.roster) ||
    !cfg.roster.length ||
    cfg.roster.some((r) => !r.name || !/^[a-f0-9]{64}$/.test(r.hash)) ||
    new Set(cfg.roster.map((r) => r.hash)).size !== cfg.roster.length
  )
    throw Error('Invalid OAuth settings')
}

// One process. No Feishu tokens or pending authorizations are written to disk.
export function feishu(cfg, request = fetch, now = Date.now) {
  const flows = new Map(),
    sessions = new Map()
  const callback = cfg.origin + '/auth/feishu/callback'
  const roster = cfg.roster
  validateConfig(cfg)
  if (!cfg.appSecret) throw Error('Missing client credentials')
  const domain = cfg.region === 'lark' ? 'larksuite.com' : 'feishu.cn'
  const auth = 'https://accounts.' + domain + '/open-apis/authen/v1/authorize'
  const api = 'https://open.' + domain + '/open-apis'
  const tokenURL = api + '/authen/v2/oauth/token'
  const cleanup = () => {
    for (const store of [flows, sessions])
      for (const [id, r] of store) if (r.expires <= now()) store.delete(id)
  }
  function redirect(res, url, cookies = []) {
    res.writeHead(303, {
      Location: url,
      'Set-Cookie': cookies,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    })
    res.end()
  }
  async function call(stage, url, options) {
    try {
      const r = await request(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(8000) })
      const json = await r.json()
      if (r.ok && !json.error && (!json.code || json.code === 0)) return json
      const code = Number(json.code || json.error_code)
      console.warn('Feishu', stage, r.status, Number.isInteger(code) ? code : 'failed')
      refuse(stage + (Number.isInteger(code) ? '-' + code : ''))
    } catch (e) {
      if (e.status === 403) throw e
      refuse('unavailable', 503)
    }
  }
  async function member(token) {
    const result = await call(
      'membership',
      api + '/im/v1/chats/' + encodeURIComponent(cfg.chatId) + '/members/is_in_chat',
      { headers: { Authorization: 'Bearer ' + token } },
    )
    if (result.data?.is_in_chat !== true) refuse('not-member')
  }
  async function route(req, res) {
    const url = new URL(req.url, cfg.origin)
    cleanup()
    if (
      url.pathname === '/auth/feishu/logout' &&
      req.method === 'POST' &&
      req.headers.origin === cfg.origin
    ) {
      sessions.delete(cookie(req, session))
      res.writeHead(204, { 'Set-Cookie': setCookie(session, '', 0), 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    if (req.method !== 'GET') refuse('method', 405)
    if (url.pathname === '/auth/feishu/start') {
      if (flows.size >= 500) refuse('请稍后重试', 429)
      const state = fresh(),
        nonce = fresh(),
        verifier = fresh()
      flows.set(nonce, { state, verifier, expires: now() + 300000 })
      const args = new URLSearchParams({
        client_id: cfg.appId,
        response_type: 'code',
        redirect_uri: callback,
        scope,
        state,
        code_challenge_method: 'S256',
        code_challenge: sha(verifier).toString('base64url'),
      })
      return redirect(res, auth + '?' + args, [setCookie(flow, nonce, 300)])
    }
    if (url.pathname !== '/auth/feishu/callback') refuse('not found', 404)
    const nonce = cookie(req, flow),
      pending = flows.get(nonce)
    const clear = setCookie(flow, '', 0)
    if (!pending || pending.state !== url.searchParams.get('state'))
      return redirect(res, '/team?error=state')
    flows.delete(nonce)
    const code = url.searchParams.get('code')
    if (!code || url.searchParams.has('error')) return redirect(res, '/team?error=denied', [clear])
    try {
      const body = JSON.stringify({
        client_id: cfg.appId,
        grant_type: 'authorization_code',
        code,
        redirect_uri: callback,
        code_verifier: pending.verifier,
        client_secret: cfg.appSecret,
      })
      const result = await call('token', tokenURL, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body,
      })
      const token = result.access_token
      if (
        typeof token !== 'string' ||
        !token ||
        !Number.isFinite(Number(result.expires_in)) ||
        !(result.expires_in > 60)
      )
        refuse('token')
      const { data } = await call('identity', api + '/authen/v1/user_info', {
        headers: { Authorization: 'Bearer ' + token },
      })
      if (!data?.tenant_key || !data.union_id) refuse('identity')
      const user = roster.findIndex((x) => x.hash === memberHash(data.tenant_key, data.union_id))
      if (user < 0) refuse('not-listed')
      await member(token)
      const sid = fresh(),
        age = Math.min(7200, Math.floor(result.expires_in) - 30)
      if (sessions.size >= 2000) refuse('unavailable', 503)
      sessions.delete(cookie(req, session))
      sessions.set(sid, { user, token, checked: now(), expires: now() + age * 1000 })
      return redirect(res, '/team', [clear, setCookie(session, sid, age)])
    } catch (e) {
      const problem = e.status ? e.message : 'unavailable'
      return redirect(res, '/team?error=' + encodeURIComponent(problem), [clear])
    }
  }
  async function access(req) {
    if (req.headers.origin !== cfg.origin) refuse('来源不匹配')
    cleanup()
    const sid = cookie(req, session),
      s = sessions.get(sid)
    if (!s) refuse('请使用飞书登录', 401)
    if (now() - s.checked >= 60000) {
      try {
        await member(s.token)
        s.checked = now()
      } catch (e) {
        if (e.status === 403) sessions.delete(sid)
        throw e
      }
    }
    if (sessions.get(sid) !== s || s.expires <= now()) refuse('请重新登录', 401)
    return s.user
  }
  return { route, access, names: roster.map((r) => r.name) }
}
