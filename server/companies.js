// Company accounts: staff under a company, opening balance, payments received on account,
// the company statement and the all-companies summary.
//
// A company is a customer with customer_type='company'. Its staff are customers whose parent_id is the company.
// A company's bills are invoices with bill_company_id = the company, or made out to the company or one of its staff.
// Balance due = opening balance + bills put on the company account (payment_method='customer_credit') − payments received.
import pool from './db.js'
import { bsql, cbsql, writeBranchId, sendBranchError } from './branches.js'
import { hasPerm } from './auth.js'
import { syncPaymentJournal, removePaymentJournal } from './accounting.js'
import { profileUpdates, setEmployer, today } from './customer-core.js'
import { syncIdDocuments, syncLegacyId, cleanDate } from './ids.js'

const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0 }
const r2 = v => Math.round(v * 100) / 100
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '')
const METHODS = ['cash', 'bank_transfer', 'cheque', 'card']

async function loadCompany(req, id) {
  const [[co]] = await pool.query(
    `SELECT id, name, phone, email, trn, notes, branch_id, opening_balance, DATE_FORMAT(opening_date,'%Y-%m-%d') AS opening_date
       FROM customers WHERE id=? AND company_id=? AND customer_type='company'${cbsql(req, 'branch_id')}`, [id, req.params.cid])
  return co || null
}
// current staff, then people who used to work there
async function staffOf(cid, coId) {
  const [rows] = await pool.query(
    `SELECT c.id, c.name, c.phone, c.is_active, 1 AS current FROM customers c WHERE c.company_id=? AND c.parent_id=?
     UNION
     SELECT c.id, c.name, c.phone, c.is_active, 0 AS current FROM customer_staff s JOIN customers c ON c.id=s.staff_id
      WHERE s.company_id=? AND s.employer_id=? AND (c.parent_id IS NULL OR c.parent_id<>?)
     ORDER BY current DESC, name`, [cid, coId, cid, coId, coId])
  const seen = new Set()
  return rows.filter(r => !seen.has(r.id) && seen.add(r.id)).map(r => ({ ...r, is_active: !!r.is_active, current: !!r.current }))
}
// invoices that belong to the company: its account (who asked) or paid by it. Fixed when billed, so a transfer does not move them.
const OWN = '(i.account_id=? OR i.invoice_to_id=? OR i.bill_company_id=?)'
const ownP = id => [id, id, id]
// on the company's account = it pays, and the bill was put on account
const ON_ACC = "COALESCE(i.invoice_to_id, i.bill_company_id)=? AND i.payment_method='customer_credit'"

async function audit(req, action, target, meta) {
  try {
    await pool.query('INSERT INTO audit_logs (user_id,company_id,action,target,ip_address,result,meta) VALUES (?,?,?,?,?,?,?)',
      [req.auth.userId || null, req.params.cid, action, target, req.ip || null, 'success', JSON.stringify(meta || {})])
  } catch (e) { console.error('company audit', e.message) }
}

export function registerCompanies(app) {

  // ── all companies: staff, billed, received, balance, expiring documents ──
  app.get('/api/:cid/companies', async (req, res) => {
    const cid = req.params.cid
    try {
      const [cos] = await pool.query(
        `SELECT c.id, c.name, c.phone, c.email, c.trn, c.opening_balance, DATE_FORMAT(c.opening_date,'%Y-%m-%d') AS opening_date,
                c.is_active, DATE_FORMAT(c.trade_license_expiry,'%Y-%m-%d') AS trade_license_expiry,
                (SELECT COUNT(*) FROM customers s WHERE s.parent_id=c.id AND s.company_id=c.company_id AND s.is_active=1) AS staff
           FROM customers c WHERE c.company_id=? AND c.customer_type='company'${cbsql(req, 'c.branch_id')} ORDER BY c.name`, [cid])
      // every posted invoice, credited to the company that asked for it (account); on-account part to the company that pays
      const [inv] = await pool.query(
        `SELECT COALESCE(i.account_id, i.bill_company_id, i.customer_id) AS co, SUM(i.total) AS total, COUNT(*) AS n,
                MAX(DATE_FORMAT(i.issue_date,'%Y-%m-%d')) AS last_date
           FROM invoices i
          WHERE i.company_id=? AND i.status='posted'${bsql(req, 'i.branch_id')}
          GROUP BY co`, [cid])
      const [acc] = await pool.query(
        `SELECT COALESCE(i.invoice_to_id, i.bill_company_id) AS co, SUM(i.total) AS total
           FROM invoices i
          WHERE i.company_id=? AND i.status='posted' AND i.payment_method='customer_credit'${bsql(req, 'i.branch_id')}
          GROUP BY co`, [cid])
      const [pay] = await pool.query(
        `SELECT customer_id AS co, SUM(amount) AS paid, MAX(DATE_FORMAT(pay_date,'%Y-%m-%d')) AS last_paid
           FROM customer_payments WHERE company_id=?${bsql(req, 'branch_id')} GROUP BY customer_id`, [cid])
      const [docs] = await pool.query(
        `SELECT COALESCE(c.parent_id, c.id) AS co, SUM(DATEDIFF(d.expires_at, CURDATE()) < 0) AS expired,
                SUM(DATEDIFF(d.expires_at, CURDATE()) BETWEEN 0 AND 30) AS expiring
           FROM documents d JOIN customers c ON c.id=d.customer_id
          WHERE d.company_id=? AND d.expires_at IS NOT NULL AND c.is_active=1${cbsql(req, 'c.branch_id')} GROUP BY co`, [cid])
      const invM = new Map(inv.map(r => [r.co, r])), accM = new Map(acc.map(r => [r.co, num(r.total)]))
      const payM = new Map(pay.map(p => [p.co, p])), docM = new Map(docs.map(d => [d.co, d]))
      const list = cos.map(c => {
        const row = invM.get(c.id)
        const billed = row ? num(row.total) : 0
        const onAcc = accM.get(c.id) || 0
        const p = payM.get(c.id), d = docM.get(c.id)
        const paid = p ? num(p.paid) : 0
        return {
          id: c.id, name: c.name, phone: c.phone, email: c.email, trn: c.trn, staff: c.staff, is_active: !!c.is_active,
          trade_license_expiry: c.trade_license_expiry,
          opening_balance: r2(num(c.opening_balance)), opening_date: c.opening_date,
          invoices: row ? row.n : 0, billed: r2(billed), on_account: r2(onAcc), paid_counter: r2(Math.max(0, billed - onAcc)),
          received: r2(paid), balance: r2(num(c.opening_balance) + onAcc - paid),
          last_invoice: row ? row.last_date : '', last_payment: p ? p.last_paid : null,
          docs_expired: d ? num(d.expired) : 0, docs_expiring: d ? num(d.expiring) : 0,
        }
      })
      const sum = k => r2(list.reduce((a, c) => a + c[k], 0))
      res.json({ companies: list, totals: { billed: sum('billed'), on_account: sum('on_account'), received: sum('received'), opening: sum('opening_balance'), balance: sum('balance') } })
    } catch (e) { console.error('companies', e); res.status(500).json({ error: e.message }) }
  })

  // ── one company's statement ──
  // ?from&to (dates) &category or &service_id (service type) &employee_id ('company' = billed to the company itself)
  app.get('/api/:cid/companies/:id/statement', async (req, res) => {
    const cid = req.params.cid
    try {
      const co = await loadCompany(req, req.params.id)
      if (!co) return res.status(404).json({ error: 'Company not found' })
      const staff = await staffOf(cid, co.id)
      const { from, to, category, service_id, employee_id } = req.query
      const f = isDate(from) ? from : null, t = isDate(to) ? to : null
      const bs = bsql(req, 'i.branch_id')

      // invoice list (all filters)
      let w = `i.company_id=? AND i.status='posted'${bs} AND ${OWN}`
      const p = [cid, ...ownP(co.id)]
      if (f) { w += ' AND i.issue_date>=?'; p.push(f) }
      if (t) { w += ' AND i.issue_date<=?'; p.push(t) }
      // employee = the beneficiary of a line (or, for older bills, the person on the bill)
      if (employee_id === 'company') { w += ' AND NOT EXISTS (SELECT 1 FROM invoice_lines bl WHERE bl.invoice_id=i.id AND bl.beneficiary_id IS NOT NULL AND bl.beneficiary_id<>?)'; p.push(co.id) }
      else if (parseInt(employee_id)) { w += ' AND (EXISTS (SELECT 1 FROM invoice_lines bl WHERE bl.invoice_id=i.id AND bl.beneficiary_id=?) OR i.customer_id=?)'; p.push(parseInt(employee_id), parseInt(employee_id)) }
      let lineW = ''
      const lineP = []
      if (parseInt(service_id)) { lineW = ' AND l.service_id=?'; lineP.push(parseInt(service_id)) }
      else if (category) { lineW = ' AND s.category=?'; lineP.push(String(category)) }
      if (lineW) { w += ` AND EXISTS (SELECT 1 FROM invoice_lines l LEFT JOIN services s ON s.id=l.service_id WHERE l.invoice_id=i.id${lineW})`; p.push(...lineP) }
      const [invoices] = await pool.query(
        `SELECT i.id, i.invoice_number, DATE_FORMAT(i.issue_date,'%Y-%m-%d') AS date, i.customer_id, i.customer_name, i.payment_method,
                i.subtotal, i.discount_amt, i.vat_amount, i.total, i.branch_id, i.invoice_to_id, i.invoice_to_name,
                (SELECT GROUP_CONCAT(DISTINCT l.beneficiary_name ORDER BY l.beneficiary_name SEPARATOR ', ')
                   FROM invoice_lines l WHERE l.invoice_id=i.id AND l.beneficiary_id IS NOT NULL AND l.beneficiary_id<>?) AS beneficiaries,
                (SELECT GROUP_CONCAT(CONCAT(l.description, IF(l.quantity<>1, CONCAT(' ×', TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM l.quantity))), '')) ORDER BY l.id SEPARATOR ', ')
                   FROM invoice_lines l WHERE l.invoice_id=i.id) AS services
           FROM invoices i WHERE ${w} ORDER BY i.issue_date, i.id`, [co.id, ...p])
      const staffName = new Map(staff.map(s => [s.id, s.name]))
      invoices.forEach(i => {
        i.employee = i.beneficiaries || staffName.get(i.customer_id) || (i.customer_id !== co.id ? i.customer_name || '' : '')
        i.paid_by_other = i.invoice_to_id && i.invoice_to_id !== co.id      // the employee paid personally
        i.on_account = i.payment_method === 'customer_credit' && !i.paid_by_other
        ;['subtotal', 'discount_amt', 'vat_amount', 'total'].forEach(k => { i[k] = r2(num(i[k])) })
      })

      // payments in the period
      let pw = `company_id=? AND customer_id=?${bsql(req, 'branch_id')}`
      const pp = [cid, co.id]
      if (f) { pw += ' AND pay_date>=?'; pp.push(f) }
      if (t) { pw += ' AND pay_date<=?'; pp.push(t) }
      const [payments] = await pool.query(
        `SELECT id, receipt_no, DATE_FORMAT(pay_date,'%Y-%m-%d') AS date, amount, method, reference, notes, created_by_name, created_at
           FROM customer_payments WHERE ${pw} ORDER BY pay_date, id`, pp)
      payments.forEach(x => { x.amount = r2(num(x.amount)) })

      // the account (not filtered by service / employee): on-account bills and payments
      const accInv = async (cond, cp) => {
        const [[r]] = await pool.query(`SELECT COALESCE(SUM(i.total),0) AS s FROM invoices i WHERE i.company_id=? AND i.status='posted'${bs} AND ${ON_ACC}${cond}`, [cid, co.id, ...cp])
        return num(r.s)
      }
      const accPay = async (cond, cp) => {
        const [[r]] = await pool.query(`SELECT COALESCE(SUM(amount),0) AS s FROM customer_payments WHERE company_id=? AND customer_id=?${bsql(req, 'branch_id')}${cond}`, [cid, co.id, ...cp])
        return num(r.s)
      }
      const opening = r2(num(co.opening_balance))
      const broughtForward = f ? r2(opening + await accInv(' AND i.issue_date<?', [f]) - await accPay(' AND pay_date<?', [f])) : opening
      const closing = r2(opening + await accInv(t ? ' AND i.issue_date<=?' : '', t ? [t] : []) - await accPay(t ? ' AND pay_date<=?' : '', t ? [t] : []))

      // ledger: brought forward / opening, then on-account bills (debit) and payments (credit) by date
      const [ledInv] = await pool.query(
        `SELECT i.id, i.invoice_number AS ref, DATE_FORMAT(i.issue_date,'%Y-%m-%d') AS date, i.customer_name, i.customer_id, i.total,
                (SELECT GROUP_CONCAT(DISTINCT l.beneficiary_name SEPARATOR ', ') FROM invoice_lines l WHERE l.invoice_id=i.id AND l.beneficiary_id IS NOT NULL AND l.beneficiary_id<>?) AS who
           FROM invoices i WHERE i.company_id=? AND i.status='posted'${bs} AND ${ON_ACC}
           ${f ? ' AND i.issue_date>=?' : ''}${t ? ' AND i.issue_date<=?' : ''} ORDER BY i.issue_date, i.id`,
        [co.id, cid, co.id, ...(f ? [f] : []), ...(t ? [t] : [])])
      const entries = [
        ...ledInv.map(i => { const who = i.who || staffName.get(i.customer_id); return { date: i.date, ref: i.ref, details: 'Invoice' + (who ? ' — ' + who : ''), debit: r2(num(i.total)), credit: 0, kind: 'invoice', id: i.id } }),
        ...payments.map(x => ({ date: x.date, ref: x.receipt_no, details: 'Payment — ' + x.method.replace('_', ' ') + (x.reference ? ' (' + x.reference + ')' : ''), debit: 0, credit: x.amount, kind: 'payment', id: x.id })),
      ].sort((a, b) => a.date.localeCompare(b.date) || (a.kind === b.kind ? 0 : a.kind === 'invoice' ? -1 : 1))
      let run = broughtForward
      const ledger = [{ date: f || co.opening_date || '', ref: '', details: f ? 'Balance brought forward' : 'Opening balance', debit: 0, credit: 0, balance: run, kind: 'open' }]
      entries.forEach(x => { run = r2(run + x.debit - x.credit); ledger.push({ ...x, balance: run }) })

      const billed = r2(invoices.reduce((a, i) => a + i.total, 0))
      const onAcc = r2(invoices.filter(i => i.on_account).reduce((a, i) => a + i.total, 0))
      res.json({
        company: { ...co, opening_balance: opening },
        staff,
        filters: { from: f, to: t, category: category || null, service_id: parseInt(service_id) || null, employee_id: employee_id || null },
        summary: {
          opening, brought_forward: broughtForward, invoices: invoices.length, billed, on_account: onAcc, paid_counter: r2(billed - onAcc),
          received: r2(payments.reduce((a, x) => a + x.amount, 0)), balance: closing,
        },
        invoices, payments, ledger,
      })
    } catch (e) { console.error('statement', e); res.status(500).json({ error: e.message }) }
  })

  // ── receive a payment on the company's account (any signed-in staff member) ──
  app.post('/api/:cid/companies/:id/payments', async (req, res) => {
    const cid = req.params.cid
    try {
      const co = await loadCompany(req, req.params.id)
      if (!co) return res.status(404).json({ error: 'Company not found' })
      const b = req.body || {}
      const amount = r2(num(b.amount))
      if (!(amount > 0)) return res.status(400).json({ error: 'Enter the amount received' })
      const method = METHODS.includes(b.method) ? b.method : 'cash'
      const date = isDate(b.date) ? b.date : new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10)   // UAE day
      let branchId
      try { branchId = await writeBranchId(req, cid) } catch (e) { return sendBranchError(res, e) }
      const conn = await pool.getConnection()
      let id
      try {
        await conn.beginTransaction()
        const [[n]] = await conn.query(
          "SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(receipt_no,'-',-1) AS UNSIGNED)),0)+1 AS n FROM customer_payments WHERE company_id=? FOR UPDATE", [cid])
        const receiptNo = 'RCT-' + String(n.n).padStart(4, '0')
        const [r] = await conn.query(
          'INSERT INTO customer_payments (company_id,branch_id,customer_id,receipt_no,pay_date,amount,method,reference,notes,created_by,created_by_name) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          [cid, branchId, co.id, receiptNo, date, amount, method, String(b.reference || '').trim().slice(0, 100) || null,
            String(b.notes || '').trim().slice(0, 500) || null, req.auth.userId || null, req.auth.name || null])
        id = r.insertId
        await conn.commit()
      } catch (e) { await conn.rollback(); throw e } finally { conn.release() }
      await syncPaymentJournal(cid, id)
      const [[row]] = await pool.query(
        "SELECT id, receipt_no, DATE_FORMAT(pay_date,'%Y-%m-%d') AS date, amount, method, reference, notes, created_by_name, created_at FROM customer_payments WHERE id=?", [id])
      await audit(req, 'payment.create', row.receipt_no, { company: co.name, amount, method })
      res.status(201).json({ ...row, amount: r2(num(row.amount)) })
    } catch (e) { console.error('payment', e); res.status(500).json({ error: e.message }) }
  })

  // ── delete a payment (Admin only) ──
  app.delete('/api/:cid/payments/:pid', async (req, res) => {
    if (!await hasPerm(req, 'sales_delete')) return res.status(403).json({ error: 'Only an Admin can delete payments' })
    const cid = req.params.cid
    const [[p]] = await pool.query(
      `SELECT p.id, p.receipt_no, p.amount, p.customer_id, c.name FROM customer_payments p LEFT JOIN customers c ON c.id=p.customer_id
        WHERE p.id=? AND p.company_id=?${bsql(req, 'p.branch_id')}`, [req.params.pid, cid])
    if (!p) return res.status(404).json({ error: 'Not found' })
    try {
      await pool.query('DELETE FROM customer_payments WHERE id=? AND company_id=?', [p.id, cid])
      await removePaymentJournal(cid, p.id)
      await audit(req, 'payment.delete', p.receipt_no, { company: p.name, amount: num(p.amount), reason: String((req.body && req.body.reason) || '').slice(0, 255) || null })
      res.json({ ok: true })
    } catch (e) { res.status(500).json({ error: e.message }) }
  })

  // ── employees: current (active and inactive) and past, with their IDs and expiries ──
  app.get('/api/:cid/companies/:id/staff', async (req, res) => {
    const cid = req.params.cid
    try {
      const co = await loadCompany(req, req.params.id)
      if (!co) return res.status(404).json({ error: 'Company not found' })
      const [current] = await pool.query(
        `SELECT c.id, c.name, c.phone, c.email, c.nationality, c.designation, c.is_active, c.gender, DATE_FORMAT(c.dob,'%Y-%m-%d') AS dob,
                c.eid_number, DATE_FORMAT(c.eid_expiry,'%Y-%m-%d') AS eid_expiry, c.passport_number, DATE_FORMAT(c.passport_expiry,'%Y-%m-%d') AS passport_expiry,
                c.visa_number, DATE_FORMAT(c.visa_expiry,'%Y-%m-%d') AS visa_expiry, c.photo_version, (c.photo IS NOT NULL) AS has_photo,
                (SELECT DATE_FORMAT(MAX(s.joined_on),'%Y-%m-%d') FROM customer_staff s WHERE s.staff_id=c.id AND s.employer_id=c.parent_id AND s.left_on IS NULL) AS joined_on,
                (SELECT COUNT(*) FROM documents d WHERE d.customer_id=c.id) AS docs
           FROM customers c WHERE c.company_id=? AND c.parent_id=? ORDER BY c.is_active DESC, c.name`, [cid, co.id])
      const [past] = await pool.query(
        `SELECT c.id, c.name, c.phone, s.designation, DATE_FORMAT(s.joined_on,'%Y-%m-%d') AS joined_on, DATE_FORMAT(s.left_on,'%Y-%m-%d') AS left_on,
                s.end_reason, nc.name AS now_with
           FROM customer_staff s JOIN customers c ON c.id=s.staff_id LEFT JOIN customers nc ON nc.id=c.parent_id
          WHERE s.company_id=? AND s.employer_id=? AND s.left_on IS NOT NULL AND (c.parent_id IS NULL OR c.parent_id<>?)
          ORDER BY s.left_on DESC, s.id DESC`, [cid, co.id, co.id])
      const seen = new Set()
      res.json({
        current: current.map(r => ({ ...r, is_active: !!r.is_active, has_photo: !!r.has_photo, docs: Number(r.docs) })),
        past: past.filter(r => !seen.has(r.id) && seen.add(r.id)),
      })
    } catch (e) { console.error('staff', e); res.status(500).json({ error: e.message }) }
  })

  // ── add several employees at once (quick grid / Excel import) ──
  // rows: [{ name, phone, email, nationality, designation, eid_number, eid_expiry, passport_number, passport_expiry, visa_number, visa_expiry, dob, gender }]
  // An existing customer (same Emirates ID, passport or mobile) is linked instead of added twice; one who works for another company is skipped.
  app.post('/api/:cid/companies/:id/staff/bulk', async (req, res) => {
    const cid = req.params.cid
    try {
      const co = await loadCompany(req, req.params.id)
      if (!co) return res.status(404).json({ error: 'Company not found' })
      const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 500) : []
      if (!rows.length) return res.status(400).json({ error: 'No employees to add' })
      const perBranch = req.auth.branchConfig?.customers === 'branch'
      const branchId = perBranch ? await writeBranchId(req, cid) : null
      const by = req.auth?.name || null
      const result = { added: 0, linked: 0, skipped: [] }
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] || {}
        const name = String(r.name || '').trim().slice(0, 150)
        if (!name) { if (Object.values(r).some(v => String(v || '').trim())) result.skipped.push({ row: i + 1, name: '', reason: 'Name missing' }); continue }
        const prof = profileUpdates(r)
        const phone = String(r.phone || '').trim().slice(0, 30) || null
        const keys = [], kp = []
        if (prof.eid_number) { keys.push('eid_number=?'); kp.push(prof.eid_number) }
        if (prof.passport_number) { keys.push('passport_number=?'); kp.push(prof.passport_number) }
        if (phone) { keys.push('(phone=? AND name=?)'); kp.push(phone, name) }
        let found = null
        if (keys.length) {
          const [[m]] = await pool.query(`SELECT id, name, parent_id, customer_type FROM customers WHERE company_id=? AND (${keys.join(' OR ')}) ORDER BY id LIMIT 1`, [cid, ...kp])
          found = m || null
        }
        let id
        if (found) {
          if (found.customer_type === 'company') { result.skipped.push({ row: i + 1, name, reason: 'Matches a company' }); continue }
          if (found.parent_id && found.parent_id !== co.id) {
            const [[o]] = await pool.query('SELECT name FROM customers WHERE id=?', [found.parent_id])
            result.skipped.push({ row: i + 1, name, reason: `Already staff of ${o ? o.name : 'another company'} — use Transfer` }); continue
          }
          id = found.id
          // fill in only what is empty on the existing record
          const fill = Object.entries({ ...prof, phone, email: r.email ? String(r.email).trim().slice(0, 150) : null, nationality: r.nationality ? String(r.nationality).trim().slice(0, 60) : null }).filter(([, v]) => v)
          for (const [k, v] of fill) await pool.query(`UPDATE customers SET ${k}=COALESCE(NULLIF(${k},''),?) WHERE id=?`, [v, id])
          if (found.parent_id !== co.id) result.linked++
        } else {
          const [ins] = await pool.query(
            "INSERT INTO customers (company_id,branch_id,name,phone,email,nationality,emirate,customer_type) VALUES (?,?,?,?,?,?,?,'individual')",
            [cid, branchId, name, phone, r.email ? String(r.email).trim().slice(0, 150) : null, r.nationality ? String(r.nationality).trim().slice(0, 60) : null, 'Dubai'])
          id = ins.insertId
          if (Object.keys(prof).length) await pool.query(`UPDATE customers SET ${Object.keys(prof).map(k => `${k}=?`).join(',')} WHERE id=?`, [...Object.values(prof), id])
          result.added++
        }
        await setEmployer(cid, id, co.id, { designation: prof.designation, date: cleanDate(r.joined_on) || today(), byName: by })
        await syncLegacyId(cid, id)
        await syncIdDocuments(cid, id, req.auth.userId, ['eid_expiry', 'passport_expiry', 'visa_expiry'])
      }
      await audit(req, 'company.staff_bulk', `customer:${co.id}`, { company: co.name, added: result.added, linked: result.linked, skipped: result.skipped.length })
      res.json(result)
    } catch (e) { console.error('staff bulk', e); res.status(500).json({ error: e.message }) }
  })

  // ── services / applications for the company: asked for by it, paid by it, or for its current staff ──
  app.get('/api/:cid/companies/:id/applications', async (req, res) => {
    const cid = req.params.cid
    try {
      const co = await loadCompany(req, req.params.id)
      if (!co) return res.status(404).json({ error: 'Company not found' })
      const [rows] = await pool.query(
        `SELECT a.id, a.app_number, a.customer_id, a.customer_name, a.beneficiary_id, COALESCE(a.beneficiary_name, a.customer_name) AS beneficiary_name,
                a.service_type, a.status, a.priority, a.govt_ref, a.govt_ref_number, a.govt_fee, a.service_fee, a.assigned_to,
                DATE_FORMAT(a.expected_date,'%Y-%m-%d') AS expected_date, DATE_FORMAT(a.created_at,'%Y-%m-%d') AS created
           FROM applications a
          WHERE a.company_id=?${bsql(req, 'a.branch_id')} AND (a.customer_id=? OR a.invoice_to_id=?)
          ORDER BY a.created_at DESC, a.id DESC LIMIT 1000`, [cid, co.id, co.id])
      res.json(rows)
    } catch (e) { console.error('company apps', e); res.status(500).json({ error: e.message }) }
  })

  // ── activity timeline: bills, payments, applications, documents, staff changes and edits, newest first ──
  // ?from&to &type=invoice|payment|application|document|staff|edit
  app.get('/api/:cid/companies/:id/activity', async (req, res) => {
    const cid = req.params.cid
    try {
      const co = await loadCompany(req, req.params.id)
      if (!co) return res.status(404).json({ error: 'Company not found' })
      const f = isDate(req.query.from) ? req.query.from : '1900-01-01', t = isDate(req.query.to) ? req.query.to : '2999-12-31'
      const type = String(req.query.type || '')
      const want = k => !type || type === k
      const [staffRows] = await pool.query('SELECT id FROM customers WHERE company_id=? AND parent_id=?', [cid, co.id])
      const people = [co.id, ...staffRows.map(s => s.id)]
      const out = []
      const day = "DATE(?) AND DATE(?)"
      if (want('invoice')) {
        const [r] = await pool.query(
          `SELECT i.id, i.invoice_number, i.total, i.payment_method, i.status, i.created_by_name, i.created_at,
                  DATE_FORMAT(i.issue_date,'%Y-%m-%d') AS d,
                  (SELECT GROUP_CONCAT(DISTINCT l.beneficiary_name SEPARATOR ', ') FROM invoice_lines l WHERE l.invoice_id=i.id AND l.beneficiary_id<>?) AS who
             FROM invoices i WHERE i.company_id=?${bsql(req, 'i.branch_id')} AND i.status<>'deleted' AND ${OWN} AND i.issue_date BETWEEN ${day}`,
          [co.id, cid, ...ownP(co.id), f, t])
        r.forEach(x => out.push({ type: 'invoice', at: x.created_at, date: x.d, title: `Invoice ${x.invoice_number}`, ref_id: x.id,
          detail: [x.who, x.payment_method === 'customer_credit' ? 'on account' : x.payment_method.replace('_', ' '), x.status === 'void' ? 'VOID' : ''].filter(Boolean).join(' · '),
          amount: r2(num(x.total)), by: x.created_by_name }))
      }
      if (want('payment')) {
        const [r] = await pool.query(
          `SELECT id, receipt_no, amount, method, reference, created_by_name, created_at, DATE_FORMAT(pay_date,'%Y-%m-%d') AS d
             FROM customer_payments WHERE company_id=? AND customer_id=?${bsql(req, 'branch_id')} AND pay_date BETWEEN ${day}`, [cid, co.id, f, t])
        r.forEach(x => out.push({ type: 'payment', at: x.created_at, date: x.d, title: `Payment ${x.receipt_no}`, ref_id: x.id,
          detail: x.method.replace('_', ' ') + (x.reference ? ` (${x.reference})` : ''), amount: -r2(num(x.amount)), by: x.created_by_name }))
      }
      if (want('application')) {
        const [r] = await pool.query(
          `SELECT id, app_number, service_type, status, COALESCE(beneficiary_name, customer_name) AS who, created_at, completed_at
             FROM applications WHERE company_id=?${bsql(req, 'branch_id')} AND (customer_id=? OR invoice_to_id=?) AND DATE(created_at) BETWEEN ${day}`, [cid, co.id, co.id, f, t])
        r.forEach(x => out.push({ type: 'application', at: x.created_at, title: `Application ${x.app_number}`, ref_id: x.id,
          detail: [x.service_type, x.who, x.status.replace(/_/g, ' ')].filter(Boolean).join(' · ') }))
      }
      if (want('document')) {
        const [r] = await pool.query(
          `SELECT d.id, d.name, d.doc_number, DATE_FORMAT(d.expires_at,'%Y-%m-%d') AS exp, d.created_at, c.name AS who, u.name AS by_name
             FROM documents d JOIN customers c ON c.id=d.customer_id LEFT JOIN users u ON u.id=d.uploaded_by
            WHERE d.company_id=? AND d.customer_id IN (?) AND DATE(d.created_at) BETWEEN ${day}`, [cid, people, f, t])
        r.forEach(x => out.push({ type: 'document', at: x.created_at, title: `${x.name} added`, ref_id: x.id,
          detail: [x.who, x.doc_number, x.exp ? 'expires ' + x.exp : ''].filter(Boolean).join(' · '), by: x.by_name }))
      }
      if (want('staff')) {
        const [r] = await pool.query(
          `SELECT s.id, c.name, s.designation, s.joined_on, s.left_on, s.end_reason, s.created_by_name, s.created_at,
                  DATE_FORMAT(s.joined_on,'%Y-%m-%d') AS j, DATE_FORMAT(s.left_on,'%Y-%m-%d') AS l, nc.name AS now_with
             FROM customer_staff s JOIN customers c ON c.id=s.staff_id LEFT JOIN customers nc ON nc.id=c.parent_id
            WHERE s.company_id=? AND s.employer_id=?`, [cid, co.id])
        r.forEach(x => {
          if (x.j && x.j >= f && x.j <= t) out.push({ type: 'staff', at: x.created_at, date: x.j, title: `${x.name} joined`, detail: x.designation || '', by: x.created_by_name })
          if (x.l && x.l >= f && x.l <= t) out.push({ type: 'staff', at: x.l + ' 23:59:59', date: x.l, title: `${x.name} ${x.end_reason === 'transfer' ? 'transferred out' : 'left'}`,
            detail: x.end_reason === 'transfer' && x.now_with ? 'now with ' + x.now_with : '' })
        })
      }
      if (want('edit') || want('staff')) {
        const targets = people.map(id => `customer:${id}`)
        const [r] = await pool.query(
          `SELECT a.action, a.target, a.meta, a.created_at, u.name AS by_name FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id
            WHERE a.company_id=? AND a.target IN (?) AND a.action LIKE 'customer.%' AND DATE(a.created_at) BETWEEN ${day}`, [cid, targets, f, t])
        const LABEL = { 'customer.update': 'Profile edited', 'customer.deactivate': 'Deactivated', 'customer.reactivate': 'Reactivated' }
        r.forEach(x => {
          let meta = {}; try { meta = typeof x.meta === 'string' ? JSON.parse(x.meta) : (x.meta || {}) } catch {}
          const isStaffMove = x.action === 'customer.transfer' || x.action === 'customer.unlink'
          if (isStaffMove) return            // shown from the employment history above
          const kind = x.action === 'customer.update' ? 'edit' : 'staff'
          if (!want(kind)) return
          out.push({ type: kind, at: x.created_at, title: `${LABEL[x.action] || x.action} — ${meta.name || ''}`.replace(/ — $/, ''),
            detail: Array.isArray(meta.fields) ? meta.fields.join(', ') : '', by: x.by_name })
        })
      }
      const ts = x => new Date(x.at).getTime() || 0
      out.sort((a, b) => ts(b) - ts(a))
      res.json(out.slice(0, 1500).map(x => ({ ...x, at: x.at instanceof Date ? x.at.toISOString() : String(x.at) })))
    } catch (e) { console.error('company activity', e); res.status(500).json({ error: e.message }) }
  })
}
