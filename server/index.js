import express from 'express'
import cors from 'cors'
import dotenv from 'dotenv'
import bcrypt from 'bcryptjs'
import pool from './db.js'
import { repairSchema } from './schema-repair.js'
import { registerInvoiceSettings, ensureInvoiceSettingsSchema } from './invoice-settings.js'
import { registerOps } from './ops.js'
import { registerQuotes, sendMail } from './quotes.js'
import { syncIdDocument, syncIdDocuments, syncLegacyId, syncCustomerFromDoc, cleanDate, cleanNumber } from './ids.js'
import { profileUpdates, setEmployer, employmentHistory, PERSON_ID_FIELDS, COMPANY_ID_FIELDS } from './customer-core.js'
import { migrateCustomers } from './customer-migrate.js'
import { registerRoles, resolveRole, lastAdminGuard } from './roles.js'
import { authMiddleware, issueToken, setSessionCookie, clearSessionCookie, profileOf, loadSessionUser, hasPerm } from './auth.js'
import { ensureBranches, registerBranches, assignUsersWithoutBranch, branchSessionInfo, setUserBranches,
  bsql, cbsql, writeBranchId, sendBranchError, nextDocNumber, sellerIdentity, getNumberFormat } from './branches.js'
import { registerAccounting, ensureAccountingSchema, syncInvoiceJournal, syncExpenseJournal, removeExpenseJournal, syncOpeningJournal } from './accounting.js'
import { registerCompanies } from './companies.js'

dotenv.config()

const app = express()
app.use(cors())
app.use(express.json({ limit: '3mb' }))   // logos are sent as data URLs
app.use(authMiddleware)                    // every /api route (except login/health) needs a signed-in session
try { await repairSchema() } catch (e) { console.error('schema-repair failed:', e.message) }
try { await migrateCustomers() } catch (e) { console.error('customer-migrate failed:', e.message) }
await ensureAccountingSchema()
await ensureInvoiceSettingsSchema()
try { await ensureBranches() } catch (e) { console.error('branches setup failed:', e.message) }
registerAccounting(app)
registerInvoiceSettings(app)
registerOps(app)
registerQuotes(app)
registerRoles(app)
registerBranches(app)
registerCompanies(app)

// ─── AUTH ──────────────────────────────────────────────────
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' })
  const [[user]] = await pool.query(
    `SELECT u.id,u.name,u.email,u.password,u.role,u.is_active,u.company_id,u.session_version,
            c.name AS company_name, c.status AS company_status
     FROM users u LEFT JOIN companies c ON u.company_id=c.id
     WHERE u.email=?`, [email])
  if (!user) return res.status(401).json({ error: 'Invalid email or password' })
  if (!user.is_active) return res.status(403).json({ error: 'Account is inactive' })
  const ok = await bcrypt.compare(password, user.password)
  if (!ok) return res.status(401).json({ error: 'Invalid email or password' })
  if (user.company_id && user.company_status === 'suspended')
    return res.status(403).json({ error: 'Company account is suspended — contact support' })
  // Update last_login
  await pool.query('UPDATE users SET last_login=NOW() WHERE id=?', [user.id])
  setSessionCookie(req, res, issueToken(user))
  res.json({ ...profileOf(user), ...await branchSessionInfo(user) })
})

app.post('/api/auth/logout', (req, res) => { clearSessionCookie(req, res); res.json({ ok: true }) })

// who is signed in (the browser checks this on load; an old or expired session gets 401 → login page)
app.get('/api/auth/me', async (req, res) => {
  const u = await loadSessionUser(req.auth.userId)
  res.json({ ...profileOf(u), ...await branchSessionInfo(u) })
})

// ─── Health ────────────────────────────────────────────────
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1')
    res.json({ ok: true, db: 'typingo_erp', time: new Date().toISOString() })
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message })
  }
})

// ─── SUPER ADMIN DASHBOARD ─────────────────────────────────
app.get('/api/admin/stats', async (req, res) => {
  const [[companies]]   = await pool.query('SELECT COUNT(*) AS total FROM companies')
  const [[active]]      = await pool.query("SELECT COUNT(*) AS total FROM companies WHERE status='active'")
  const [[trial]]       = await pool.query("SELECT COUNT(*) AS total FROM companies WHERE status='trial'")
  const [[suspended]]   = await pool.query("SELECT COUNT(*) AS total FROM companies WHERE status='suspended'")
  const [[revenue]]     = await pool.query(`
    SELECT COALESCE(SUM(p.price_monthly),0) AS mrr
    FROM companies c JOIN plans p ON c.plan_id=p.id WHERE c.status='active'`)
  res.json({
    totalCompanies: companies.total,
    active: active.total,
    trial: trial.total,
    suspended: suspended.total,
    mrr: parseFloat(revenue.mrr),
  })
})

// ─── COMPANIES ─────────────────────────────────────────────
app.get('/api/companies', async (req, res) => {
  const [rows] = await pool.query(`
    SELECT c.*, p.name AS plan_name, p.price_monthly, p.max_users AS plan_max_users, p.max_branches AS plan_max_branches,
           (SELECT COUNT(*) FROM branches b WHERE b.company_id=c.id AND b.is_active=1) AS branch_count,
           (SELECT COUNT(*) FROM users u WHERE u.company_id=c.id) AS user_count
    FROM companies c LEFT JOIN plans p ON c.plan_id=p.id
    ORDER BY c.created_at DESC`)
  res.json(rows)
})

app.post('/api/companies', async (req, res) => {
  const { name, name_ar, trn, cr_number, email, phone, address, emirate, plan_id, status, trial_ends_at, admin } = req.body
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Company name is required' })
  // the company's first login (its administrator) is created with it; check it can be before creating anything
  const adm = admin && admin.email ? { name: String(admin.name || '').trim() || 'Administrator', email: String(admin.email).trim().toLowerCase(),
    password: String(admin.password || ''), phone: admin.phone || null } : null
  if (adm) {
    if (!/^[^\s@]+@[^\s@]+$/.test(adm.email)) return res.status(400).json({ error: 'Admin email is not valid' })
    if (adm.password.length < 6) return res.status(400).json({ error: 'Admin password must be at least 6 characters' })
    const [[taken]] = await pool.query('SELECT id FROM users WHERE email=?', [adm.email])
    if (taken) return res.status(409).json({ error: `A user with the email ${adm.email} already exists` })
  }
  const [r] = await pool.query(
    `INSERT INTO companies (name,name_ar,trn,cr_number,email,phone,address,emirate,plan_id,status,trial_ends_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [name, name_ar||null, trn||null, cr_number||null, email, phone||null, address||null, emirate||'Dubai', plan_id||null, status||'trial', trial_ends_at||null]
  )
  const newCid = r.insertId
  // Seed default services for the new company
  const DEFAULT_SERVICES = [
    // Typing & Documents
    ['Typing Service',           'typing',   10.00, 'S', '📝'],
    ['Arabic Typing',            'typing',   15.00, 'S', '📝'],
    ['Translation (English)',    'typing',   50.00, 'S', '🌐'],
    ['Translation (Arabic)',     'typing',   50.00, 'S', '🌐'],
    ['CV / Resume Writing',      'typing',   75.00, 'S', '📄'],
    ['NOC Letter',               'typing',   30.00, 'S', '📄'],
    ['Experience Letter',        'typing',   30.00, 'S', '📄'],
    // Visa & EID
    ['Visa Application',         'visa',    150.00, 'S', '🛂'],
    ['Visa Renewal',             'visa',    120.00, 'S', '🛂'],
    ['Visa Cancellation',        'visa',     80.00, 'S', '🛂'],
    ['Emirates ID New',          'visa',    100.00, 'S', '🪪'],
    ['Emirates ID Renewal',      'visa',     80.00, 'S', '🪪'],
    ['Emirates ID Replacement',  'visa',     60.00, 'S', '🪪'],
    ['Medical Fitness Test',     'visa',    270.00, 'S', '🏥'],
    // Print & Scan
    ['A4 Print (B&W)',           'print',     1.00, 'S', '🖨️'],
    ['A4 Print (Colour)',        'print',     3.00, 'S', '🖨️'],
    ['A3 Print',                 'print',     5.00, 'S', '🖨️'],
    ['Lamination (A4)',          'print',    10.00, 'S', '🗂️'],
    ['Scanning (per page)',      'print',     2.00, 'S', '🖨️'],
    ['Photocopy',                'print',     0.50, 'S', '📋'],
    // Government Services
    ['MOL / MOHRE Application',  'govt',    200.00, 'S', '🏛️'],
    ['Trade Licence Renewal',    'govt',    500.00, 'S', '🏛️'],
    ['PRO Service',              'govt',    300.00, 'S', '🏛️'],
    ['Attestation Service',      'govt',    150.00, 'S', '🏛️'],
    // Other
    ['Courier Service',          'other',    50.00, 'S', '📦'],
    ['Notary Service',           'other',   200.00, 'S', '⚖️'],
  ]
  if (DEFAULT_SERVICES.length) {
    const placeholders = DEFAULT_SERVICES.map(() => '(?,?,?,?,?,?,?)').join(',')
    const values = DEFAULT_SERVICES.flatMap(([name, cat, price, vat, icon]) =>
      [newCid, name, cat, price, vat, 1, icon])
    await pool.query(
      `INSERT INTO services (company_id,name,category,unit_price,vat_category,is_active,icon) VALUES ${placeholders}`,
      values)
  }
  await assignUsersWithoutBranch(newCid)              // every company starts with a Main Branch
  const [[company]] = await pool.query('SELECT * FROM companies WHERE id=?', [newCid])
  if (adm) {
    const hash = await bcrypt.hash(adm.password, 10)
    const [u] = await pool.query('INSERT INTO users (name,email,password,role,company_id,is_active,phone) VALUES (?,?,?,?,?,1,?)',
      [adm.name, adm.email, hash, 'admin', newCid, adm.phone])
    company.admin = { id: u.insertId, name: adm.name, email: adm.email }
    await assignUsersWithoutBranch(newCid)            // the admin works in the new Main Branch
    if (admin.welcome) {
      const login = admin.login_url || ''
      company.welcome = await sendMail({ to: adm.email, fromName: name, subject: `Your ${name} account is ready`,
        text: [`Hello ${adm.name},`, '', `An account has been created for ${name}.`, '', login ? `Sign in at: ${login}` : null,
          `Email: ${adm.email}`, `Temporary password: ${adm.password}`, '', 'Please change your password after you sign in.'].filter(x => x !== null).join('\n') })
    }
  }
  res.status(201).json(company)
})

app.get('/api/companies/:id', async (req, res) => {
  const [[row]] = await pool.query(
    'SELECT c.*, p.name AS plan_name FROM companies c LEFT JOIN plans p ON c.plan_id=p.id WHERE c.id=?',
    [req.params.id])
  if (!row) return res.status(404).json({ error: 'Not found' })
  res.json(row)
})

// Company profile. Staff (with the settings permission) edit their own company's details;
// plan, status and trial dates are Super Admin only. Only known columns are written.
const COMPANY_PROFILE_COLS = ['name', 'name_ar', 'trn', 'cr_number', 'email', 'phone', 'address', 'emirate', 'country_code', 'logo_url']
const COMPANY_ADMIN_COLS   = ['plan_id', 'status', 'trial_ends_at', 'max_branches']
app.patch('/api/companies/:id', async (req, res) => {
  if (!req.auth.isSuper && !await hasPerm(req, 'settings')) return res.status(403).json({ error: 'Not allowed' })
  const allowed = req.auth.isSuper ? [...COMPANY_PROFILE_COLS, ...COMPANY_ADMIN_COLS] : COMPANY_PROFILE_COLS
  const upd = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)))
  if ('max_branches' in upd) {
    const n = upd.max_branches === '' || upd.max_branches == null ? null : parseInt(upd.max_branches)
    if (n !== null && !(n >= 1)) return res.status(400).json({ error: 'Branch limit must be 1 or more, or empty for the plan limit' })
    upd.max_branches = n
  }
  if (!Object.keys(upd).length) return res.status(400).json({ error: 'Nothing to update' })
  const fields = Object.keys(upd).map(k => `\`${k}\`=?`).join(',')
  await pool.query(`UPDATE companies SET ${fields} WHERE id=?`, [...Object.values(upd), req.params.id])
  const [[row]] = await pool.query('SELECT * FROM companies WHERE id=?', [req.params.id])
  res.json(row)
})

// ─── DELETE COMPANY (Super Admin) ──────────────────────────
// What a company holds — shown before deleting
app.get('/api/companies/:id/usage', async (req, res) => {
  const id = req.params.id
  const cnt = async (sql) => (await pool.query(sql, [id]))[0][0].n
  const [[co]] = await pool.query('SELECT id, name FROM companies WHERE id=?', [id])
  if (!co) return res.status(404).json({ error: 'Company not found' })
  res.json({
    id: co.id, name: co.name,
    users:        await cnt('SELECT COUNT(*) n FROM users WHERE company_id=?'),
    customers:    await cnt('SELECT COUNT(*) n FROM customers WHERE company_id=?'),
    invoices:     await cnt('SELECT COUNT(*) n FROM invoices WHERE company_id=?'),
    applications: await cnt('SELECT COUNT(*) n FROM applications WHERE company_id=?'),
    quotations:   await cnt('SELECT COUNT(*) n FROM quotations WHERE company_id=?'),
    journal_entries: await cnt('SELECT COUNT(*) n FROM journal_entries WHERE company_id=?'),
    expenses:     await cnt('SELECT COUNT(*) n FROM expenses WHERE company_id=?'),
  })
})

// Permanently deletes the company and everything under it, in one transaction.
// The caller must send the exact company name as confirmation.
app.delete('/api/companies/:id', async (req, res) => {
  const id = parseInt(req.params.id)
  const [[co]] = await pool.query('SELECT id, name FROM companies WHERE id=?', [id])
  if (!co) return res.status(404).json({ error: 'Company not found' })
  if (!req.body || String(req.body.confirm_name || '').trim() !== co.name.trim())
    return res.status(400).json({ error: 'Type the exact company name to confirm deletion' })
  const [[sa]] = await pool.query("SELECT COUNT(*) n FROM users WHERE company_id=? AND role='superadmin'", [id])
  if (sa.n) return res.status(409).json({ error: 'This company contains a Super Admin user and cannot be deleted' })

  const conn = await pool.getConnection()
  const removed = {}
  const q = async (label, sql) => { const [r] = await conn.query(sql, [id]); removed[label] = r.affectedRows }
  try {
    await conn.beginTransaction()
    await q('application_history', 'DELETE ah FROM application_history ah JOIN applications a ON a.id=ah.application_id WHERE a.company_id=?')
    await q('documents',           'DELETE FROM documents WHERE company_id=?')
    await q('einvoice_logs',       'DELETE FROM einvoice_logs WHERE company_id=?')
    await q('einvoice_queue',      'DELETE FROM einvoice_queue WHERE company_id=?')
    await q('einvoice_settings',   'DELETE FROM einvoice_settings WHERE company_id=?')
    await q('invoice_settings',    'DELETE FROM invoice_settings WHERE company_id=?')
    await q('invoices',            'DELETE FROM invoices WHERE company_id=?')            // invoice_lines cascade
    await q('journal_entries',     'DELETE FROM journal_entries WHERE company_id=?')     // journal_lines cascade
    await q('cash_vouchers',       'DELETE FROM cash_vouchers WHERE company_id=?')
    await q('expenses',            'DELETE FROM expenses WHERE company_id=?')
    await q('chart_of_accounts',   'DELETE FROM chart_of_accounts WHERE company_id=?')
    await q('vat_periods',         'DELETE FROM vat_periods WHERE company_id=?')
    await q('quotation_lines',     'DELETE ql FROM quotation_lines ql JOIN quotations qt ON qt.id=ql.quotation_id WHERE qt.company_id=?')
    await q('quotations',          'DELETE FROM quotations WHERE company_id=?')
    await q('leads',               'DELETE FROM leads WHERE company_id=?')
    await q('applications',        'DELETE FROM applications WHERE company_id=?')
    await q('customer_payments',   'DELETE FROM customer_payments WHERE company_id=?')
    await q('customer_staff',      'DELETE FROM customer_staff WHERE company_id=?')
    await q('customers',           'DELETE FROM customers WHERE company_id=?')
    await q('service_branch_prices','DELETE p FROM service_branch_prices p JOIN services s ON s.id=p.service_id WHERE s.company_id=?')
    await q('services',            'DELETE FROM services WHERE company_id=?')
    await q('subscription_payments','DELETE FROM subscription_payments WHERE company_id=?')
    await q('subscriptions',       'DELETE FROM subscriptions WHERE company_id=?')
    { const [r] = await conn.query('DELETE FROM audit_logs WHERE company_id=? OR user_id IN (SELECT id FROM users WHERE company_id=?)', [id, id]); removed.audit_logs = r.affectedRows }
    await q('user_branches',       'DELETE ub FROM user_branches ub JOIN users u ON u.id=ub.user_id WHERE u.company_id=?')
    await q('users',               'DELETE FROM users WHERE company_id=?')
    await q('doc_sequences',       'DELETE FROM doc_sequences WHERE company_id=?')
    await q('branches',            'DELETE FROM branches WHERE company_id=?')
    await q('companies',           'DELETE FROM companies WHERE id=?')
    await conn.commit()
    res.json({ ok: true, deleted: co.name, removed })
  } catch (e) {
    await conn.rollback()
    res.status(500).json({ error: 'Delete failed and was rolled back: ' + e.message })
  } finally { conn.release() }
})

// ─── PLANS ─────────────────────────────────────────────────
app.get('/api/plans', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT p.*, (SELECT COUNT(*) FROM companies c WHERE c.plan_id=p.id) AS company_count
     FROM plans p ${req.query.all ? '' : 'WHERE p.is_active=1'} ORDER BY p.price_monthly`)
  res.json(rows)
})

// Plan fields Super Admin can set. max_branches: null = unlimited.
function cleanPlan(b, partial) {
  const out = {}
  if (b.name !== undefined) { out.name = String(b.name || '').trim().slice(0, 50); if (!out.name) return { error: 'Give the plan a name' } }
  else if (!partial) return { error: 'Give the plan a name' }
  for (const k of ['price_monthly', 'price_annual']) if (b[k] !== undefined) {
    const n = parseFloat(b[k]); if (!(n >= 0)) return { error: 'Prices must be 0 or more' }; out[k] = Math.round(n * 100) / 100
  }
  if (!partial && (out.price_monthly === undefined || out.price_annual === undefined)) return { error: 'Monthly and annual prices are required' }
  if (b.max_users !== undefined) { const n = parseInt(b.max_users); if (!(n >= 1)) return { error: 'Max users must be 1 or more' }; out.max_users = n }
  if (b.max_branches !== undefined) {
    const n = b.max_branches === '' || b.max_branches == null ? null : parseInt(b.max_branches)
    if (n !== null && !(n >= 1)) return { error: 'Max branches must be 1 or more, or unlimited' }
    out.max_branches = n
  }
  if (b.features !== undefined) out.features = JSON.stringify((Array.isArray(b.features) ? b.features : String(b.features || '').split('\n'))
    .map(f => String(f).trim()).filter(Boolean).slice(0, 30))
  if (b.is_active !== undefined) out.is_active = b.is_active ? 1 : 0
  return { plan: out }
}

app.post('/api/plans', async (req, res) => {
  const { plan, error } = cleanPlan(req.body || {}, false)
  if (error) return res.status(400).json({ error })
  const cols = Object.keys(plan)
  const [r] = await pool.query(`INSERT INTO plans (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map(k => plan[k]))
  const [[row]] = await pool.query('SELECT * FROM plans WHERE id=?', [r.insertId])
  res.status(201).json(row)
})

app.patch('/api/plans/:id', async (req, res) => {
  const { plan, error } = cleanPlan(req.body || {}, true)
  if (error) return res.status(400).json({ error })
  if (!Object.keys(plan).length) return res.status(400).json({ error: 'Nothing to update' })
  await pool.query(`UPDATE plans SET ${Object.keys(plan).map(k => k + '=?').join(',')} WHERE id=?`, [...Object.values(plan), req.params.id])
  const [[row]] = await pool.query('SELECT * FROM plans WHERE id=?', [req.params.id])
  if (!row) return res.status(404).json({ error: 'Plan not found' })
  res.json(row)
})

// ─── SUBSCRIPTIONS ─────────────────────────────────────────
app.get('/api/subscriptions', async (req, res) => {
  const [rows] = await pool.query(`
    SELECT s.*, c.name AS company_name, p.name AS plan_name
    FROM subscriptions s
    JOIN companies c ON s.company_id=c.id
    JOIN plans p ON s.plan_id=p.id
    ORDER BY s.created_at DESC`)
  res.json(rows)
})

app.post('/api/subscriptions', async (req, res) => {
  const { company_id, plan_id, billing_cycle, amount, starts_at, ends_at } = req.body
  const [r] = await pool.query(
    'INSERT INTO subscriptions (company_id,plan_id,billing_cycle,amount,status,starts_at,ends_at) VALUES (?,?,?,?,\'active\',?,?)',
    [company_id, plan_id, billing_cycle||'monthly', amount, starts_at, ends_at||null])
  res.status(201).json({ id: r.insertId })
})

// ─── USERS ─────────────────────────────────────────────────
const USER_SELECT = `SELECT u.id,u.name,u.email,u.role,u.role_id,r.name AS role_name,u.is_active,u.last_login,u.created_at,
  u.company_id,u.phone,u.department,u.job_title,u.commission_rate,c.name AS company_name,u.default_branch_id,
  (SELECT GROUP_CONCAT(ub.branch_id ORDER BY ub.branch_id) FROM user_branches ub WHERE ub.user_id=u.id) AS branch_ids
  FROM users u LEFT JOIN companies c ON u.company_id=c.id LEFT JOIN roles r ON r.id=u.role_id`

// Staff only ever see and manage users of their own company; only Super Admin can make Super Admins.
const ownCompany = (req, cid) => req.auth.isSuper || (cid != null && Number(cid) === Number(req.auth.companyId))

app.get('/api/users', async (req, res) => {
  const company_id = req.auth.isSuper ? req.query.company_id : req.auth.companyId
  let sql = USER_SELECT
  const params = []
  if (company_id) { sql += ' WHERE u.company_id=?'; params.push(company_id) }
  sql += ' ORDER BY u.name'
  const [rows] = await pool.query(sql, params)
  res.json(rows)
})

app.get('/api/users/:id', async (req, res) => {
  const [[row]] = await pool.query(USER_SELECT + ' WHERE u.id=?', [req.params.id])
  if (!row || !ownCompany(req, row.company_id)) return res.status(404).json({ error: 'Not found' })
  res.json(row)
})

app.post('/api/users', async (req, res) => {
  const { name, email, password, role, role_id, is_active, phone, department, job_title, commission_rate } = req.body
  if (!name || !email || !password) return res.status(400).json({ error: 'name, email, password required' })
  if (!await hasPerm(req, 'users_manage')) return res.status(403).json({ error: 'Not allowed' })
  const company_id = req.auth.isSuper ? req.body.company_id : req.auth.companyId
  if (!req.auth.isSuper && (role === 'superadmin' || !company_id)) return res.status(403).json({ error: 'Not allowed' })
  const hash = await bcrypt.hash(password, 10)
  const rate = Math.min(Math.max(parseFloat(commission_rate) || 0, 0), 100)
  // a chosen role sets the permissions; the legacy type (admin / manager / operator) follows from it
  let type = role || 'operator', rid = null
  if (role_id) {
    const rr = await resolveRole(company_id, role_id)
    if (rr.error) return res.status(400).json({ error: rr.error })
    rid = rr.role_id; type = rr.base
  }
  try {
    const [r] = await pool.query(
      'INSERT INTO users (name,email,password,role,role_id,company_id,is_active,phone,department,job_title,commission_rate) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [name, email, hash, type, rid, company_id||null, is_active===false ? 0 : 1,
       phone||null, department||null, job_title||null, rate])
    if (company_id) {
      if (Array.isArray(req.body.branch_ids)) await setUserBranches(r.insertId, company_id, req.body.branch_ids, req.body.default_branch_id)
      else await assignUsersWithoutBranch(company_id)              // new staff start in the main branch
    }
    const [[row]] = await pool.query(USER_SELECT + ' WHERE u.id=?', [r.insertId])
    res.status(201).json(row)
  } catch(e) {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Email already exists' })
    throw e
  }
})

app.patch('/api/users/:id', async (req, res) => {
  const { name, email, password, role, role_id, company_id, is_active, phone, department, job_title, commission_rate } = req.body
  const updates = {}
  const [[cur]] = await pool.query('SELECT id, role, company_id, is_active FROM users WHERE id=?', [req.params.id])
  if (!cur || !ownCompany(req, cur.company_id)) return res.status(404).json({ error: 'Not found' })
  if (!req.auth.isSuper) {
    if (!await hasPerm(req, 'users_manage')) return res.status(403).json({ error: 'Not allowed' })
    // the ERP's user form sends its own company id; anything else would move the user to another company
    if (cur.role === 'superadmin' || role === 'superadmin' || (company_id != null && Number(company_id) !== Number(req.auth.companyId)))
      return res.status(403).json({ error: 'Not allowed' })
  }
  if (commission_rate !== undefined) updates.commission_rate = Math.min(Math.max(parseFloat(commission_rate) || 0, 0), 100)
  if (name !== undefined)       updates.name       = name
  if (email !== undefined)      updates.email      = email
  if (role !== undefined)       updates.role       = role
  if (role_id !== undefined) {                     // assign a role (null = back to the built-in role for their type)
    if (role_id) {
      const rr = await resolveRole(cur.company_id, role_id)
      if (rr.error) return res.status(400).json({ error: rr.error })
      updates.role_id = rr.role_id; updates.role = rr.base
    } else updates.role_id = null
  }
  // the company must always keep one active admin, or nobody could manage users again
  if (cur.role === 'admin' && cur.is_active && ((updates.role && updates.role !== 'admin') || (is_active !== undefined && !is_active)) && await lastAdminGuard(cur.company_id, cur.id))
    return res.status(409).json({ error: 'Keep at least one active Admin. Make someone else an Admin first.' })
  if (company_id !== undefined && req.auth.isSuper) updates.company_id = company_id || null
  if (is_active !== undefined)  updates.is_active  = is_active ? 1 : 0
  if (phone !== undefined)      updates.phone      = phone || null
  if (department !== undefined) updates.department = department || null
  if (job_title !== undefined)  updates.job_title  = job_title || null
  if (password) updates.password = await bcrypt.hash(password, 10)
  const branchChange = Array.isArray(req.body.branch_ids) && cur.company_id
  if (!Object.keys(updates).length && !branchChange) return res.status(400).json({ error: 'Nothing to update' })
  if (branchChange) await setUserBranches(cur.id, cur.company_id, req.body.branch_ids, req.body.default_branch_id)
  if (!Object.keys(updates).length) { const [[row]] = await pool.query(USER_SELECT + ' WHERE u.id=?', [req.params.id]); return res.json(row) }
  const fields = Object.keys(updates).map(k => `${k}=?`).join(',')
  // a new password or deactivation signs the person out everywhere
  const endSessions = !!password || updates.is_active === 0 || updates.company_id !== undefined
  await pool.query(`UPDATE users SET ${fields}${endSessions ? ', session_version=session_version+1' : ''} WHERE id=?`, [...Object.values(updates), req.params.id])
  const [[row]] = await pool.query(USER_SELECT + ' WHERE u.id=?', [req.params.id])
  res.json(row)
})

app.delete('/api/users/:id', async (req, res) => {
  const [[cur]] = await pool.query('SELECT id, role, company_id, is_active FROM users WHERE id=?', [req.params.id])
  if (!cur || !ownCompany(req, cur.company_id)) return res.status(404).json({ error: 'Not found' })
  if (!req.auth.isSuper && (cur.role === 'superadmin' || !await hasPerm(req, 'users_manage'))) return res.status(403).json({ error: 'Not allowed' })
  if (cur.id === req.auth.userId) return res.status(400).json({ error: 'You cannot delete your own account' })
  if (cur && cur.role === 'admin' && cur.is_active && await lastAdminGuard(cur.company_id, cur.id))
    return res.status(409).json({ error: 'Keep at least one active Admin. Make someone else an Admin first.' })
  await pool.query('DELETE FROM user_branches WHERE user_id=?', [req.params.id])
  await pool.query('DELETE FROM users WHERE id=?', [req.params.id])
  res.json({ ok: true })
})

// ─── AUDIT LOGS ────────────────────────────────────────────
app.get('/api/audit', async (req, res) => {
  const [rows] = await pool.query(`
    SELECT a.*, u.name AS user_name
    FROM audit_logs a LEFT JOIN users u ON a.user_id=u.id
    ORDER BY a.created_at DESC LIMIT 100`)
  res.json(rows)
})

app.post('/api/audit', async (req, res) => {
  const { action, target, result, meta } = req.body
  if (!action) return res.status(400).json({ error: 'action required' })
  // who and which company come from the session, not from the request
  const user_id = req.auth.userId
  const company_id = req.auth.isSuper ? (req.body.company_id || null) : req.auth.companyId
  const ip_address = req.ip
  await pool.query(
    'INSERT INTO audit_logs (user_id,company_id,action,target,ip_address,result,meta) VALUES (?,?,?,?,?,?,?)',
    [user_id||null, company_id||null, action, target||null, ip_address||null, result||'success', JSON.stringify(meta||{})])
  res.status(201).json({ ok: true })
})

// ═══════════════════════════════════════════════════════════
// TYPING CENTRE ERP (company-scoped, :cid = company_id)
// ═══════════════════════════════════════════════════════════

// ─── CUSTOMERS ─────────────────────────────────────────────
// every customer column except the (large) photo itself; the photo is fetched from /customers/:id/photo
const CUSTOMER_COLS = `id, company_id, branch_id, name, phone, email, nationality, id_type, id_number, DATE_FORMAT(id_expiry,'%Y-%m-%d') AS id_expiry, emirate, customer_type, trn, notes,
  parent_id, opening_balance, DATE_FORMAT(opening_date,'%Y-%m-%d') AS opening_date,
  is_active, designation, DATE_FORMAT(dob,'%Y-%m-%d') AS dob, gender,
  eid_number, DATE_FORMAT(eid_expiry,'%Y-%m-%d') AS eid_expiry, passport_number, DATE_FORMAT(passport_expiry,'%Y-%m-%d') AS passport_expiry,
  visa_number, DATE_FORMAT(visa_expiry,'%Y-%m-%d') AS visa_expiry,
  trade_license_no, DATE_FORMAT(trade_license_expiry,'%Y-%m-%d') AS trade_license_expiry, est_card_no, DATE_FORMAT(est_card_expiry,'%Y-%m-%d') AS est_card_expiry,
  contact_person, contact_phone, address,
  (SELECT COUNT(*) FROM customers s WHERE s.parent_id=customers.id) AS staff_count,
  (SELECT COUNT(*) FROM customers s WHERE s.parent_id=customers.id AND s.is_active=1) AS staff_active,
  created_at, photo_version, (photo IS NOT NULL) AS has_photo`
const asCustomer = r => r && { ...r, has_photo: !!r.has_photo, is_active: r.is_active == null ? true : !!r.is_active,
  staff_count: Number(r.staff_count || 0), staff_active: Number(r.staff_active || 0),
  opening_balance: r.opening_balance == null ? 0 : parseFloat(r.opening_balance) }
const custType = t => t === 'company' ? 'company' : 'individual'      // 'freelancer' is no longer offered
const byName = req => req.auth?.name || req.body?.user_name || null
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0 }
// employer of a customer: null (none), the company's id, or false when it is not a saved company of this business
async function validParent(cid, v, selfId, type) {
  if (v === null || v === '' || v === undefined || v === 0 || v === '0') return null
  if (type === 'company') return false
  const id = parseInt(v)
  if (!id || String(id) === String(selfId)) return false
  const [[c]] = await pool.query("SELECT id FROM customers WHERE id=? AND company_id=? AND customer_type='company'", [id, cid])
  return c ? c.id : false
}

app.get('/api/:cid/customers', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT ${CUSTOMER_COLS} FROM customers WHERE company_id=?${cbsql(req, 'branch_id')} ORDER BY name`, [req.params.cid])
  res.json(rows.map(asCustomer))
})

// ─── CUSTOMER PHOTO ────────────────────────────────────────
app.put('/api/:cid/customers/:id/photo', async (req, res) => {
  const photo = String(req.body?.photo || '')
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(photo)
  if (!m) return res.status(400).json({ error: 'Send a JPEG, PNG or WebP image' })
  if (Buffer.from(m[2], 'base64').length > 600 * 1024) return res.status(413).json({ error: 'Picture is too large (max 600 KB)' })
  const [r] = await pool.query(`UPDATE customers SET photo=?, photo_version=photo_version+1 WHERE id=? AND company_id=?${cbsql(req, 'branch_id')}`, [photo, req.params.id, req.params.cid])
  if (!r.affectedRows) return res.status(404).json({ error: 'Customer not found' })
  const [[row]] = await pool.query(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id=?`, [req.params.id])
  res.json(asCustomer(row))
})

app.delete('/api/:cid/customers/:id/photo', async (req, res) => {
  await pool.query(`UPDATE customers SET photo=NULL, photo_version=photo_version+1 WHERE id=? AND company_id=?${cbsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  const [[row]] = await pool.query(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id=? AND company_id=?${cbsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!row) return res.status(404).json({ error: 'Customer not found' })
  res.json(asCustomer(row))
})

app.get('/api/:cid/customers/:id/photo', async (req, res) => {
  const [[row]] = await pool.query(`SELECT photo FROM customers WHERE id=? AND company_id=?${cbsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  const m = row && row.photo && /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(row.photo)
  if (!m) return res.status(404).end()
  res.set({ 'Content-Type': m[1], 'Cache-Control': 'private, max-age=31536000, immutable' })   // the ?v=photo_version in the URL busts the cache
  res.send(Buffer.from(m[2], 'base64'))
})

app.post('/api/:cid/customers', async (req, res) => {
  const { name, phone, email, nationality, id_type, id_number, id_expiry, emirate, trn, notes, user_id } = req.body
  const customer_type = custType(req.body.customer_type)
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Customer name is required' })
  const parentId = await validParent(req.params.cid, req.body.parent_id, null, customer_type)
  if (parentId === false) return res.status(400).json({ error: 'The employer must be a saved company' })
  // per-branch customers belong to the branch that added them; otherwise every branch shares them
  const branchId = req.auth.branchConfig?.customers === 'branch' ? await writeBranchId(req, req.params.cid) : null
  const [r] = await pool.query(
    'INSERT INTO customers (company_id,branch_id,name,phone,email,nationality,id_type,id_number,id_expiry,emirate,customer_type,trn,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [req.params.cid, branchId, name, phone||null, email||null, nationality||null, id_type||'emirates_id', cleanNumber(id_number), cleanDate(id_expiry), emirate||'Dubai', customer_type||'individual', trn||null, notes||null])
  const prof = profileUpdates(req.body)
  if (Object.keys(prof).length) await pool.query(`UPDATE customers SET ${Object.keys(prof).map(k => `${k}=?`).join(',')} WHERE id=?`, [...Object.values(prof), r.insertId])
  const idKeys = [...PERSON_ID_FIELDS, ...COMPANY_ID_FIELDS].filter(k => prof[k] !== undefined)
  if (idKeys.length) {                 // separate ID fields → the old single ID follows, and each becomes a tracked document
    if (PERSON_ID_FIELDS.some(k => prof[k])) await syncLegacyId(req.params.cid, r.insertId)
    await syncIdDocuments(req.params.cid, r.insertId, user_id, idKeys)
  } else await syncIdDocument(req.params.cid, r.insertId, user_id)       // an ID expiry also becomes a tracked document (renewals, reminders)
  if (parentId) await setEmployer(req.params.cid, r.insertId, parentId, { designation: prof.designation, byName: byName(req) })
  if (customer_type === 'company' && num(req.body.opening_balance)) {
    await pool.query('UPDATE customers SET opening_balance=?, opening_date=? WHERE id=?', [Math.round(num(req.body.opening_balance) * 100) / 100, cleanDate(req.body.opening_date), r.insertId])
    await syncOpeningJournal(req.params.cid, r.insertId)
  }
  const [[row]] = await pool.query(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id=?`, [r.insertId])
  res.status(201).json(asCustomer(row))
})

// ─── SERVICES ──────────────────────────────────────────────
app.get('/api/:cid/services', async (req, res) => {
  const all = req.query.all === '1'
  const perBranch = req.auth.branchConfig?.pricing === 'branch'
  const branchId = req.auth.branchId
  let rows
  if (perBranch && branchId && !all) {
    // the price list for the branch being worked in: its own price where it has one, and without services it does not offer
    ;[rows] = await pool.query(
      `SELECT s.*, s.unit_price AS base_price, s.gov_fee AS base_gov_fee,
              COALESCE(p.unit_price, s.unit_price) AS unit_price, COALESCE(p.gov_fee, s.gov_fee) AS gov_fee, (p.unit_price IS NOT NULL) AS branch_price
       FROM services s LEFT JOIN service_branch_prices p ON p.service_id=s.id AND p.branch_id=?
       WHERE s.company_id=? AND s.is_active=1 AND COALESCE(p.is_active,1)=1 ORDER BY s.category, s.name`, [branchId, req.params.cid])
  } else {
    ;[rows] = await pool.query(
      all ? 'SELECT * FROM services WHERE company_id=? ORDER BY category,name'
          : 'SELECT * FROM services WHERE company_id=? AND is_active=1 ORDER BY category,name', [req.params.cid])
    if (perBranch && all && rows.length) {
      // Settings: every branch's own prices, to edit
      const [ov] = await pool.query('SELECT * FROM service_branch_prices WHERE service_id IN (?)', [rows.map(r => r.id)])
      const by = new Map(); ov.forEach(o => { if (!by.has(o.service_id)) by.set(o.service_id, []); by.get(o.service_id).push(o) })
      rows = rows.map(r => ({ ...r, branch_prices: by.get(r.id) || [] }))
    }
  }
  res.json(rows)
})

// A service's own price in each branch (empty = the normal price; is_active 0 = not offered there)
app.put('/api/:cid/services/:id/branch-prices', async (req, res) => {
  if (!await hasPerm(req, 'services_edit')) return res.status(403).json({ error: 'Not allowed' })
  const [[svc]] = await pool.query('SELECT id, unit_price, gov_fee FROM services WHERE id=? AND company_id=?', [req.params.id, req.params.cid])
  if (!svc) return res.status(404).json({ error: 'Service not found' })
  const list = Array.isArray(req.body?.prices) ? req.body.prices : []
  const [branches] = await pool.query('SELECT id, name FROM branches WHERE company_id=?', [req.params.cid])
  const known = new Map(branches.map(b => [b.id, b.name]))
  const money = v => v === '' || v == null ? null : Math.round(parseFloat(v) * 100) / 100
  const rows = []
  for (const it of list) {
    const bid = Number(it.branch_id)
    if (!known.has(bid)) continue
    const price = money(it.unit_price), gov = money(it.gov_fee)
    if ((price != null && !(price >= 0)) || (gov != null && !(gov >= 0))) return res.status(400).json({ error: `Check the prices for ${known.get(bid)}` })
    if ((gov ?? parseFloat(svc.gov_fee)) > (price ?? parseFloat(svc.unit_price)))
      return res.status(400).json({ error: `Government fee cannot be more than the price (${known.get(bid)})` })
    const active = it.is_active === false || it.is_active === 0 ? 0 : 1
    if (price == null && gov == null && active) continue      // nothing special for this branch
    rows.push([svc.id, bid, price, gov, active])
  }
  await pool.query('DELETE FROM service_branch_prices WHERE service_id=?', [svc.id])
  if (rows.length) await pool.query('INSERT INTO service_branch_prices (service_id, branch_id, unit_price, gov_fee, is_active) VALUES ?', [rows])
  const [saved] = await pool.query('SELECT * FROM service_branch_prices WHERE service_id=?', [svc.id])
  res.json(saved)
})

app.post('/api/:cid/services', async (req, res) => {
  const { name, category, unit_price, vat_category, is_active, icon, gov_fee } = req.body
  if (!name || unit_price === undefined) return res.status(400).json({ error: 'name and unit_price required' })
  const gov = Math.max(parseFloat(gov_fee) || 0, 0)
  if (gov > parseFloat(unit_price)) return res.status(400).json({ error: 'Government fee cannot be more than the price' })
  const [r] = await pool.query(
    'INSERT INTO services (company_id,name,category,unit_price,gov_fee,vat_category,is_active,icon) VALUES (?,?,?,?,?,?,?,?)',
    [req.params.cid, name, category||'Other', unit_price, gov, vat_category||'S', is_active===false?0:1, icon||'📄'])
  const [[row]] = await pool.query('SELECT * FROM services WHERE id=?', [r.insertId])
  res.status(201).json(row)
})

app.patch('/api/:cid/services/:id', async (req, res) => {
  const allowed = ['name','category','unit_price','gov_fee','vat_category','is_active','icon']
  const updates = {}
  allowed.forEach(k => { if (req.body[k] !== undefined) updates[k] = req.body[k] })
  if (!Object.keys(updates).length) return res.status(400).json({ error: 'Nothing to update' })
  if (updates.gov_fee !== undefined || updates.unit_price !== undefined) {
    const [[cur]] = await pool.query('SELECT unit_price, gov_fee FROM services WHERE id=? AND company_id=?', [req.params.id, req.params.cid])
    if (!cur) return res.status(404).json({ error: 'Not found' })
    const price = parseFloat(updates.unit_price ?? cur.unit_price), gov = Math.max(parseFloat(updates.gov_fee ?? cur.gov_fee) || 0, 0)
    if (gov > price) return res.status(400).json({ error: 'Government fee cannot be more than the price' })
    if (updates.gov_fee !== undefined) updates.gov_fee = gov
  }
  const fields = Object.keys(updates).map(k => `${k}=?`).join(',')
  await pool.query(`UPDATE services SET ${fields} WHERE id=? AND company_id=?`, [...Object.values(updates), req.params.id, req.params.cid])
  const [[row]] = await pool.query('SELECT * FROM services WHERE id=?', [req.params.id])
  res.json(row)
})

app.delete('/api/:cid/services/:id', async (req, res) => {
  const hard = req.query.hard === '1'
  if (hard) {
    const [d] = await pool.query('DELETE FROM services WHERE id=? AND company_id=?', [req.params.id, req.params.cid])
    if (d.affectedRows) await pool.query('DELETE FROM service_branch_prices WHERE service_id=?', [req.params.id])
  } else {
    await pool.query('UPDATE services SET is_active=0 WHERE id=? AND company_id=?', [req.params.id, req.params.cid])
  }
  res.json({ ok: true })
})

// ─── MIGRATE SERVICES TO ALL COMPANIES ─────────────────────
// Copies all active services from :cid to every other active company.
// Skips any service whose name already exists in the target company (case-insensitive).
app.post('/api/:cid/services/migrate-to-all', async (req, res) => {
  // writes into every other company, so it is a platform (Super Admin) action
  if (!req.auth.isSuper) return res.status(403).json({ error: 'Only the platform Super Admin can copy services to all companies' })
  try {
    const srcCid = parseInt(req.params.cid)
    // Get source services
    const [srcServices] = await pool.query(
      'SELECT name, category, unit_price, vat_category, icon FROM services WHERE company_id=? AND is_active=1',
      [srcCid]
    )
    if (!srcServices.length) return res.json({ copied: 0, companies: 0, skipped: 0 })

    // Get all other active companies
    const [companies] = await pool.query(
      'SELECT id FROM companies WHERE id != ? AND status IN (\'active\',\'trial\')',
      [srcCid]
    )

    let totalCopied = 0, totalSkipped = 0
    for (const co of companies) {
      // Get existing service names in this company (lowercase)
      const [existing] = await pool.query(
        'SELECT LOWER(name) AS n FROM services WHERE company_id=?',
        [co.id]
      )
      const existingNames = new Set(existing.map(r => r.n))

      for (const svc of srcServices) {
        if (existingNames.has(svc.name.toLowerCase())) { totalSkipped++; continue }
        await pool.query(
          'INSERT INTO services (company_id, name, category, unit_price, vat_category, icon, is_active) VALUES (?,?,?,?,?,?,1)',
          [co.id, svc.name, svc.category, svc.unit_price, svc.vat_category, svc.icon]
        )
        totalCopied++
      }
    }
    res.json({ copied: totalCopied, companies: companies.length, skipped: totalSkipped })
  } catch (e) {
    res.status(500).json({ error: e.message })
  }
})

// ─── CUSTOMERS PATCH/DELETE ────────────────────────────────
app.patch('/api/:cid/customers/:id', async (req, res) => {
  const allowed = ['name','phone','email','nationality','id_type','id_number','id_expiry','emirate','customer_type','trn','notes','opening_balance','opening_date']
  const updates = {}
  allowed.forEach(k => { if (req.body[k] !== undefined) updates[k] = req.body[k] })
  if (updates.customer_type !== undefined) updates.customer_type = custType(updates.customer_type)
  Object.assign(updates, profileUpdates(req.body))
  if (req.body.is_active !== undefined) updates.is_active = req.body.is_active ? 1 : 0
  let newParent
  if (req.body.parent_id !== undefined) {
    const pid = await validParent(req.params.cid, req.body.parent_id, req.params.id, updates.customer_type)
    if (pid === false) return res.status(400).json({ error: 'The employer must be a saved company (and not the customer itself)' })
    newParent = pid
  }
  const [[before]] = await pool.query(`SELECT name, customer_type, parent_id, is_active FROM customers WHERE id=? AND company_id=?${cbsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!before) return res.status(404).json({ error: 'Customer not found' })
  if (updates.opening_balance !== undefined) updates.opening_balance = Math.round(num(updates.opening_balance) * 100) / 100
  if (updates.opening_date !== undefined) updates.opening_date = cleanDate(updates.opening_date)
  if (updates.id_expiry !== undefined) updates.id_expiry = cleanDate(updates.id_expiry)
  if (updates.id_number !== undefined) updates.id_number = cleanNumber(updates.id_number)
  if (!Object.keys(updates).length && newParent === undefined) return res.status(400).json({ error: 'Nothing to update' })
  if (Object.keys(updates).length) {
    const fields = Object.keys(updates).map(k => `${k}=?`).join(',')
    await pool.query(`UPDATE customers SET ${fields} WHERE id=? AND company_id=?`, [...Object.values(updates), req.params.id, req.params.cid])
  }
  if ((updates.customer_type || before.customer_type) === 'company' && before.parent_id) await setEmployer(req.params.cid, req.params.id, null, { reason: 'removed', byName: byName(req) })
  else if (newParent !== undefined) {
    await setEmployer(req.params.cid, req.params.id, newParent, { date: req.body.change_date, designation: updates.designation, byName: byName(req) })
    if (newParent !== (before.parent_id || null)) await writeAudit(pool, req, newParent ? 'customer.transfer' : 'customer.unlink', `customer:${req.params.id}`,
      { name: before.name, from: before.parent_id, to: newParent }, req.auth?.userId || req.body.user_id)
  } else if (updates.designation !== undefined && before.parent_id) await setEmployer(req.params.cid, req.params.id, before.parent_id, { designation: updates.designation })
  const edited = Object.keys(updates).filter(k => k !== 'is_active')
  if (edited.length) await writeAudit(pool, req, 'customer.update', `customer:${req.params.id}`, { name: updates.name || before.name, fields: edited }, req.auth?.userId || req.body.user_id)
  if (updates.is_active !== undefined && !!updates.is_active !== !!before.is_active)
    await writeAudit(pool, req, updates.is_active ? 'customer.reactivate' : 'customer.deactivate', `customer:${req.params.id}`, { name: before.name }, req.auth?.userId || req.body.user_id)
  const idKeys = [...PERSON_ID_FIELDS, ...COMPANY_ID_FIELDS].filter(k => updates[k] !== undefined)
  if (idKeys.length) {
    if (PERSON_ID_FIELDS.some(k => updates[k] !== undefined)) await syncLegacyId(req.params.cid, req.params.id)
    await syncIdDocuments(req.params.cid, req.params.id, req.body.user_id, idKeys)
  } else if (['id_type', 'id_number', 'id_expiry'].some(k => updates[k] !== undefined)) await syncIdDocument(req.params.cid, req.params.id, req.body.user_id)
  if (updates.opening_balance !== undefined || updates.opening_date !== undefined) await syncOpeningJournal(req.params.cid, req.params.id)
  const [[row]] = await pool.query(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id=?`, [req.params.id])
  res.json(asCustomer(row))
})

// move a person to another company (or out of any company); old bills stay with the old company
app.post('/api/:cid/customers/:id/transfer', async (req, res) => {
  const [[c]] = await pool.query(`SELECT id, name, customer_type, parent_id FROM customers WHERE id=? AND company_id=?${cbsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!c) return res.status(404).json({ error: 'Customer not found' })
  if (c.customer_type === 'company') return res.status(400).json({ error: 'A company cannot be staff of another company' })
  const to = await validParent(req.params.cid, req.body.to, c.id, 'individual')
  if (to === false) return res.status(400).json({ error: 'Choose a saved company' })
  if (to === (c.parent_id || null)) return res.status(400).json({ error: 'Already with that company' })
  const designation = req.body.designation === undefined ? undefined : (String(req.body.designation || '').trim().slice(0, 100) || null)
  await setEmployer(req.params.cid, c.id, to, { date: req.body.date, designation, reason: to ? 'transfer' : 'left', byName: byName(req) })
  if (designation !== undefined) await pool.query('UPDATE customers SET designation=? WHERE id=?', [designation, c.id])
  await writeAudit(pool, req, to ? 'customer.transfer' : 'customer.unlink', `customer:${c.id}`, { name: c.name, from: c.parent_id, to }, req.auth?.userId || req.body.user_id)
  const [[row]] = await pool.query(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id=?`, [c.id])
  res.json(asCustomer(row))
})

app.get('/api/:cid/customers/:id/employment', async (req, res) => {
  res.json(await employmentHistory(req.params.cid, req.params.id))
})

// services this person received (beneficiary), including lines on their company's bills
app.get('/api/:cid/customers/:id/services', async (req, res) => {
  const id = parseInt(req.params.id)
  const [rows] = await pool.query(
    `SELECT l.id, l.description, l.quantity, l.line_amount, l.vat_amount, i.id AS invoice_id, i.invoice_number, DATE_FORMAT(i.issue_date,'%Y-%m-%d') AS date,
            i.payment_method, i.invoice_to_id, COALESCE(i.invoice_to_name, i.company_name, i.customer_name) AS paid_by, a.name AS account_name, i.account_id
       FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id LEFT JOIN customers a ON a.id=i.account_id
      WHERE i.company_id=?${bsql(req, 'i.branch_id')} AND i.status='posted'
        AND (l.beneficiary_id=? OR (l.beneficiary_id IS NULL AND i.customer_id=?))
      ORDER BY i.issue_date DESC, i.id DESC, l.id LIMIT 2000`, [req.params.cid, id, id])
  res.json(rows.map(r => ({ ...r, quantity: parseFloat(r.quantity), line_amount: parseFloat(r.line_amount), vat_amount: parseFloat(r.vat_amount) })))
})

app.delete('/api/:cid/customers/:id', async (req, res) => {
  try {
    const [d] = await pool.query(`DELETE FROM customers WHERE id=? AND company_id=?${cbsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
    if (d.affectedRows) {   // a deleted company's staff stay as individual customers
      await pool.query('UPDATE customers SET parent_id=NULL WHERE company_id=? AND parent_id=?', [req.params.cid, req.params.id])
      await pool.query("DELETE FROM journal_entries WHERE company_id=? AND source_type='opening' AND source_id=?", [req.params.cid, req.params.id])
    }
    res.json({ ok: true })
  } catch (e) {
    if (e.code === 'ER_ROW_IS_REFERENCED_2' || e.errno === 1451)
      return res.status(409).json({ error: 'This customer has invoices or applications and cannot be deleted.' })
    res.status(500).json({ error: e.message })
  }
})

// ─── DOCUMENTS (records + audit trail) ─────────────────────
// Only the document record is stored (type, customer, file name/size, expiry); file bytes are not stored yet.
// Every upload and every delete writes a row to audit_logs.
async function writeAudit(conn, req, action, target, meta, userId) {
  let uid = null
  if (userId) { const [[u]] = await conn.query('SELECT id FROM users WHERE id=?', [userId]); uid = u ? u.id : null }
  await conn.query(
    'INSERT INTO audit_logs (user_id,company_id,branch_id,action,target,ip_address,result,meta) VALUES (?,?,?,?,?,?,?,?)',
    [uid, req.params.cid, req.auth?.branchId || null, action, String(target).slice(0, 200), String(req.ip || '').slice(0, 45), 'success', JSON.stringify(meta)])
}

app.get('/api/:cid/documents', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT d.id, d.name, d.file_path AS file_name, d.file_size, d.mime_type, d.customer_id, d.doc_number,
            DATE_FORMAT(d.expires_at,'%Y-%m-%d') AS expires_at, d.created_at, c.name AS customer_name,
            c.customer_type, c.parent_id, pc.name AS employer_name
     FROM documents d LEFT JOIN customers c ON d.customer_id=c.id LEFT JOIN customers pc ON pc.id=c.parent_id
     WHERE d.company_id=?${cbsql(req, 'c.branch_id')} ORDER BY d.created_at DESC, d.id DESC`, [req.params.cid])
  res.json(rows)
})

app.post('/api/:cid/documents', async (req, res) => {
  const { customer_id, name, file_name, file_size, mime_type, user_id } = req.body
  const expires_at = cleanDate(req.body.expires_at), doc_number = cleanNumber(req.body.doc_number)
  if (!customer_id || !name) return res.status(400).json({ error: 'customer_id and name required' })
  const [[cust]] = await pool.query(`SELECT id,name FROM customers WHERE id=? AND company_id=?${cbsql(req, 'branch_id')}`, [customer_id, req.params.cid])
  if (!cust) return res.status(404).json({ error: 'Customer not found' })
  const branchId = await writeBranchId(req, req.params.cid)
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const [r] = await conn.query(
      'INSERT INTO documents (company_id,branch_id,customer_id,name,file_path,file_size,mime_type,expires_at,doc_number,uploaded_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [req.params.cid, branchId, customer_id, name, file_name || '', file_size || null, mime_type || null, expires_at, doc_number, user_id || null])
    await writeAudit(conn, req, 'document.upload', `${name} — ${cust.name}`,
      { document_id: r.insertId, name, customer_id: cust.id, customer: cust.name, file_name: file_name || null, expires_at, doc_number }, user_id)
    await conn.commit()
    await syncCustomerFromDoc(req.params.cid, cust.id, name, doc_number, expires_at)     // Emirates ID / passport / visa: keep the customer record in step
    res.status(201).json({ id: r.insertId })
  } catch (e) { await conn.rollback(); res.status(500).json({ error: e.message }) }
  finally { conn.release() }
})

app.delete('/api/:cid/documents/:id', async (req, res) => {
  const { user_id, user_name, reason } = req.body || {}
  const [[doc]] = await pool.query(
    `SELECT d.*, DATE_FORMAT(d.expires_at,'%Y-%m-%d') AS exp, c.name AS customer_name
     FROM documents d LEFT JOIN customers c ON d.customer_id=c.id WHERE d.id=? AND d.company_id=?${cbsql(req, 'c.branch_id')}`, [req.params.id, req.params.cid])
  if (!doc) return res.status(404).json({ error: 'Document not found' })
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    // audit first, in the same transaction: a delete can never happen without its log entry
    await writeAudit(conn, req, 'document.delete', `${doc.name} — ${doc.customer_name || 'No customer'}`, {
      document_id: doc.id, name: doc.name, customer_id: doc.customer_id, customer: doc.customer_name,
      file_name: doc.file_path || null, file_size: doc.file_size, expires_at: doc.exp,
      uploaded_at: doc.created_at, deleted_by: user_name || null, reason: (reason || '').toString().slice(0, 300) || null
    }, user_id)
    await conn.query('DELETE FROM documents WHERE id=? AND company_id=?', [doc.id, req.params.cid])
    await conn.commit()
    res.json({ ok: true })
  } catch (e) { await conn.rollback(); res.status(500).json({ error: e.message }) }
  finally { conn.release() }
})

// Deleted-documents log for this company (from the audit trail)
app.get('/api/:cid/documents-deleted', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT a.id, a.target, a.meta, a.created_at, u.name AS user_name
     FROM audit_logs a LEFT JOIN users u ON a.user_id=u.id
     WHERE a.company_id=? AND a.action='document.delete'${cbsql(req, 'a.branch_id')} ORDER BY a.created_at DESC, a.id DESC LIMIT 200`, [req.params.cid])
  res.json(rows.map(r => ({ ...r, meta: typeof r.meta === 'string' ? JSON.parse(r.meta || '{}') : (r.meta || {}) })))
})

// ─── INVOICES ──────────────────────────────────────────────
app.get('/api/:cid/invoices', async (req, res) => {
  const { status, from, to, customer_id, limit = 50 } = req.query
  // dates returned as plain YYYY-MM-DD strings (a JS Date would shift the day through UTC)
  let sql  = `SELECT i.*, DATE_FORMAT(i.issue_date,'%Y-%m-%d') AS issue_date, DATE_FORMAT(i.supply_date,'%Y-%m-%d') AS supply_date,
      c.name AS customer_full_name, b.name AS branch_name, b.code AS branch_code
      FROM invoices i LEFT JOIN customers c ON i.customer_id=c.id LEFT JOIN branches b ON b.id=i.branch_id
      WHERE i.company_id=?${bsql(req, 'i.branch_id')}`
  const params = [req.params.cid]
  if (status === 'deleted' && !await hasPerm(req, 'sales_delete')) return res.status(403).json({ error: 'Not allowed' })
  if (status) { sql += ' AND i.status=?'; params.push(status) }
  else sql += " AND i.status<>'deleted'"                // deleted invoices only show in the Deleted list
  if (customer_id) {   // a customer's bills: on the bill, paying it, or receiving one of its services
    sql += ' AND (i.customer_id=? OR i.account_id=? OR i.invoice_to_id=? OR EXISTS (SELECT 1 FROM invoice_lines bl WHERE bl.invoice_id=i.id AND bl.beneficiary_id=?))'
    params.push(customer_id, customer_id, customer_id, customer_id)
  }
  if (parseInt(req.query.bill_company)) {   // a company's bills: its account or paid by it (fixed when billed, so a transfer does not move them)
    const co = parseInt(req.query.bill_company)
    sql += ' AND (i.account_id=? OR i.invoice_to_id=? OR i.bill_company_id=? OR (i.account_id IS NULL AND i.customer_id=?))'
    params.push(co, co, co, co)
  }
  if (from)   { sql += ' AND i.issue_date>=?'; params.push(from) }
  if (to)     { sql += ' AND i.issue_date<=?'; params.push(to) }
  sql += status === 'deleted' ? ' ORDER BY i.deleted_at DESC, i.id DESC LIMIT ?' : ' ORDER BY i.issue_date DESC, i.id DESC LIMIT ?'
  params.push(Math.min(parseInt(limit) || 50, 20000))
  const [rows] = await pool.query(sql, params)
  res.json(rows)
})

// Sales report data: per-service totals for posted invoices in a period
app.get('/api/:cid/reports/sales-by-service', async (req, res) => {
  const { from, to } = req.query
  const params = [req.params.cid]
  let w = "i.company_id=? AND i.status='posted'" + bsql(req, 'i.branch_id')
  if (from) { w += ' AND i.issue_date>=?'; params.push(from) }
  if (to)   { w += ' AND i.issue_date<=?'; params.push(to) }
  const [rows] = await pool.query(
    `SELECT l.description AS service, SUM(l.quantity) AS qty, SUM(l.line_amount) AS total
       FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE ${w}
       GROUP BY l.description ORDER BY total DESC`, params)
  res.json(rows.map(r => ({ service: r.service, qty: parseFloat(r.qty), total: parseFloat(r.total) })))
})

app.get('/api/:cid/invoices/:id', async (req, res) => {
  const [[inv]] = await pool.query(
    `SELECT i.*, DATE_FORMAT(i.issue_date,'%Y-%m-%d') AS issue_date, DATE_FORMAT(i.supply_date,'%Y-%m-%d') AS supply_date
       FROM invoices i WHERE i.id=? AND i.company_id=?${bsql(req, 'i.branch_id')}`, [req.params.id, req.params.cid])
  if (!inv) return res.status(404).json({ error: 'Not found' })
  const [lines] = await pool.query('SELECT * FROM invoice_lines WHERE invoice_id=?', [inv.id])
  res.json({ ...inv, lines })
})

// names of this business's customers among ids (unknown ids are left out)
async function customerNames(cid, ids) {
  const want = [...new Set(ids.map(v => parseInt(v)).filter(Boolean))]
  if (!want.length) return new Map()
  const [rows] = await pool.query('SELECT id, name FROM customers WHERE company_id=? AND id IN (?)', [cid, want])
  return new Map(rows.map(r => [r.id, r.name]))
}
// the three references of a sale: Customer (account), Invoice To (who pays), Beneficiary per line
async function saleRefs(cid, body, lines) {
  const names = await customerNames(cid, [body.account_id, body.invoice_to_id, body.bill_company_id, body.customer_id, ...(lines || []).map(l => l.beneficiary_id)])
  const known = v => { const n = parseInt(v); return names.has(n) ? n : null }
  const account = known(body.account_id) || known(body.bill_company_id) || known(body.customer_id)
  const invTo = known(body.invoice_to_id) || account
  const nm = (id, fallback) => (id && names.get(id)) || (fallback ? String(fallback).slice(0, 150) : null)
  return {
    account_id: account, invoice_to_id: invTo,
    invoice_to_name: nm(invTo, body.invoice_to_name || body.company_name || body.customer_name),
    line: l => { const b = known(l.beneficiary_id); return [b, b ? names.get(b) : (l.beneficiary_name ? String(l.beneficiary_name).slice(0, 150) : null)] },
  }
}

app.post('/api/:cid/invoices', async (req, res) => {
  const { type, customer_id, customer_name, customer_trn,
          issue_date, supply_date, subtotal, discount_amt, vat_amount, total,
          payment_method, notes, lines, no_stamp, bill_company_id, company_name } = req.body
  const refs = await saleRefs(req.params.cid, req.body, lines)
  // the sale belongs to the branch being worked in, and is made by the signed-in person
  let branchId
  try { branchId = await writeBranchId(req, req.params.cid, { strict: true }) } catch (e) { return sendBranchError(res, e) }
  const created_by = req.auth.userId, created_by_name = req.auth.name
  const conn = await pool.getConnection()
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      await conn.beginTransaction()
      try {
        // the number always comes from the series (per company or per branch); it stays locked until saved
        const invoice_number = await nextDocNumber(conn, req.params.cid, branchId, 'invoice')
        const [r] = await conn.query(
          `INSERT INTO invoices (company_id,branch_id,invoice_number,type,customer_id,customer_name,customer_trn,
            issue_date,supply_date,subtotal,discount_amt,vat_amount,total,payment_method,notes,status,created_by,created_by_name,no_stamp,bill_company_id,company_name,
            account_id,invoice_to_id,invoice_to_name)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'posted',?,?,?,?,?,?,?,?)`,
          [req.params.cid, branchId, invoice_number, type||'tax_invoice', customer_id||null, customer_name||null,
           customer_trn||null, issue_date, supply_date||issue_date,
           subtotal, discount_amt||0, vat_amount, total, payment_method||'cash', notes == null ? null : String(notes).slice(0, 2000),
           created_by||null, created_by_name||null, no_stamp ? 1 : 0, parseInt(bill_company_id) || null, company_name ? String(company_name).slice(0, 150) : null,
           refs.account_id, refs.invoice_to_id, refs.invoice_to_name])
        if (lines?.length) {
          const lineVals = lines.map(l => [r.insertId, l.service_id||null, l.description, l.quantity||1,
            l.unit_price, l.vat_category||'S', l.vat_rate ?? 0.05, l.line_amount, l.vat_amount||0, ...refs.line(l)])
          await conn.query(
            'INSERT INTO invoice_lines (invoice_id,service_id,description,quantity,unit_price,vat_category,vat_rate,line_amount,vat_amount,beneficiary_id,beneficiary_name) VALUES ?',
            [lineVals])
        }
        await conn.commit()
        await syncInvoiceJournal(req.params.cid, r.insertId)
        const [[inv]] = await conn.query('SELECT * FROM invoices WHERE id=?', [r.insertId])
        return res.status(201).json(inv)
      } catch (e) {
        await conn.rollback()
        if (e.code === 'ER_DUP_ENTRY' && attempt < 5) continue
        throw e
      }
    }
  } catch (e) {
    res.status(500).json({ error: e.message })
  } finally {
    conn.release()
  }
})

app.patch('/api/:cid/invoices/:id', async (req, res) => {
  const { customer_name, customer_trn, issue_date, status, subtotal, vat_amount, total, notes, payment_method, lines } = req.body
  const allowed = ['posted', 'draft', 'void']
  if (status && !allowed.includes(status)) return res.status(400).json({ error: 'Invalid status' })
  const fields = []
  const params = []
  if (customer_name   !== undefined) { fields.push('customer_name=?');   params.push(customer_name) }
  if (customer_trn    !== undefined) { fields.push('customer_trn=?');    params.push(customer_trn) }
  if (issue_date      !== undefined) { fields.push('issue_date=?');      params.push(issue_date) }
  if (status          !== undefined) { fields.push('status=?');          params.push(status) }
  if (subtotal        !== undefined) { fields.push('subtotal=?');        params.push(subtotal) }
  if (vat_amount      !== undefined) { fields.push('vat_amount=?');      params.push(vat_amount) }
  if (total           !== undefined) { fields.push('total=?');           params.push(total) }
  if (notes           !== undefined) { fields.push('notes=?');           params.push(notes) }
  if (payment_method  !== undefined) { fields.push('payment_method=?');  params.push(payment_method) }
  const [[mine]] = await pool.query(`SELECT id, status FROM invoices WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!mine) return res.status(404).json({ error: 'Not found' })
  if (mine.status === 'deleted') return res.status(409).json({ error: 'This invoice is deleted. Restore it first.' })
  const refs = await saleRefs(req.params.cid, {}, lines || [])
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    if (fields.length) {
      await conn.query(`UPDATE invoices SET ${fields.join(',')} WHERE id=? AND company_id=?`, [...params, req.params.id, req.params.cid])
    }
    if (lines !== undefined) {
      await conn.query('DELETE FROM invoice_lines WHERE invoice_id=?', [req.params.id])
      if (lines.length) {
        const lineVals = lines.filter(l => l.description).map(l => {
          const net = parseFloat(l.quantity||1) * parseFloat(l.unit_price||0)
          // keep government-fee lines ('O') out of VAT, and keep the link to the service
          const cat = ['S','Z','E','O'].includes(l.vat_category) ? l.vat_category : 'S'
          const rate = cat === 'S' ? 0.05 : 0
          return [req.params.id, l.service_id||null, l.description, l.quantity||1, l.unit_price||0, cat, rate, net, net * rate, ...refs.line(l)]
        })
        if (lineVals.length) {
          await conn.query(
            'INSERT INTO invoice_lines (invoice_id,service_id,description,quantity,unit_price,vat_category,vat_rate,line_amount,vat_amount,beneficiary_id,beneficiary_name) VALUES ?',
            [lineVals])
        }
      }
    }
    await conn.commit()
    await syncInvoiceJournal(req.params.cid, req.params.id)
    const [[inv]] = await conn.query('SELECT * FROM invoices WHERE id=? AND company_id=?', [req.params.id, req.params.cid])
    if (!inv) return res.status(404).json({ error: 'Not found' })
    res.json(inv)
  } catch(e) {
    await conn.rollback()
    res.status(500).json({ error: e.message })
  } finally { conn.release() }
})

// Delete (admin): the invoice moves to Deleted. It stays in the database, leaves every total, report and the
// accounts, and can be restored. Invoices already sent to the e-invoice system cannot be deleted.
async function invoiceAudit(req, inv, action, meta) {
  try {
    await pool.query('INSERT INTO audit_logs (user_id,company_id,branch_id,action,target,ip_address,result,meta) VALUES (?,?,?,?,?,?,?,?)',
      [req.auth.userId || null, req.params.cid, inv.branch_id || null, action, inv.invoice_number, req.ip || null, 'success', JSON.stringify(meta || {})])
  } catch (e) { console.error('invoice audit', e.message) }
}
app.delete('/api/:cid/invoices/:id', async (req, res) => {
  if (!await hasPerm(req, 'sales_delete')) return res.status(403).json({ error: 'Only an Admin can delete invoices' })
  const [[inv]] = await pool.query(`SELECT id, invoice_number, status, einvoice_status, branch_id FROM invoices WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!inv) return res.status(404).json({ error: 'Not found' })
  if (inv.status === 'deleted') return res.status(409).json({ error: 'Already deleted' })
  if (['submitted', 'cleared'].includes(inv.einvoice_status)) return res.status(409).json({ error: 'This invoice was sent as an e-invoice and cannot be deleted. Void it instead.' })
  const reason = String((req.body && req.body.reason) || '').trim().slice(0, 255) || null
  try {
    await pool.query(
      "UPDATE invoices SET status_before_delete=status, status='deleted', deleted_at=NOW(), deleted_by=?, deleted_by_name=?, delete_reason=? WHERE id=? AND company_id=?",
      [req.auth.userId || null, req.auth.name || null, reason, inv.id, req.params.cid])
    await pool.query("DELETE FROM einvoice_queue WHERE invoice_id=? AND status IN ('pending','failed')", [inv.id]).catch(() => {})
    await syncInvoiceJournal(req.params.cid, inv.id)    // takes the sale out of the accounts
    await invoiceAudit(req, inv, 'invoice.delete', { reason, previous_status: inv.status })
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: e.message }) }
})
app.post('/api/:cid/invoices/:id/restore', async (req, res) => {
  if (!await hasPerm(req, 'sales_delete')) return res.status(403).json({ error: 'Only an Admin can restore invoices' })
  const [[inv]] = await pool.query(`SELECT id, invoice_number, status, status_before_delete, branch_id FROM invoices WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!inv) return res.status(404).json({ error: 'Not found' })
  if (inv.status !== 'deleted') return res.status(409).json({ error: 'This invoice is not deleted' })
  const back = ['posted', 'draft', 'void'].includes(inv.status_before_delete) ? inv.status_before_delete : 'posted'
  try {
    await pool.query('UPDATE invoices SET status=?, status_before_delete=NULL, deleted_at=NULL, deleted_by=NULL, deleted_by_name=NULL, delete_reason=NULL WHERE id=? AND company_id=?',
      [back, inv.id, req.params.cid])
    await syncInvoiceJournal(req.params.cid, inv.id)
    await invoiceAudit(req, inv, 'invoice.restore', { status: back })
    res.json({ ok: true, status: back })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Invoice number format (Settings → Sequences)
app.get('/api/:cid/settings/numbering', async (req, res) => {
  const cid = req.params.cid
  const fmt = await getNumberFormat(pool, cid, 'invoice')
  const [[s]] = await pool.query('SELECT next_no FROM doc_sequences WHERE company_id=? AND branch_id=0 AND doc_type=?', [cid, 'invoice:' + fmt.prefix])
  const [[last]] = await pool.query("SELECT invoice_number FROM invoices WHERE company_id=? ORDER BY id DESC LIMIT 1", [cid])
  res.json({ invoice: { ...fmt, next: s ? Number(s.next_no) : null, last: last ? last.invoice_number : null } })
})
app.put('/api/:cid/settings/numbering', async (req, res) => {
  if (!await hasPerm(req, 'settings')) return res.status(403).json({ error: 'Not allowed' })
  const cid = req.params.cid, b = (req.body && req.body.invoice) || {}
  const prefix = String(b.prefix ?? '').trim()
  if (!/^[A-Za-z0-9\-\/]{0,12}$/.test(prefix)) return res.status(400).json({ error: 'Prefix: up to 12 letters, numbers, - or /' })
  const digits = parseInt(b.digits)
  if (!(digits >= 1 && digits <= 8)) return res.status(400).json({ error: 'Digits must be between 1 and 8' })
  const next = b.next === '' || b.next == null ? null : parseInt(b.next)
  if (next !== null && !(next >= 1 && next <= 99999999)) return res.status(400).json({ error: 'Next number must be 1 or more' })
  try {
    const [[r]] = await pool.query('SELECT number_config FROM companies WHERE id=?', [cid])
    let cfg = {}; try { cfg = JSON.parse((r && r.number_config) || '{}') || {} } catch { cfg = {} }
    cfg.invoice = { prefix, digits }
    await pool.query('UPDATE companies SET number_config=? WHERE id=?', [JSON.stringify(cfg), cid])
    if (next !== null) await pool.query(
      'INSERT INTO doc_sequences (company_id, branch_id, doc_type, next_no) VALUES (?,0,?,?) ON DUPLICATE KEY UPDATE next_no=VALUES(next_no)',
      [cid, 'invoice:' + prefix, next])
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Invoice stats for ERP dashboard
app.get('/api/:cid/invoices/stats/summary', async (req, res) => {
  const cid = req.params.cid
  // UAE date (UTC+4) regardless of the DB server's timezone
  const uae = "DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 4 HOUR))"
  const b = bsql(req, 'branch_id')
  const [[today]]   = await pool.query(`SELECT COALESCE(SUM(total),0) AS amount, COUNT(*) AS count FROM invoices WHERE company_id=?${b} AND issue_date=${uae} AND status='posted'`, [cid])
  const [[month]]   = await pool.query(`SELECT COALESCE(SUM(total),0) AS amount FROM invoices WHERE company_id=?${b} AND MONTH(issue_date)=MONTH(${uae}) AND YEAR(issue_date)=YEAR(${uae}) AND status='posted'`, [cid])
  const [[vatMonth]]= await pool.query(`SELECT COALESCE(SUM(vat_amount),0) AS amount FROM invoices WHERE company_id=?${b} AND MONTH(issue_date)=MONTH(${uae}) AND YEAR(issue_date)=YEAR(${uae}) AND status='posted'`, [cid])
  const [[custCount]]= await pool.query(`SELECT COUNT(*) AS count FROM customers WHERE company_id=?${cbsql(req, 'branch_id')}`, [cid])
  res.json({
    todayAmount:   parseFloat(today.amount),
    todayCount:    today.count,
    monthAmount:   parseFloat(month.amount),
    vatMonth:      parseFloat(vatMonth.amount),
    customerCount: custCount.count,
  })
})

// ─── APPLICATIONS ──────────────────────────────────────────
app.get('/api/:cid/applications', async (req, res) => {
  const { status } = req.query
  let sql = `SELECT a.*, c.name AS customer_full_name FROM applications a
             LEFT JOIN customers c ON a.customer_id=c.id WHERE a.company_id=?${bsql(req, 'a.branch_id')}`
  const params = [req.params.cid]
  if (status) { sql += ' AND a.status=?'; params.push(status) }
  sql += ' ORDER BY a.created_at DESC'
  const [rows] = await pool.query(sql, params)
  res.json(rows)
})

app.post('/api/:cid/applications', async (req, res) => {
  const { customer_id, customer_name, service_type, priority, govt_fee, service_fee, notes, assigned_to, expected_date } = req.body
  // Customer (who asked), Beneficiary (who it is for), Invoice To (who pays) — beneficiary and payer default to the customer
  const names = await customerNames(req.params.cid, [customer_id, req.body.beneficiary_id, req.body.invoice_to_id])
  const known = v => { const n = parseInt(v); return names.has(n) ? n : null }
  const benId = known(req.body.beneficiary_id) || known(customer_id)
  const payId = known(req.body.invoice_to_id) || known(customer_id)
  const benName = benId ? names.get(benId) : (customer_name || null)
  let branchId
  try { branchId = await writeBranchId(req, req.params.cid, { strict: true }) } catch (e) { return sendBranchError(res, e) }
  const nextAppNumber = () => nextDocNumber(pool, req.params.cid, branchId, 'application')
  let ref = await nextAppNumber()
  let r
  for (let attempt = 0; ; attempt++) {
    try {
      ;[r] = await pool.query(
        `INSERT INTO applications (company_id,branch_id,app_number,customer_id,customer_name,service_type,priority,govt_fee,service_fee,notes,assigned_to,expected_date,
           beneficiary_id,beneficiary_name,invoice_to_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [req.params.cid, branchId, ref, customer_id||null, customer_name||null, service_type, priority||'normal', govt_fee||0, service_fee||0, notes||null, assigned_to||null, expected_date||null,
         benId, benName, payId])
      break
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY' && attempt < 5) { ref = await nextAppNumber(); continue }
      return res.status(500).json({ error: e.message })
    }
  }
  const [[row]] = await pool.query('SELECT * FROM applications WHERE id=?', [r.insertId])
  res.status(201).json(row)
})

app.patch('/api/:cid/applications/:id', async (req, res) => {
  const { status, note, changed_by, govt_ref, assigned_to, expected_date } = req.body
  const [[old]] = await pool.query(`SELECT status FROM applications WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!old) return res.status(404).json({ error: 'Application not found' })
  await pool.query(
    `UPDATE applications SET status=COALESCE(?,status),
      govt_ref=COALESCE(?,govt_ref),
      assigned_to=COALESCE(?,assigned_to),
      expected_date=COALESCE(?,expected_date),
      submitted_at=IF(? = 'submitted' AND submitted_at IS NULL, NOW(), submitted_at),
      completed_at=IF(? = 'completed' AND completed_at IS NULL, NOW(), completed_at),
      updated_at=NOW()
     WHERE id=? AND company_id=?`,
    [status||null, govt_ref||null, assigned_to||null, expected_date||null, status||null, status||null, req.params.id, req.params.cid])
  if (status && status !== old.status) {
    // changed_by must be a real user id (foreign key); anything else is stored as unknown
    let by = null
    if (Number.isInteger(Number(changed_by)) && Number(changed_by) > 0) {
      const [[u]] = await pool.query('SELECT id FROM users WHERE id=?', [Number(changed_by)])
      if (u) by = u.id
    }
    await pool.query(
      'INSERT INTO application_history (application_id,from_status,to_status,note,changed_by) VALUES (?,?,?,?,?)',
      [req.params.id, old.status, status, note||null, by])
  }
  const [[row]] = await pool.query('SELECT * FROM applications WHERE id=?', [req.params.id])
  res.json(row)
})

// ─── ACCOUNTING ────────────────────────────────────────────
app.post('/api/:cid/accounts', async (req, res) => {
  const { code, name, type } = req.body
  if (!code || !name || !type) return res.status(400).json({ error: 'code, name, type required' })
  try {
    const [r] = await pool.query(
      'INSERT INTO chart_of_accounts (company_id,code,name,type) VALUES (?,?,?,?)',
      [req.params.cid, code, name, type])
    const [[row]] = await pool.query('SELECT * FROM chart_of_accounts WHERE id=?', [r.insertId])
    res.status(201).json(row)
  } catch(e) {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Account code already exists' })
    throw e
  }
})

// Journal — with full lines
app.get('/api/:cid/journal', async (req, res) => {
  const [entries] = await pool.query(
    `SELECT * FROM journal_entries WHERE company_id=?${bsql(req, 'branch_id')} ORDER BY entry_date DESC, id DESC LIMIT 100`,
    [req.params.cid])
  if (!entries.length) return res.json([])
  const ids = entries.map(e => e.id)
  const [lines] = await pool.query(
    `SELECT jl.*, ca.code, ca.name AS account_name FROM journal_lines jl
     JOIN chart_of_accounts ca ON jl.account_id=ca.id
     WHERE jl.je_id IN (?)`, [ids])
  const lineMap = {}
  lines.forEach(l => { if (!lineMap[l.je_id]) lineMap[l.je_id] = []; lineMap[l.je_id].push(l) })
  res.json(entries.map(e => ({ ...e, lines: lineMap[e.id] || [] })))
})

app.post('/api/:cid/journal', async (req, res) => {
  const { description, entry_date, reference, lines } = req.body
  if (!lines?.length) return res.status(400).json({ error: 'lines required' })
  const totalDebit  = lines.reduce((s, l) => s + parseFloat(l.debit  || 0), 0)
  const totalCredit = lines.reduce((s, l) => s + parseFloat(l.credit || 0), 0)
  if (Math.abs(totalDebit - totalCredit) > 0.01) return res.status(400).json({ error: 'Debits must equal credits' })
  let branchId
  try { branchId = await writeBranchId(req, req.params.cid, { strict: true }) } catch (e) { return sendBranchError(res, e) }
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const [[{jeNum}]] = await conn.query(
      "SELECT CONCAT('JE-', LPAD(COALESCE(MAX(id),0)+1,4,'0')) AS jeNum FROM journal_entries WHERE company_id=?",
      [req.params.cid])
    const [r] = await conn.query(
      'INSERT INTO journal_entries (company_id,branch_id,je_number,description,entry_date,reference,status) VALUES (?,?,?,?,?,?,\'posted\')',
      [req.params.cid, branchId, jeNum, description, entry_date, reference||null])
    const lineVals = lines.map(l => [r.insertId, l.account_id, l.description||null, parseFloat(l.debit||0), parseFloat(l.credit||0)])
    await conn.query('INSERT INTO journal_lines (je_id,account_id,description,debit,credit) VALUES ?', [lineVals])
    await conn.commit()
    const [[je]] = await conn.query('SELECT * FROM journal_entries WHERE id=?', [r.insertId])
    const [jlines] = await conn.query(
      'SELECT jl.*,ca.code,ca.name AS account_name FROM journal_lines jl JOIN chart_of_accounts ca ON jl.account_id=ca.id WHERE jl.je_id=?',
      [r.insertId])
    res.status(201).json({ ...je, lines: jlines })
  } catch(e) {
    await conn.rollback()
    res.status(500).json({ error: e.message })
  } finally {
    conn.release()
  }
})

// ─── EXPENSES ──────────────────────────────────────────────
app.get('/api/:cid/expenses', async (req, res) => {
  const { from, to } = req.query
  let sql = 'SELECT * FROM expenses WHERE company_id=?' + bsql(req, 'branch_id')
  const params = [req.params.cid]
  if (from) { sql += ' AND expense_date>=?'; params.push(from) }
  if (to)   { sql += ' AND expense_date<=?'; params.push(to) }
  sql += ' ORDER BY expense_date DESC, id DESC LIMIT 200'
  const [rows] = await pool.query(sql, params)
  res.json(rows)
})

app.post('/api/:cid/expenses', async (req, res) => {
  const { expense_date, category, description, amount, vat_input, supplier, reference, account_id } = req.body
  if (!description || !amount) return res.status(400).json({ error: 'description and amount required' })
  let branchId
  try { branchId = await writeBranchId(req, req.params.cid, { strict: true }) } catch (e) { return sendBranchError(res, e) }
  const [r] = await pool.query(
    'INSERT INTO expenses (company_id,branch_id,expense_date,category,description,amount,vat_input,supplier,reference,account_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [req.params.cid, branchId, expense_date||new Date().toISOString().slice(0,10), category||'General',
     description, amount, vat_input||0, supplier||null, reference||null, account_id||null])
  await syncExpenseJournal(req.params.cid, r.insertId)
  const [[row]] = await pool.query('SELECT * FROM expenses WHERE id=?', [r.insertId])
  res.status(201).json(row)
})

app.patch('/api/:cid/expenses/:id', async (req, res) => {
  const allowed = ['expense_date','category','description','amount','vat_input','supplier','reference','account_id']
  const updates = {}
  allowed.forEach(k => { if (req.body[k] !== undefined) updates[k] = req.body[k] })
  if (!Object.keys(updates).length) return res.status(400).json({ error: 'Nothing to update' })
  const [[mine]] = await pool.query(`SELECT id FROM expenses WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!mine) return res.status(404).json({ error: 'Not found' })
  const fields = Object.keys(updates).map(k => `${k}=?`).join(',')
  await pool.query(`UPDATE expenses SET ${fields} WHERE id=? AND company_id=?`, [...Object.values(updates), req.params.id, req.params.cid])
  await syncExpenseJournal(req.params.cid, req.params.id)
  const [[row]] = await pool.query('SELECT * FROM expenses WHERE id=?', [req.params.id])
  res.json(row)
})

app.delete('/api/:cid/expenses/:id', async (req, res) => {
  const [[mine]] = await pool.query(`SELECT id FROM expenses WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!mine) return res.status(404).json({ error: 'Not found' })
  await removeExpenseJournal(req.params.cid, req.params.id)
  await pool.query('DELETE FROM expenses WHERE id=? AND company_id=?', [req.params.id, req.params.cid])
  res.json({ ok: true })
})

// Accounting summary (AR, cash totals)
app.get('/api/:cid/accounting/summary', async (req, res) => {
  const cid = req.params.cid
  const b = bsql(req, 'branch_id')
  const [[ar]] = await pool.query(
    `SELECT COALESCE(SUM(total),0) AS total FROM invoices WHERE company_id=?${b} AND status='posted'`, [cid])
  const [[paid]] = await pool.query(
    `SELECT COALESCE(SUM(total),0) AS total FROM invoices WHERE company_id=?${b} AND status='posted' AND payment_method IN ('cash','card','bank_transfer')`, [cid])
  const [[expTotal]] = await pool.query(
    `SELECT COALESCE(SUM(amount),0) AS total, COALESCE(SUM(vat_input),0) AS vat FROM expenses WHERE company_id=?${b}`, [cid])
  const [[vatOut]] = await pool.query(
    `SELECT COALESCE(SUM(vat_amount),0) AS vat FROM invoices WHERE company_id=?${b} AND status='posted'`, [cid])
  res.json({
    arTotal:    parseFloat(ar.total),
    paidTotal:  parseFloat(paid.total),
    expTotal:   parseFloat(expTotal.total),
    inputVat:   parseFloat(expTotal.vat),
    outputVat:  parseFloat(vatOut.vat),
  })
})

// VAT by TRN: a branch with its own TRN files its own return; the others file under the company's TRN.
app.get('/api/:cid/vat/by-trn', async (req, res) => {
  const cid = req.params.cid
  const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))
  const now = new Date()
  const from = isDate(req.query.from) ? req.query.from : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
  const to = isDate(req.query.to) ? req.query.to : now.toISOString().slice(0, 10)
  const [[co]] = await pool.query('SELECT name, trn FROM companies WHERE id=?', [cid])
  const [branches] = await pool.query(`SELECT id, name, code, trn, legal_name FROM branches WHERE company_id=?${bsql(req, 'id')}`, [cid])
  const [sales] = await pool.query(
    `SELECT branch_id, COUNT(*) AS n, COALESCE(SUM(subtotal),0) AS net, COALESCE(SUM(vat_amount),0) AS vat FROM invoices
     WHERE company_id=?${bsql(req, 'branch_id')} AND status='posted' AND issue_date BETWEEN ? AND ? GROUP BY branch_id`, [cid, from, to])
  const [buys] = await pool.query(
    `SELECT branch_id, COALESCE(SUM(amount),0) AS net, COALESCE(SUM(vat_input),0) AS vat FROM expenses
     WHERE company_id=?${bsql(req, 'branch_id')} AND expense_date BETWEEN ? AND ? GROUP BY branch_id`, [cid, from, to])
  const groups = new Map()
  const groupOf = b => {
    const key = b && b.trn ? b.trn : (co.trn || 'company')
    if (!groups.has(key)) groups.set(key, { trn: b && b.trn ? b.trn : (co.trn || null), name: b && b.trn ? (b.legal_name || `${co.name} – ${b.name}`) : co.name,
      own_trn: !!(b && b.trn), branches: [], invoices: 0, sales_net: 0, output_vat: 0, purchases_net: 0, input_vat: 0 })
    return groups.get(key)
  }
  const byId = new Map(branches.map(b => [b.id, b]))
  for (const b of branches) groupOf(b).branches.push(b.code)
  for (const s of sales) { const g = groupOf(byId.get(s.branch_id)); g.invoices += s.n; g.sales_net += +s.net; g.output_vat += +s.vat }
  for (const e of buys) { const g = groupOf(byId.get(e.branch_id)); g.purchases_net += +e.net; g.input_vat += +e.vat }
  const r2 = n => Math.round(n * 100) / 100
  res.json({ from, to, groups: [...groups.values()].map(g => ({ ...g, sales_net: r2(g.sales_net), output_vat: r2(g.output_vat),
    purchases_net: r2(g.purchases_net), input_vat: r2(g.input_vat), net_vat: r2(g.output_vat - g.input_vat) })) })
})

// ─── LEADS ─────────────────────────────────────────────────
app.get('/api/:cid/leads', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT * FROM leads WHERE company_id=?${bsql(req, 'branch_id')} ORDER BY created_at DESC`, [req.params.cid])
  res.json(rows)
})

app.post('/api/:cid/leads', async (req, res) => {
  const { name, phone, email, company_name, source, notes } = req.body
  if (!name) return res.status(400).json({ error: 'Name required' })
  const branchId = await writeBranchId(req, req.params.cid)
  const [r] = await pool.query(
    'INSERT INTO leads (company_id,branch_id,name,phone,email,company_name,source,notes) VALUES (?,?,?,?,?,?,?,?)',
    [req.params.cid, branchId, name, phone||null, email||null, company_name||null, source||'walk_in', notes||null])
  res.status(201).json({ id: r.insertId })
})

app.patch('/api/:cid/leads/:id', async (req, res) => {
  const { name, phone, email, company_name, source, notes } = req.body
  await pool.query(
    `UPDATE leads SET name=?,phone=?,email=?,company_name=?,source=?,notes=? WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`,
    [name, phone||null, email||null, company_name||null, source||'walk_in', notes||null, req.params.id, req.params.cid])
  res.json({ ok: true })
})

app.delete('/api/:cid/leads/:id', async (req, res) => {
  await pool.query(`DELETE FROM leads WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  res.json({ ok: true })
})

// ─── QUOTATIONS ─────────────────────────────────────────────
app.get('/api/:cid/quotations', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT * FROM quotations WHERE company_id=?${bsql(req, 'branch_id')} ORDER BY created_at DESC`, [req.params.cid])
  res.json(rows)
})

app.get('/api/:cid/quotations/:id', async (req, res) => {
  const [[q]] = await pool.query(`SELECT * FROM quotations WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!q) return res.status(404).json({ error: 'Not found' })
  const [lines] = await pool.query('SELECT * FROM quotation_lines WHERE quotation_id=?', [q.id])
  res.json({ ...q, lines })
})

// Quotation totals, worked out the same way as a POS sale: the discount comes off the VAT-able (5%) lines and VAT is charged
// on what is left; government fees and other 0% lines are never discounted or taxed.
function quoteTotals(lines, discount) {
  let subtotal = 0, taxable = 0
  for (const l of lines) {
    const la = (parseFloat(l.quantity) || 0) * (parseFloat(l.unit_price) || 0)
    subtotal += la
    if ((l.vat_category || 'S') === 'S') taxable += la
  }
  const disc = Math.min(Math.max(parseFloat(discount) || 0, 0), taxable)
  const vat_amount = Math.round((taxable - disc) * 0.05 * 100) / 100
  return { subtotal, discount: disc, vat_amount, total: Math.round((subtotal - disc + vat_amount) * 100) / 100 }
}

app.post('/api/:cid/quotations', async (req, res) => {
  const cid = req.params.cid
  const { lead_id, lead_name, lead_phone, lead_email, lead_company,
          issue_date, valid_until, notes, lines = [], discount_amt = 0, created_by, terms_text, status } = req.body
  const refs = await saleRefs(cid, { account_id: req.body.customer_id, invoice_to_id: req.body.invoice_to_id }, lines)

  let branchId
  try { branchId = await writeBranchId(req, cid, { strict: true }) } catch (e) { return sendBranchError(res, e) }
  const nextQuoteNumber = () => nextDocNumber(pool, cid, branchId, 'quotation')
  let quote_number = await nextQuoteNumber()

  const { subtotal, vat_amount, total, discount: disc } = quoteTotals(lines, discount_amt)

  let r
  for (let attempt = 0; ; attempt++) {
    try {
      ;[r] = await pool.query(
        `INSERT INTO quotations (company_id,branch_id,quote_number,lead_id,lead_name,lead_phone,lead_email,lead_company,
          issue_date,valid_until,subtotal,discount_amt,vat_amount,total,notes,terms_text,status,created_by,customer_id,invoice_to_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [cid, branchId, quote_number, lead_id||null, lead_name||null, lead_phone||null, lead_email||null, lead_company||null,
         issue_date, valid_until||null, subtotal, disc, vat_amount, total, notes||null, terms_text||null,
         ['draft','sent'].includes(status) ? status : 'draft', created_by||null, refs.account_id, refs.invoice_to_id])
      break
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY' && attempt < 5) { quote_number = await nextQuoteNumber(); continue }
      return res.status(500).json({ error: e.message })
    }
  }

  const qid = r.insertId
  for (const l of lines) {
    const la = parseFloat(l.quantity) * parseFloat(l.unit_price)
    const va = l.vat_category === 'S' ? la * 0.05 : 0
    await pool.query(
      `INSERT INTO quotation_lines (quotation_id,service_id,description,quantity,unit_price,vat_category,vat_rate,line_amount,vat_amount,beneficiary_id,beneficiary_name)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [qid, l.service_id||null, l.description, l.quantity, l.unit_price, l.vat_category||'S',
       l.vat_category==='S'?0.05:0, la, va, ...refs.line(l)])
  }
  res.status(201).json({ id: qid, quote_number })
})

app.patch('/api/:cid/quotations/:id', async (req, res) => {
  const { status, invoice_id, lead_name, lead_phone, lead_email, lead_company,
          issue_date, valid_until, notes, discount_amt, lines, terms_text } = req.body
  const fields = [], vals = []
  if (status       !== undefined) { fields.push('status=?');       vals.push(status) }
  if (invoice_id   !== undefined) { fields.push('invoice_id=?');   vals.push(invoice_id) }
  if (lead_name    !== undefined) { fields.push('lead_name=?');    vals.push(lead_name) }
  if (lead_phone   !== undefined) { fields.push('lead_phone=?');   vals.push(lead_phone) }
  if (lead_email   !== undefined) { fields.push('lead_email=?');   vals.push(lead_email) }
  if (lead_company !== undefined) { fields.push('lead_company=?'); vals.push(lead_company) }
  if (issue_date   !== undefined && issue_date) { fields.push('issue_date=?'); vals.push(issue_date) }
  if (valid_until  !== undefined) { fields.push('valid_until=?');  vals.push(valid_until || null) }
  if (notes        !== undefined) { fields.push('notes=?');        vals.push(notes) }
  if (terms_text   !== undefined) { fields.push('terms_text=?');   vals.push(terms_text || null) }
  const refs = await saleRefs(req.params.cid, { account_id: req.body.customer_id, invoice_to_id: req.body.invoice_to_id }, lines || [])
  if (req.body.customer_id !== undefined) { fields.push('customer_id=?', 'invoice_to_id=?'); vals.push(refs.account_id, refs.invoice_to_id) }
  const [[mine]] = await pool.query(`SELECT id FROM quotations WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!mine) return res.status(404).json({ error: 'Not found' })

  if (lines !== undefined) {
    const t = quoteTotals(lines, discount_amt)
    await pool.query('DELETE FROM quotation_lines WHERE quotation_id=?', [req.params.id])
    for (const l of lines) {
      const la = parseFloat(l.quantity) * parseFloat(l.unit_price)
      const va = l.vat_category === 'S' ? la * 0.05 : 0
      await pool.query(
        `INSERT INTO quotation_lines (quotation_id,service_id,description,quantity,unit_price,vat_category,vat_rate,line_amount,vat_amount,beneficiary_id,beneficiary_name)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [req.params.id, l.service_id||null, l.description, l.quantity, l.unit_price,
         l.vat_category||'S', l.vat_category==='S'?0.05:0, la, va, ...refs.line(l)])
    }
    fields.push('subtotal=?','vat_amount=?','total=?','discount_amt=?')
    vals.push(t.subtotal, t.vat_amount, t.total, t.discount)
  }

  if (fields.length) {
    vals.push(req.params.id, req.params.cid)
    await pool.query(`UPDATE quotations SET ${fields.join(',')} WHERE id=? AND company_id=?`, vals)
  }
  res.json({ ok: true })
})

// Quotation terms & conditions templates, shared by the company
app.get('/api/:cid/terms-templates', async (req, res) => {
  const [[r]] = await pool.query('SELECT terms_templates FROM companies WHERE id=?', [req.params.cid])
  let arr = []; try { arr = JSON.parse((r && r.terms_templates) || '[]') } catch (_) {}
  res.json(Array.isArray(arr) ? arr : [])
})
app.put('/api/:cid/terms-templates', async (req, res) => {
  if (!await hasPerm(req, 'quotations') && !await hasPerm(req, 'settings')) return res.status(403).json({ error: 'Not allowed' })
  const list = Array.isArray(req.body) ? req.body : []
  const clean = list.slice(0, 50).map(t => ({ id: Number(t.id) || Date.now(), name: String(t.name || '').trim().slice(0, 100), body: String(t.body || '').slice(0, 8000) })).filter(t => t.name && t.body)
  await pool.query('UPDATE companies SET terms_templates=? WHERE id=?', [JSON.stringify(clean), req.params.cid])
  res.json(clean)
})

app.delete('/api/:cid/quotations/:id', async (req, res) => {
  const [[mine]] = await pool.query(`SELECT id FROM quotations WHERE id=? AND company_id=?${bsql(req, 'branch_id')}`, [req.params.id, req.params.cid])
  if (!mine) return res.status(404).json({ error: 'Not found' })
  await pool.query('DELETE FROM quotation_lines WHERE quotation_id=?', [req.params.id])
  await pool.query('DELETE FROM quotations WHERE id=? AND company_id=?', [req.params.id, req.params.cid])
  res.json({ ok: true })
})

// ─── VAT / E-INVOICE ───────────────────────────────────────
app.get('/api/:cid/einvoice/queue', async (req, res) => {
  const [rows] = await pool.query(`
    SELECT q.*, i.invoice_number, i.total, i.customer_name, b.code AS branch_code, b.trn AS branch_trn
    FROM einvoice_queue q JOIN invoices i ON q.invoice_id=i.id LEFT JOIN branches b ON b.id=i.branch_id
    WHERE q.company_id=?${bsql(req, 'i.branch_id')} ORDER BY q.created_at DESC`, [req.params.cid])
  res.json(rows)
})

app.get('/api/:cid/einvoice/logs', async (req, res) => {
  const [rows] = await pool.query(
    'SELECT * FROM einvoice_logs WHERE company_id=? ORDER BY created_at DESC LIMIT 100',
    [req.params.cid])
  res.json(rows)
})

app.post('/api/:cid/einvoice/queue', async (req, res) => {
  const { invoice_id } = req.body
  const [r] = await pool.query(
    'INSERT INTO einvoice_queue (company_id,invoice_id,status,attempts) VALUES (?,?,\'pending\',0)',
    [req.params.cid, invoice_id])
  await pool.query(
    "UPDATE invoices SET einvoice_status='queued' WHERE id=?", [invoice_id])
  res.status(201).json({ id: r.insertId })
})

// ─── E-INVOICE SETTINGS (per company: Peppol ID + ASP API) ──
await pool.query(`CREATE TABLE IF NOT EXISTS einvoice_settings (
  company_id     INT PRIMARY KEY,
  mode           ENUM('sandbox','production') NOT NULL DEFAULT 'sandbox',
  peppol_id      VARCHAR(100),
  asp_name       VARCHAR(120),
  base_url       VARCHAR(255),
  client_id      VARCHAR(255),
  client_secret  VARCHAR(255),
  updated_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id)
)`)

async function getEinvSettings(cid) {
  const [[r]] = await pool.query('SELECT * FROM einvoice_settings WHERE company_id=?', [cid])
  return r || { company_id: +cid, mode: 'sandbox', peppol_id: null, asp_name: null, base_url: null, client_id: null, client_secret: null }
}
// Secrets are never returned to the browser
function publicEinv(r) {
  return { mode: r.mode, peppol_id: r.peppol_id || '', asp_name: r.asp_name || '', base_url: r.base_url || '',
           client_id: r.client_id || '', has_client_secret: !!r.client_secret, updated_at: r.updated_at || null }
}
function einvMissing(r) {
  const m = []
  if (!r.peppol_id)      m.push('Peppol ID')
  if (!r.base_url)       m.push('API base URL')
  if (!r.client_id)      m.push('Client ID')
  if (!r.client_secret)  m.push('Client secret')
  return m
}

app.get('/api/:cid/einvoice/settings', async (req, res) => {
  res.json(publicEinv(await getEinvSettings(req.params.cid)))
})

app.put('/api/:cid/einvoice/settings', async (req, res) => {
  const cid = req.params.cid
  const b = req.body || {}
  const cur = await getEinvSettings(cid)
  const mode = b.mode === 'production' ? 'production' : 'sandbox'
  const next = {
    mode,
    peppol_id: (b.peppol_id ?? cur.peppol_id ?? '').toString().trim() || null,
    asp_name:  (b.asp_name  ?? cur.asp_name  ?? '').toString().trim() || null,
    base_url:  (b.base_url  ?? cur.base_url  ?? '').toString().trim() || null,
    client_id: (b.client_id ?? cur.client_id ?? '').toString().trim() || null,
    // blank secret = keep the saved one
    client_secret: (b.client_secret && b.client_secret.toString().trim()) ? b.client_secret.toString().trim() : cur.client_secret,
  }
  if (next.base_url && !/^https:\/\//i.test(next.base_url)) return res.status(400).json({ error: 'API base URL must start with https://' })
  if (next.peppol_id && !/^[A-Za-z0-9:._-]{3,100}$/.test(next.peppol_id)) return res.status(400).json({ error: 'Peppol ID may only contain letters, digits and : . _ -' })
  if (mode === 'production') {
    const miss = einvMissing(next)
    if (miss.length) return res.status(400).json({ error: 'Production mode needs: ' + miss.join(', ') })
  }
  await pool.query(
    `INSERT INTO einvoice_settings (company_id,mode,peppol_id,asp_name,base_url,client_id,client_secret)
     VALUES (?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE mode=VALUES(mode), peppol_id=VALUES(peppol_id), asp_name=VALUES(asp_name),
       base_url=VALUES(base_url), client_id=VALUES(client_id), client_secret=VALUES(client_secret)`,
    [cid, next.mode, next.peppol_id, next.asp_name, next.base_url, next.client_id, next.client_secret])
  res.json(publicEinv(await getEinvSettings(cid)))
})

// Connection test: sandbox always OK; production checks config + that the ASP host answers (no credentials sent)
app.post('/api/:cid/einvoice/test', async (req, res) => {
  const r = await getEinvSettings(req.params.cid)
  if (r.mode !== 'production') return res.json({ ok: true, mode: 'sandbox', message: 'Sandbox mode — built-in mock ASP is reachable' })
  const miss = einvMissing(r)
  if (miss.length) return res.status(400).json({ ok: false, error: 'Missing: ' + miss.join(', ') })
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000)
    const resp = await fetch(r.base_url, { method: 'GET', signal: ctl.signal }); clearTimeout(t)
    res.json({ ok: true, mode: 'production', message: `ASP host reachable (HTTP ${resp.status}). Credentials are not verified by this check.` })
  } catch (e) {
    res.status(502).json({ ok: false, error: 'Cannot reach ' + r.base_url + ' — ' + (e.name === 'AbortError' ? 'timed out' : e.message) })
  }
})

// Submit: company's own mode decides. Sandbox = mock clearance. Production = needs a live ASP adapter (not implemented yet).
app.post('/api/:cid/einvoice/submit/:qid', async (req, res) => {
  const { cid, qid } = req.params
  const [[q]] = await pool.query('SELECT * FROM einvoice_queue WHERE id=? AND company_id=?', [qid, cid])
  if (!q) return res.status(404).json({ error: 'Queue item not found' })
  const cfg = await getEinvSettings(cid)

  if (cfg.mode === 'production') {
    const miss = einvMissing(cfg)
    const msg = miss.length
      ? 'Production submission blocked — missing: ' + miss.join(', ')
      : `Production submission to ${cfg.asp_name || cfg.base_url} is not available yet: the live ASP adapter has not been built for this provider`
    await pool.query("UPDATE einvoice_queue SET status='failed', last_attempt=NOW(), attempts=attempts+1 WHERE id=?", [qid])
    await pool.query("UPDATE invoices SET einvoice_status='failed' WHERE id=?", [q.invoice_id])
    await pool.query("INSERT INTO einvoice_logs (company_id,invoice_id,level,message) VALUES (?,?,'ERROR',?)", [cid, q.invoice_id, msg])
    return res.status(409).json({ error: msg })
  }

  const uuid = 'ZTC-' + Math.random().toString(36).slice(2, 10).toUpperCase()
  await pool.query(
    "UPDATE einvoice_queue SET status='cleared', asp_uuid=?, last_attempt=NOW(), attempts=attempts+1 WHERE id=?", [uuid, qid])
  await pool.query("UPDATE invoices SET einvoice_status='cleared', einvoice_uuid=? WHERE id=?", [uuid, q.invoice_id])
  await pool.query(
    "INSERT INTO einvoice_logs (company_id,invoice_id,level,message) VALUES (?,?,'INFO',?)",
    [cid, q.invoice_id, `CLEARED — UUID: ${uuid} (sandbox mock)${cfg.peppol_id ? ' · Peppol ID ' + cfg.peppol_id : ''}`])
  res.json({ uuid, status: 'cleared' })
})

// ─── START ──────────────────────────────────────────────────
const PORT = process.env.PORT || 5000
app.listen(PORT, () => console.log(`✅ ALNOOR API running on http://localhost:${PORT}`))
