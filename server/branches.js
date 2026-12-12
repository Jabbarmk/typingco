// Branches: a company (client) can run several centres.
// This file brings existing data into the branch model at startup and holds the shared helpers.
//  - every company gets a "Main Branch"; records without a branch are put in it
//  - every user without a branch is assigned to their company's main branch
//  - customers stay shared (branch_id NULL) unless the company switches customers to per-branch
//  - document numbers become unique per company instead of across all companies
// Nothing is deleted. Steps that must only happen once are recorded in app_migrations.
import pool from './db.js'
import { permissionsFor } from './roles.js'

// records that belong to one branch (customers are handled separately: NULL there means shared)
export const BRANCH_TABLES = ['invoices', 'applications', 'quotations', 'expenses', 'cash_vouchers', 'shifts',
  'journal_entries', 'leads', 'documents', 'reminder_log', 'audit_logs']

// What a company can switch between "shared" (one for the whole company) and "branch" (separate per branch)
export const BRANCH_CONFIG_DEFAULTS = {
  customers: 'shared',        // shared | branch
  pricing:   'shared',        // shared | branch  (per-branch price overrides)
  numbering: 'shared',        // shared: INV-0001 for the whole company | branch: DXB-INV-0001, one series per branch
}                             // (a branch with its own TRN always has its own series)

export function parseBranchConfig(raw) {
  let c = {}
  try { c = typeof raw === 'string' ? JSON.parse(raw) : (raw || {}) } catch {}
  const out = { ...BRANCH_CONFIG_DEFAULTS }
  for (const k of ['customers', 'pricing', 'numbering']) if (c[k] === 'branch' || c[k] === 'shared') out[k] = c[k]
  return out
}

export async function getBranchConfig(cid) {
  const [[r]] = await pool.query('SELECT branch_config FROM companies WHERE id=?', [cid])
  return parseBranchConfig(r && r.branch_config)
}

// How many active branches a company may have: the company's own limit, else its plan's; null = unlimited
export async function branchLimit(cid) {
  const [[r]] = await pool.query(
    'SELECT c.max_branches AS own, p.max_branches AS plan FROM companies c LEFT JOIN plans p ON p.id=c.plan_id WHERE c.id=?', [cid])
  if (!r) return null
  return r.own != null ? r.own : r.plan != null ? r.plan : null
}

export async function branchUsage(cid) {
  const [[r]] = await pool.query('SELECT COUNT(*) AS n FROM branches WHERE company_id=? AND is_active=1', [cid])
  return { active: r.n, limit: await branchLimit(cid) }
}

// The company's main branch, created from the company's own details if it has none yet
export async function ensureMainBranch(cid, db = pool) {
  const [[main]] = await db.query('SELECT id FROM branches WHERE company_id=? AND is_main=1 ORDER BY id LIMIT 1', [cid])
  if (main) return main.id
  const [[any]] = await db.query('SELECT id FROM branches WHERE company_id=? ORDER BY is_active DESC, id LIMIT 1', [cid])
  if (any) { await db.query('UPDATE branches SET is_main=1 WHERE id=?', [any.id]); return any.id }
  const [[co]] = await db.query('SELECT name, name_ar, address, phone, email, emirate FROM companies WHERE id=?', [cid])
  if (!co) return null
  const [r] = await db.query(
    `INSERT INTO branches (company_id, name, name_ar, code, address, phone, email, emirate, is_main, is_active)
     VALUES (?,?,?,?,?,?,?,?,1,1)`,
    [cid, 'Main Branch', co.name_ar ? 'الفرع الرئيسي' : null, 'MAIN', co.address, co.phone, co.email, co.emirate])
  return r.insertId
}

// Users with no branch yet → their company's main branch (also sets the default branch)
export async function assignUsersWithoutBranch(cid, db = pool) {
  const main = await ensureMainBranch(cid, db)
  if (!main) return
  await db.query(
    `INSERT IGNORE INTO user_branches (user_id, branch_id)
     SELECT u.id, ? FROM users u WHERE u.company_id=? AND NOT EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id=u.id)`, [main, cid])
  await db.query('UPDATE users SET default_branch_id=? WHERE company_id=? AND default_branch_id IS NULL', [main, cid])
}

// The branches a signed-in user may work in
export async function userBranches(userId) {
  const [rows] = await pool.query(
    `SELECT b.id, b.name, b.code, b.is_main FROM user_branches ub JOIN branches b ON b.id=ub.branch_id
     WHERE ub.user_id=? AND b.is_active=1 ORDER BY b.is_main DESC, b.name`, [userId])
  return rows
}

async function once(name, fn) {
  const [[done]] = await pool.query('SELECT name FROM app_migrations WHERE name=?', [name])
  if (done) return
  await fn()
  await pool.query('INSERT IGNORE INTO app_migrations (name) VALUES (?)', [name])
  console.log(`branches: migration "${name}" applied`)
}

async function columnExists(table, col) {
  const [[r]] = await pool.query(
    'SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?', [table, col])
  return r.n > 0
}

// A document-number column that is UNIQUE on its own (across all companies) becomes UNIQUE per company.
// Done in one ALTER (drop the old index, add the new one), so the number is never left without a unique rule and an
// old index that already uses the name uq_<col> (as on databases built by earlier versions) is simply replaced.
export async function uniquePerCompany(table, col) {
  const [idx] = await pool.query(
    `SELECT INDEX_NAME AS name, MIN(NON_UNIQUE) = 0 AS is_unique, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
     FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME<>'PRIMARY'
     GROUP BY INDEX_NAME`, [table])
  const drops = idx.filter(i => i.is_unique && i.cols === col).map(i => i.name)
  const parts = drops.map(n => `DROP INDEX \`${n}\``)
  if (!idx.some(i => i.is_unique && i.cols === `company_id,${col}`)) {
    let name = `uq_${col}`
    if (idx.some(i => i.name === name) && !drops.includes(name)) name = `uq_${col}_company`   // the name is taken by some other index
    parts.push(`ADD UNIQUE KEY \`${name}\` (company_id, \`${col}\`)`)
  }
  if (parts.length) await pool.query(`ALTER TABLE \`${table}\` ${parts.join(', ')}`)
}

async function addIndex(table, name, cols) {
  const [[r]] = await pool.query(
    'SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=?', [table, name])
  if (!r.n) await pool.query(`ALTER TABLE \`${table}\` ADD INDEX \`${name}\` (${cols})`)
}

export async function ensureBranches() {
  // 1) every company has a main branch, and every user a branch
  const [companies] = await pool.query('SELECT id FROM companies')
  for (const c of companies) await assignUsersWithoutBranch(c.id)

  // 2) records without a branch go to their company's main branch.
  //    Runs on every start: until all screens send a branch, new records may still arrive without one.
  for (const t of BRANCH_TABLES) {
    if (!await columnExists(t, 'branch_id') || !await columnExists(t, 'company_id')) continue
    await pool.query(
      `UPDATE \`${t}\` t JOIN branches b ON b.company_id=t.company_id AND b.is_main=1
       SET t.branch_id=b.id WHERE t.branch_id IS NULL`)
  }

  // 3) one-time steps
  await once('branch_indexes_v1', async () => {
    for (const t of BRANCH_TABLES) if (await columnExists(t, 'branch_id')) await addIndex(t, 'idx_branch', 'company_id, branch_id')
    if (await columnExists('customers', 'branch_id')) await addIndex('customers', 'idx_branch', 'company_id, branch_id')
  })
  await once('doc_numbers_unique_per_company_v1', async () => {
    await uniquePerCompany('invoices', 'invoice_number')
    await uniquePerCompany('applications', 'app_number')
    await uniquePerCompany('quotations', 'quote_number')
  })
  await once('plan_branch_limits_v1', async () => {
    // starting limits; Super Admin can change them per plan (NULL = unlimited)
    await pool.query("UPDATE plans SET max_branches=1 WHERE name='Starter' AND max_branches IS NULL")
    await pool.query("UPDATE plans SET max_branches=3 WHERE name='Professional' AND max_branches IS NULL")
  })
  await once('manager_all_branches_v1', async () => {
    // the built-in Manager role works across all branches, as Admin does
    const [rows] = await pool.query("SELECT id, permissions FROM roles WHERE is_system=1 AND name='Manager'")
    for (const r of rows) {
      let p = []; try { p = JSON.parse(r.permissions || '[]') } catch {}
      if (!p.includes('all_branches')) { p.push('all_branches'); await pool.query('UPDATE roles SET permissions=? WHERE id=?', [JSON.stringify(p), r.id]) }
    }
  })
}

// ─── Which branches a signed-in person may use ──────────────
async function hasAllBranches(userId) {
  const p = await permissionsFor(userId)
  return !!p && p.permissions.includes('all_branches')
}

// For the browser after sign-in: the branches to choose from and the company's branch settings
export async function branchSessionInfo(u) {
  if (!u || !u.company_id) return { branches: [], all_branches: u?.role === 'superadmin', default_branch_id: null, branch_config: null }
  await assignUsersWithoutBranch(u.company_id)
  const all = u.role === 'superadmin' || await hasAllBranches(u.id)
  let branches
  if (all) [branches] = await pool.query('SELECT id, name, code, is_main FROM branches WHERE company_id=? AND is_active=1 ORDER BY is_main DESC, name', [u.company_id])
  else branches = await userBranches(u.id)
  const [[d]] = await pool.query('SELECT default_branch_id FROM users WHERE id=?', [u.id])
  const def = branches.find(b => b.id === d?.default_branch_id) ? d.default_branch_id : (branches[0]?.id ?? null)
  return { branches, all_branches: all, default_branch_id: def, branch_config: await getBranchConfig(u.company_id) }
}

// Called for every /api/<company>/… request. The browser sends the branch it works in as X-Branch-Id
// (a branch id, or "all"). Sets req.auth.branchId (null = all branches) and req.auth.branchScope
// (the branch ids this person may see; null = every branch). Returns an error message, or null.
export async function applyBranchContext(req, cid) {
  const a = req.auth
  a.branchId = null; a.branchScope = null; a.allBranches = true; a.branchConfig = null
  if (!cid) return null
  a.branchConfig = await getBranchConfig(cid)
  const all = a.isSuper || await hasAllBranches(a.userId)
  if (!all) {
    a.allBranches = false
    a.branchScope = (await userBranches(a.userId)).map(b => b.id)
  }
  const raw = req.headers['x-branch-id']
  if (raw == null || raw === '') return null
  if (raw === 'all') return all ? null : 'You can only work in the branches you are assigned to'
  const id = Number(raw)
  if (!Number.isInteger(id)) return 'Unknown branch'
  const [[b]] = await pool.query('SELECT id FROM branches WHERE id=? AND company_id=? AND is_active=1', [id, cid])
  if (!b) return 'That branch is no longer available'
  if (!all && !a.branchScope.includes(id)) return 'You are not assigned to that branch'
  a.branchId = id
  return null
}

// A user's branches (from the Users screen). Empty list → the main branch.
export async function setUserBranches(userId, cid, ids, defaultId) {
  if (!cid) return
  const want = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger))]
  let valid = []
  if (want.length) [valid] = await pool.query('SELECT id FROM branches WHERE company_id=? AND is_active=1 AND id IN (?)', [cid, want])
  let keep = valid.map(r => r.id)
  if (!keep.length) keep = [await ensureMainBranch(cid)]
  await pool.query('DELETE FROM user_branches WHERE user_id=?', [userId])
  await pool.query('INSERT IGNORE INTO user_branches (user_id, branch_id) VALUES ?', [keep.map(b => [userId, b])])
  const def = keep.includes(Number(defaultId)) ? Number(defaultId) : keep[0]
  await pool.query('UPDATE users SET default_branch_id=? WHERE id=?', [def, userId])
}

// ─── Using the branch in queries ────────────────────────────
// The ids are checked integers (applyBranchContext), so they are written into the SQL directly.
const idList = ids => ids.map(Number).filter(Number.isInteger)

// Records that belong to one branch (sales, shifts, expenses…): " AND <col> IN (…)" for the branch being
// viewed, or for every branch the person may use; nothing when they see all branches.
export function bsql(req, col) {
  const a = req.auth || {}
  const ids = a.branchId ? [a.branchId] : a.branchScope
  if (!ids) return ''
  const clean = idList(ids)
  return clean.length ? ` AND ${col} IN (${clean.join(',')})` : ' AND 1=0'
}

// Customers (and their documents / renewals): only filtered when the company keeps customers per branch.
// A customer without a branch is shared and always visible.
export function cbsql(req, col) {
  const a = req.auth || {}
  if (!a.branchConfig || a.branchConfig.customers !== 'branch') return ''
  const ids = a.branchId ? [a.branchId] : a.branchScope
  if (!ids) return ''
  const clean = idList(ids)
  return clean.length ? ` AND (${col} IS NULL OR ${col} IN (${clean.join(',')}))` : ` AND ${col} IS NULL`
}

export class BranchNeeded extends Error {
  constructor() { super('Choose a branch in the top bar first: this is saved to one branch, and "All branches" is selected.'); this.status = 400; this.code = 'choose_branch' }
}

// The branch a new record is saved to: the branch being worked in; otherwise the person's usual branch
// (or their only one); otherwise the main branch. With strict, "All branches" in a company with several
// branches is refused (sales, shifts, money): the person must pick the branch it happened in.
export async function writeBranchId(req, cid, { strict = false } = {}) {
  const a = req.auth || {}
  if (a.branchId) return a.branchId
  const [active] = await pool.query('SELECT id, is_main FROM branches WHERE company_id=? AND is_active=1 ORDER BY is_main DESC, id', [cid])
  if (!active.length) return await ensureMainBranch(cid)
  if (active.length === 1) return active[0].id
  if (strict && req.headers['x-branch-id'] === 'all') throw new BranchNeeded()
  const allowed = a.branchScope ? active.filter(b => a.branchScope.includes(b.id)) : active
  if (a.userId) {
    const [[u]] = await pool.query('SELECT default_branch_id FROM users WHERE id=?', [a.userId])
    if (u && allowed.some(b => b.id === u.default_branch_id)) return u.default_branch_id
  }
  if (strict && allowed.length > 1) throw new BranchNeeded()
  return (allowed[0] || active[0]).id
}

// Send a BranchNeeded (or any error carrying .status) as JSON; anything else is re-thrown
export function sendBranchError(res, e) {
  if (e instanceof BranchNeeded) return res.status(400).json({ error: e.message, code: e.code })
  throw e
}

// ─── Who the seller is on a printed document ────────────────
// The company's details, with the branch's own name / address / phone / TRN in their place when the company has
// several branches, or when the branch has its own TRN. A company with one branch prints exactly as before.
export async function sellerIdentity(db, cid, branchId) {
  const [[co]] = await db.query('SELECT name, name_ar, address, emirate, phone, email, trn FROM companies WHERE id=?', [cid])
  const base = co ? { ...co, branch_name: null } : {}
  if (!branchId || !co) return base
  const [[b]] = await db.query(
    `SELECT b.*, (SELECT COUNT(*) FROM branches x WHERE x.company_id=b.company_id AND x.is_active=1) AS active_count
     FROM branches b WHERE b.id=? AND b.company_id=?`, [branchId, cid])
  if (!b || (b.active_count < 2 && !b.trn)) return base
  return {
    name: b.legal_name || co.name, name_ar: b.legal_name_ar || co.name_ar,
    address: b.address || co.address, emirate: b.emirate || co.emirate,
    phone: b.phone || co.phone, email: b.email || co.email, trn: b.trn || co.trn,
    branch_name: b.active_count > 1 ? b.name : null,
  }
}

// ─── Document numbers ───────────────────────────────────────
// One series for the company (INV-0001), or one per branch with the branch code in front (DXB-INV-0001)
// when the company numbers per branch, or when the branch has its own TRN (one unbroken series per TRN).
const DOCS = {
  invoice:     { table: 'invoices',     col: 'invoice_number', prefix: () => 'INV-',                          start: 101 },
  application: { table: 'applications', col: 'app_number',     prefix: () => 'APP-',                          start: 1 },
  quotation:   { table: 'quotations',   col: 'quote_number',   prefix: () => `QT-${new Date().getFullYear()}-`, start: 1 },
}

async function seriesFor(db, cid, branchId) {
  if (!branchId) return { seq: 0, code: '' }
  const [[b]] = await db.query('SELECT id, code, trn FROM branches WHERE id=? AND company_id=?', [branchId, cid])
  if (!b) return { seq: 0, code: '' }
  const cfg = await getBranchConfig(cid)
  return cfg.numbering === 'branch' || b.trn ? { seq: b.id, code: b.code + '-' } : { seq: 0, code: '' }
}

// The company's invoice number format (Settings → Sequences): prefix and how many digits, e.g. INV- + 4 → INV-0101
export const NUMBER_DEFAULTS = { invoice: { prefix: 'INV-', digits: 4 } }
export async function getNumberFormat(db, cid, type) {
  const def = NUMBER_DEFAULTS[type]
  if (!def) return null
  let cfg = {}
  try { const [[r]] = await (db || pool).query('SELECT number_config FROM companies WHERE id=?', [cid]); cfg = JSON.parse((r && r.number_config) || '{}') || {} } catch { cfg = {} }
  const c = cfg[type] || {}
  const prefix = typeof c.prefix === 'string' && /^[A-Za-z0-9\-\/]{0,12}$/.test(c.prefix) ? c.prefix : def.prefix
  const digits = Number.isInteger(c.digits) && c.digits >= 1 && c.digits <= 8 ? c.digits : def.digits
  return { prefix, digits }
}

// Next free number. Pass the transaction's connection so the series stays locked until the record is saved
// (no gaps, no duplicates); without one, a short transaction of its own is used.
export async function nextDocNumber(db, cid, branchId, type) {
  const d = DOCS[type]
  const own = !db || db === pool
  const conn = own ? await pool.getConnection() : db
  try {
    if (own) await conn.beginTransaction()
    const { seq, code } = await seriesFor(conn, cid, branchId)
    const fmt = await getNumberFormat(conn, cid, type)
    const base = fmt ? fmt.prefix : d.prefix(), digits = fmt ? fmt.digits : 4
    const prefix = code + base
    const key = type + ':' + base                          // a new quotation year (or a new invoice prefix) starts a new series
    let [[row]] = await conn.query('SELECT next_no FROM doc_sequences WHERE company_id=? AND branch_id=? AND doc_type=? FOR UPDATE', [cid, seq, key])
    if (!row) {
      // carry on from the highest number already used in this series
      const re = '^' + prefix.replace(/[-]/g, '\\-') + '[0-9]+$'
      const [[m]] = await conn.query(
        `SELECT COALESCE(MAX(CAST(SUBSTRING(\`${d.col}\`, ?) AS UNSIGNED)), 0) AS n FROM \`${d.table}\` WHERE company_id=? AND \`${d.col}\` REGEXP ?`,
        [prefix.length + 1, cid, re])
      await conn.query('INSERT IGNORE INTO doc_sequences (company_id, branch_id, doc_type, next_no) VALUES (?,?,?,?)', [cid, seq, key, Math.max(Number(m.n) + 1, seq ? 1 : d.start)])   // a branch's own series starts at 0001
      ;[[row]] = await conn.query('SELECT next_no FROM doc_sequences WHERE company_id=? AND branch_id=? AND doc_type=? FOR UPDATE', [cid, seq, key])
    }
    let n = Number(row.next_no), number
    for (let i = 0; i < 1000; i++, n++) {                  // skip numbers already taken (e.g. typed in by hand earlier)
      number = prefix + String(n).padStart(digits, '0')
      const [[dup]] = await conn.query(`SELECT id FROM \`${d.table}\` WHERE company_id=? AND \`${d.col}\`=?`, [cid, number])
      if (!dup) break
    }
    await conn.query('UPDATE doc_sequences SET next_no=? WHERE company_id=? AND branch_id=? AND doc_type=?', [n + 1, cid, seq, key])
    if (own) await conn.commit()
    return number
  } catch (e) { if (own) await conn.rollback(); throw e }
  finally { if (own) conn.release() }
}

// ─── Branch screens ─────────────────────────────────────────
const BRANCH_FIELDS = ['name', 'name_ar', 'code', 'address', 'phone', 'email', 'emirate', 'trade_license', 'trn', 'legal_name', 'legal_name_ar']
const MAXLEN = { name: 150, name_ar: 150, code: 10, address: 255, phone: 30, email: 150, emirate: 50, trade_license: 50, trn: 15, legal_name: 150, legal_name_ar: 150 }

function cleanBranch(body) {
  const out = {}
  for (const k of BRANCH_FIELDS) {
    if (body[k] === undefined) continue
    let v = body[k] == null ? '' : String(body[k]).trim().slice(0, MAXLEN[k])
    if (k === 'code') v = v.toUpperCase().replace(/[^A-Z0-9]/g, '')
    out[k] = v || null
  }
  return out
}

async function canManageBranches(req, res) {
  if (req.auth?.isSuper) return true
  const p = await permissionsFor(req.auth?.userId)
  if (p && p.permissions.includes('branches_manage')) return true
  res.status(403).json({ error: 'Only an Admin can manage branches' })
  return false
}

const limitMessage = limit => `Your plan allows ${limit} active branch${limit === 1 ? '' : 'es'}. Contact support to upgrade.`

export function registerBranches(app) {
  app.get('/api/:cid/branches', async (req, res) => {
    const [rows] = await pool.query(
      `SELECT b.*, (SELECT COUNT(*) FROM user_branches ub JOIN users u ON u.id=ub.user_id WHERE ub.branch_id=b.id AND u.is_active=1) AS users
       FROM branches b WHERE b.company_id=? ORDER BY b.is_main DESC, b.is_active DESC, b.name`, [req.params.cid])
    res.json({ branches: rows, usage: await branchUsage(req.params.cid), config: await getBranchConfig(req.params.cid) })
  })

  app.post('/api/:cid/branches', async (req, res) => {
    if (!await canManageBranches(req, res)) return
    const cid = Number(req.params.cid)
    const b = cleanBranch(req.body || {})
    if (!b.name) return res.status(400).json({ error: 'Give the branch a name' })
    if (!b.code || b.code.length < 2) return res.status(400).json({ error: 'Give the branch a short code of 2–10 letters or numbers, e.g. DXB' })
    if (b.trn && !/^\d{15}$/.test(b.trn)) return res.status(400).json({ error: 'A TRN has 15 digits' })
    const { active, limit } = await branchUsage(cid)
    if (limit != null && active >= limit) return res.status(409).json({ error: limitMessage(limit), code: 'limit' })
    try {
      const cols = Object.keys(b)
      const [r] = await pool.query(`INSERT INTO branches (company_id, ${cols.join(',')}, is_main, is_active) VALUES (?, ${cols.map(() => '?').join(',')}, 0, 1)`,
        [cid, ...cols.map(k => b[k])])
      const [[row]] = await pool.query('SELECT * FROM branches WHERE id=?', [r.insertId])
      res.status(201).json(row)
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: `Another branch already uses the code ${b.code}` })
      throw e
    }
  })

  app.patch('/api/:cid/branches/:id', async (req, res) => {
    if (!await canManageBranches(req, res)) return
    const cid = Number(req.params.cid)
    const [[cur]] = await pool.query('SELECT * FROM branches WHERE id=? AND company_id=?', [req.params.id, cid])
    if (!cur) return res.status(404).json({ error: 'Branch not found' })
    const upd = cleanBranch(req.body || {})
    if ('name' in upd && !upd.name) return res.status(400).json({ error: 'Give the branch a name' })
    if ('code' in upd && (!upd.code || upd.code.length < 2)) return res.status(400).json({ error: 'Give the branch a short code of 2–10 letters or numbers' })
    if (upd.trn && !/^\d{15}$/.test(upd.trn)) return res.status(400).json({ error: 'A TRN has 15 digits' })
    const body = req.body || {}
    if (body.is_active !== undefined) {
      const on = body.is_active ? 1 : 0
      if (!on && cur.is_main) return res.status(400).json({ error: 'The main branch cannot be deactivated. Make another branch the main one first.' })
      if (on && !cur.is_active) {
        const { active, limit } = await branchUsage(cid)
        if (limit != null && active >= limit) return res.status(409).json({ error: limitMessage(limit), code: 'limit' })
      }
      upd.is_active = on
    }
    const makeMain = body.is_main === true || body.is_main === 1
    if (makeMain && !(upd.is_active ?? cur.is_active)) return res.status(400).json({ error: 'Only an active branch can be the main branch' })
    if (!Object.keys(upd).length && !makeMain) return res.status(400).json({ error: 'Nothing to change' })
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      if (Object.keys(upd).length)
        await conn.query(`UPDATE branches SET ${Object.keys(upd).map(k => '`' + k + '`=?').join(',')} WHERE id=?`, [...Object.values(upd), cur.id])
      if (makeMain && !cur.is_main) {
        await conn.query('UPDATE branches SET is_main=0 WHERE company_id=?', [cid])
        await conn.query('UPDATE branches SET is_main=1 WHERE id=?', [cur.id])
      }
      if (upd.is_active === 0) {
        // people who only worked in this branch move to the main branch
        const [[main]] = await conn.query('SELECT id FROM branches WHERE company_id=? AND is_main=1', [cid])
        await conn.query('DELETE FROM user_branches WHERE branch_id=?', [cur.id])
        if (main) {
          await conn.query(`INSERT IGNORE INTO user_branches (user_id, branch_id)
            SELECT u.id, ? FROM users u WHERE u.company_id=? AND NOT EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id=u.id)`, [main.id, cid])
          await conn.query('UPDATE users SET default_branch_id=? WHERE company_id=? AND default_branch_id=?', [main.id, cid, cur.id])
        }
      }
      await conn.commit()
    } catch (e) {
      await conn.rollback()
      if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: `Another branch already uses the code ${upd.code}` })
      throw e
    } finally { conn.release() }
    const [[row]] = await pool.query('SELECT * FROM branches WHERE id=?', [cur.id])
    res.json(row)
  })

  // Branches side by side (dashboard, "All branches" view): only the branches this person may see
  app.get('/api/:cid/branches/summary', async (req, res) => {
    const a = req.auth
    const scope = a.branchScope ? ` AND b.id IN (${a.branchScope.map(Number).filter(Number.isInteger).join(',') || 0})` : ''
    const uae = 'DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 4 HOUR))'
    const month = `i.issue_date >= DATE_FORMAT(${uae}, '%Y-%m-01') AND i.issue_date <= ${uae}`
    const [rows] = await pool.query(
      `SELECT b.id, b.name, b.code, b.is_main,
         (SELECT COALESCE(SUM(i.total),0) FROM invoices i WHERE i.company_id=b.company_id AND i.branch_id=b.id AND i.status='posted' AND i.issue_date=${uae}) AS today,
         (SELECT COUNT(*) FROM invoices i WHERE i.company_id=b.company_id AND i.branch_id=b.id AND i.status='posted' AND i.issue_date=${uae}) AS today_invoices,
         (SELECT COALESCE(SUM(i.total),0) FROM invoices i WHERE i.company_id=b.company_id AND i.branch_id=b.id AND i.status='posted' AND ${month}) AS month_sales,
         (SELECT COUNT(*) FROM invoices i WHERE i.company_id=b.company_id AND i.branch_id=b.id AND i.status='posted' AND ${month}) AS month_invoices,
         (SELECT COALESCE(SUM(e.amount),0) FROM expenses e WHERE e.company_id=b.company_id AND e.branch_id=b.id
            AND e.expense_date >= DATE_FORMAT(${uae}, '%Y-%m-01') AND e.expense_date <= ${uae}) AS month_expenses,
         (SELECT COUNT(*) FROM shifts s WHERE s.company_id=b.company_id AND s.branch_id=b.id AND s.status='open') AS open_shifts,
         (SELECT COUNT(*) FROM applications ap WHERE ap.company_id=b.company_id AND ap.branch_id=b.id AND ap.status NOT IN ('completed','rejected')) AS pending_apps
       FROM branches b WHERE b.company_id=? AND b.is_active=1${scope} ORDER BY b.is_main DESC, b.name`, [req.params.cid])
    const num = v => Math.round(Number(v || 0) * 100) / 100
    const out = rows.map(r => ({ id: r.id, name: r.name, code: r.code, is_main: !!r.is_main, today: num(r.today), today_invoices: r.today_invoices,
      month_sales: num(r.month_sales), month_invoices: r.month_invoices, month_expenses: num(r.month_expenses), open_shifts: r.open_shifts, pending_apps: r.pending_apps }))
    const sum = k => num(out.reduce((s, r) => s + Number(r[k]), 0))
    res.json({ branches: out, totals: { today: sum('today'), today_invoices: sum('today_invoices'), month_sales: sum('month_sales'), month_invoices: sum('month_invoices'),
      month_expenses: sum('month_expenses'), open_shifts: sum('open_shifts'), pending_apps: sum('pending_apps') } })
  })

  // shared-or-per-branch switches
  app.put('/api/:cid/branch-config', async (req, res) => {
    if (!await canManageBranches(req, res)) return
    const cfg = parseBranchConfig({ ...(await getBranchConfig(req.params.cid)), ...(req.body || {}) })
    await pool.query('UPDATE companies SET branch_config=? WHERE id=?', [JSON.stringify(cfg), req.params.cid])
    res.json(cfg)
  })
}
