// Branches: a company (client) can run several centres.
// This file brings existing data into the branch model at startup and holds the shared helpers.
//  - every company gets a "Main Branch"; records without a branch are put in it
//  - every user without a branch is assigned to their company's main branch
//  - customers stay shared (branch_id NULL) unless the company switches customers to per-branch
//  - document numbers become unique per company instead of across all companies
// Nothing is deleted. Steps that must only happen once are recorded in app_migrations.
import pool from './db.js'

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

export function registerBranches(app) {
  // the company's branches (management screens come in the next step)
  app.get('/api/:cid/branches', async (req, res) => {
    const [rows] = await pool.query(
      `SELECT b.*, (SELECT COUNT(*) FROM user_branches ub WHERE ub.branch_id=b.id) AS users
       FROM branches b WHERE b.company_id=? ORDER BY b.is_main DESC, b.is_active DESC, b.name`, [req.params.cid])
    res.json({ branches: rows, usage: await branchUsage(req.params.cid), config: await getBranchConfig(req.params.cid) })
  })
}
