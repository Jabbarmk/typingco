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
  numbering: 'shared',        // shared | branch  (a branch with its own TRN always numbers on its own)
  number_with_branch_code: false,   // INV-0001  or  DXB-INV-0001
}

export function parseBranchConfig(raw) {
  let c = {}
  try { c = typeof raw === 'string' ? JSON.parse(raw) : (raw || {}) } catch {}
  const out = { ...BRANCH_CONFIG_DEFAULTS }
  for (const k of ['customers', 'pricing', 'numbering']) if (c[k] === 'branch' || c[k] === 'shared') out[k] = c[k]
  if (typeof c.number_with_branch_code === 'boolean') out.number_with_branch_code = c.number_with_branch_code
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

// A document-number column that is UNIQUE on its own (across all companies) becomes UNIQUE per company
async function uniquePerCompany(table, col) {
  const [idx] = await pool.query(
    `SELECT INDEX_NAME AS name, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
     FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND NON_UNIQUE=0 AND INDEX_NAME<>'PRIMARY'
     GROUP BY INDEX_NAME`, [table])
  if (!idx.some(i => i.cols === `company_id,${col}`))
    await pool.query(`ALTER TABLE \`${table}\` ADD UNIQUE KEY \`uq_${col}\` (company_id, \`${col}\`)`)
  for (const i of idx.filter(i => i.cols === col))
    await pool.query(`ALTER TABLE \`${table}\` DROP INDEX \`${i.name}\``)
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
  a.branchId = null; a.branchScope = null; a.allBranches = true
  if (!cid) return null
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

  // shared-or-per-branch switches
  app.put('/api/:cid/branch-config', async (req, res) => {
    if (!await canManageBranches(req, res)) return
    const cfg = parseBranchConfig({ ...(await getBranchConfig(req.params.cid)), ...(req.body || {}) })
    await pool.query('UPDATE companies SET branch_config=? WHERE id=?', [JSON.stringify(cfg), req.params.cid])
    res.json(cfg)
  })
}
