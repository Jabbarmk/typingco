// Sign-in sessions. Login sets a signed, httpOnly cookie; every /api request is checked against it on the server,
// so the company, user and role can no longer be chosen by editing a URL or a request body.
//   - token = base64url(payload).HMAC-SHA256 — payload { uid, sv, exp }
//   - sv (users.session_version) is bumped on password change / deactivation, which ends that user's sessions
//   - the user row is re-read on every request, so deactivation and suspension take effect at once
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pool from './db.js'
import { permissionsFor } from './roles.js'
import { applyBranchContext } from './branches.js'

export const COOKIE = 'tg_session'
const MAX_AGE_S = 7 * 24 * 3600                   // a week; staff stay signed in across shifts
const SECRET_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '.auth-secret')

// AUTH_SECRET from .env; otherwise one is generated once and kept in server/.auth-secret (git-ignored),
// so restarting the server does not sign everybody out.
function loadSecret() {
  if (process.env.AUTH_SECRET && process.env.AUTH_SECRET.length >= 32) return process.env.AUTH_SECRET
  try { const s = fs.readFileSync(SECRET_FILE, 'utf8').trim(); if (s.length >= 32) return s } catch {}
  const s = crypto.randomBytes(48).toString('hex')
  try { fs.writeFileSync(SECRET_FILE, s, { mode: 0o600 }) } catch (e) { console.warn('auth: could not save secret file —', e.message) }
  return s
}
const SECRET = loadSecret()

const b64 = buf => Buffer.from(buf).toString('base64url')
const sign = data => crypto.createHmac('sha256', SECRET).update(data).digest('base64url')

export function issueToken(user) {
  const body = b64(JSON.stringify({ uid: user.id, sv: user.session_version || 0, exp: Math.floor(Date.now() / 1000) + MAX_AGE_S }))
  return `${body}.${sign(body)}`
}

export function verifyToken(token) {
  if (typeof token !== 'string') return null
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  const want = sign(body)
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (!p.uid || !p.exp || p.exp < Date.now() / 1000) return null
    return p
  } catch { return null }
}

function readCookie(req, name) {
  const raw = req.headers.cookie
  if (!raw) return null
  for (const part of raw.split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim())
  }
  return null
}

function readToken(req) {
  const h = req.headers.authorization
  if (h && h.startsWith('Bearer ')) return h.slice(7).trim()
  return readCookie(req, COOKIE)
}

const isHttps = req => req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'

export function setSessionCookie(req, res, token) {
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_S}${isHttps(req) ? '; Secure' : ''}`)
}
export function clearSessionCookie(req, res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps(req) ? '; Secure' : ''}`)
}

// The profile the browser keeps after sign-in (no secrets in it)
export function profileOf(u) {
  return { id: u.id, name: u.name, email: u.email, role: u.role, company_id: u.company_id, company_name: u.company_name || null }
}

// ─── Route rules ──────────────────────────────────────────
const PUBLIC = new Set(['/api/auth/login', '/api/auth/logout', '/api/health'])
// platform screens — Super Admin only
const SUPER_ONLY = [
  [/^\/api\/admin(\/|$)/, null],
  [/^\/api\/companies\/?$/, null],                 // list + create companies
  [/^\/api\/companies\/\d+\/usage$/, null],
  [/^\/api\/companies\/\d+$/, 'DELETE'],
  [/^\/api\/plans(\/|$)/, null],
  [/^\/api\/subscriptions(\/|$)/, null],
  [/^\/api\/audit\/?$/, 'GET'],
]

export async function loadSessionUser(userId) {
  const [[u]] = await pool.query(
    `SELECT u.id, u.name, u.email, u.role, u.company_id, u.is_active, u.session_version,
            c.name AS company_name, c.status AS company_status
     FROM users u LEFT JOIN companies c ON c.id=u.company_id WHERE u.id=?`, [userId])
  return u || null
}

// Mounted before every route. Sets req.auth = { userId, name, role, companyId, isSuper }.
export async function authMiddleware(req, res, next) {
  if (req.method === 'OPTIONS' || !req.path.startsWith('/api/') || PUBLIC.has(req.path)) return next()
  const claims = verifyToken(readToken(req))
  if (!claims) return res.status(401).json({ error: 'Please sign in again', code: 'auth' })
  const u = await loadSessionUser(claims.uid)
  if (!u || !u.is_active || (u.session_version || 0) !== (claims.sv || 0)) {
    clearSessionCookie(req, res)
    return res.status(401).json({ error: 'Please sign in again', code: 'auth' })
  }
  const isSuper = u.role === 'superadmin'
  if (!isSuper && u.company_id && u.company_status === 'suspended')
    return res.status(403).json({ error: 'Company account is suspended — contact support', code: 'suspended' })
  req.auth = { userId: u.id, name: u.name, role: u.role, companyId: u.company_id, isSuper }

  if (!isSuper) {
    // company data: /api/<company id>/... only for the signed-in user's own company
    const m = req.path.match(/^\/api\/(\d+)(\/|$)/)
    if (m && Number(m[1]) !== Number(u.company_id)) return res.status(403).json({ error: 'Not allowed' })
    if (SUPER_ONLY.some(([re, method]) => re.test(req.path) && (!method || method === req.method)))
      return res.status(403).json({ error: 'Not allowed' })
    const cm = req.path.match(/^\/api\/companies\/(\d+)$/)
    if (cm && Number(cm[1]) !== Number(u.company_id)) return res.status(403).json({ error: 'Not allowed' })
  }
  // the branch this request is for (X-Branch-Id), checked against the branches this person may use
  const bm = req.path.match(/^\/api\/(\d+)(\/|$)/)
  if (bm) {
    const err = await applyBranchContext(req, Number(bm[1]))
    if (err) return res.status(403).json({ error: err, code: 'branch' })
  }
  next()
}

// Permission check inside a route: if (!await hasPerm(req, 'users_manage')) …
export async function hasPerm(req, perm) {
  if (req.auth?.isSuper) return true
  const p = await permissionsFor(req.auth?.userId)
  return !!p && p.permissions.includes(perm)
}
