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
async function staffOf(cid, coId) {
  const [rows] = await pool.query('SELECT id, name, phone FROM customers WHERE company_id=? AND parent_id=? ORDER BY name', [cid, coId])
  return rows
}
// invoices that belong to the company: billed to it, or to the company itself / one of its staff
function ownedSql(ids) {
  return `(i.bill_company_id=? OR i.customer_id IN (${ids.map(() => '?').join(',')}))`
}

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
                (SELECT COUNT(*) FROM customers s WHERE s.parent_id=c.id AND s.company_id=c.company_id) AS staff
           FROM customers c WHERE c.company_id=? AND c.customer_type='company'${cbsql(req, 'c.branch_id')} ORDER BY c.name`, [cid])
      // every posted invoice, credited to its company: bill_company_id, else the customer's employer, else the customer itself
      const [inv] = await pool.query(
        `SELECT COALESCE(i.bill_company_id, c.parent_id, i.customer_id) AS co, i.payment_method, SUM(i.total) AS total, COUNT(*) AS n,
                MAX(DATE_FORMAT(i.issue_date,'%Y-%m-%d')) AS last_date
           FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id
          WHERE i.company_id=? AND i.status='posted'${bsql(req, 'i.branch_id')}
          GROUP BY co, i.payment_method`, [cid])
      const [pay] = await pool.query(
        `SELECT customer_id AS co, SUM(amount) AS paid, MAX(DATE_FORMAT(pay_date,'%Y-%m-%d')) AS last_paid
           FROM customer_payments WHERE company_id=?${bsql(req, 'branch_id')} GROUP BY customer_id`, [cid])
      const [docs] = await pool.query(
        `SELECT COALESCE(c.parent_id, c.id) AS co, SUM(DATEDIFF(d.expires_at, CURDATE()) < 0) AS expired,
                SUM(DATEDIFF(d.expires_at, CURDATE()) BETWEEN 0 AND 30) AS expiring
           FROM documents d JOIN customers c ON c.id=d.customer_id
          WHERE d.company_id=? AND d.expires_at IS NOT NULL${cbsql(req, 'c.branch_id')} GROUP BY co`, [cid])
      const by = (rows, k = 'co') => { const m = new Map(); rows.forEach(r => { if (!m.has(r[k])) m.set(r[k], []); m.get(r[k]).push(r) }); return m }
      const invM = by(inv), payM = new Map(pay.map(p => [p.co, p])), docM = new Map(docs.map(d => [d.co, d]))
      const list = cos.map(c => {
        const rows = invM.get(c.id) || []
        const billed = rows.reduce((a, r) => a + num(r.total), 0)
        const onAcc = rows.filter(r => r.payment_method === 'customer_credit').reduce((a, r) => a + num(r.total), 0)
        const p = payM.get(c.id), d = docM.get(c.id)
        const paid = p ? num(p.paid) : 0
        return {
          id: c.id, name: c.name, phone: c.phone, email: c.email, trn: c.trn, staff: c.staff,
          opening_balance: r2(num(c.opening_balance)), opening_date: c.opening_date,
          invoices: rows.reduce((a, r) => a + r.n, 0), billed: r2(billed), on_account: r2(onAcc), paid_counter: r2(billed - onAcc),
          received: r2(paid), balance: r2(num(c.opening_balance) + onAcc - paid),
          last_invoice: rows.reduce((a, r) => (r.last_date > a ? r.last_date : a), ''), last_payment: p ? p.last_paid : null,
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
      const ids = [co.id, ...staff.map(s => s.id)]
      const { from, to, category, service_id, employee_id } = req.query
      const f = isDate(from) ? from : null, t = isDate(to) ? to : null
      const own = ownedSql(ids), ownP = [co.id, ...ids]
      const bs = bsql(req, 'i.branch_id')

      // invoice list (all filters)
      let w = `i.company_id=? AND i.status='posted'${bs} AND ${own}`
      const p = [cid, ...ownP]
      if (f) { w += ' AND i.issue_date>=?'; p.push(f) }
      if (t) { w += ' AND i.issue_date<=?'; p.push(t) }
      if (employee_id === 'company') { w += ' AND (i.customer_id IS NULL OR i.customer_id=?)'; p.push(co.id) }
      else if (parseInt(employee_id)) { w += ' AND i.customer_id=?'; p.push(parseInt(employee_id)) }
      let lineW = ''
      const lineP = []
      if (parseInt(service_id)) { lineW = ' AND l.service_id=?'; lineP.push(parseInt(service_id)) }
      else if (category) { lineW = ' AND s.category=?'; lineP.push(String(category)) }
      if (lineW) { w += ` AND EXISTS (SELECT 1 FROM invoice_lines l LEFT JOIN services s ON s.id=l.service_id WHERE l.invoice_id=i.id${lineW})`; p.push(...lineP) }
      const [invoices] = await pool.query(
        `SELECT i.id, i.invoice_number, DATE_FORMAT(i.issue_date,'%Y-%m-%d') AS date, i.customer_id, i.customer_name, i.payment_method,
                i.subtotal, i.discount_amt, i.vat_amount, i.total, i.branch_id,
                (SELECT GROUP_CONCAT(CONCAT(l.description, IF(l.quantity<>1, CONCAT(' ×', TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM l.quantity))), '')) ORDER BY l.id SEPARATOR ', ')
                   FROM invoice_lines l WHERE l.invoice_id=i.id) AS services
           FROM invoices i WHERE ${w} ORDER BY i.issue_date, i.id`, p)
      const staffName = new Map(staff.map(s => [s.id, s.name]))
      invoices.forEach(i => {
        i.employee = staffName.get(i.customer_id) || ''
        i.on_account = i.payment_method === 'customer_credit'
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
        const [[r]] = await pool.query(`SELECT COALESCE(SUM(i.total),0) AS s FROM invoices i WHERE i.company_id=? AND i.status='posted'${bs} AND ${own} AND i.payment_method='customer_credit'${cond}`, [cid, ...ownP, ...cp])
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
        `SELECT i.id, i.invoice_number AS ref, DATE_FORMAT(i.issue_date,'%Y-%m-%d') AS date, i.customer_name, i.customer_id, i.total
           FROM invoices i WHERE i.company_id=? AND i.status='posted'${bs} AND ${own} AND i.payment_method='customer_credit'
           ${f ? ' AND i.issue_date>=?' : ''}${t ? ' AND i.issue_date<=?' : ''} ORDER BY i.issue_date, i.id`,
        [cid, ...ownP, ...(f ? [f] : []), ...(t ? [t] : [])])
      const entries = [
        ...ledInv.map(i => ({ date: i.date, ref: i.ref, details: 'Invoice' + (staffName.get(i.customer_id) ? ' — ' + staffName.get(i.customer_id) : ''), debit: r2(num(i.total)), credit: 0, kind: 'invoice', id: i.id })),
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
}
