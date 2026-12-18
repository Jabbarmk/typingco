// A customer's IDs (number + expiry) live in two places: on the customer record and as documents (so they show up in
// Documents, Renewals, the dashboard and the reminders). These helpers keep the two in step, whichever one is edited.
import pool from './db.js'

// customer id_type  <->  document name (legacy single-ID fields)
export const ID_DOC_NAME = { emirates_id: 'Emirates ID', passport: 'Passport Copy', visa: 'Visa Copy' }
const DOC_ID_TYPE = Object.fromEntries(Object.entries(ID_DOC_NAME).map(([k, v]) => [v, k]))

// the separate ID fields on a customer, and the document each one is tracked as
export const ID_FIELDS = [
  { num: 'eid_number',       exp: 'eid_expiry',           doc: 'Emirates ID',        idType: 'emirates_id' },
  { num: 'passport_number',  exp: 'passport_expiry',      doc: 'Passport Copy',      idType: 'passport' },
  { num: 'visa_number',      exp: 'visa_expiry',          doc: 'Visa Copy',          idType: 'visa' },
  { num: 'trade_license_no', exp: 'trade_license_expiry', doc: 'Trade Licence' },
  { num: 'est_card_no',      exp: 'est_card_expiry',      doc: 'Establishment Card' },
]
const FIELD_BY_DOC = Object.fromEntries(ID_FIELDS.map(f => [f.doc, f]))

const validDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v))
export const cleanDate = v => validDate(v) ? String(v) : null
export const cleanNumber = v => { const s = String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 60); return s || null }

async function upsertDoc(cid, customerId, branchId, name, number, expiry, userId) {
  const [[doc]] = await pool.query('SELECT id FROM documents WHERE company_id=? AND customer_id=? AND name=? ORDER BY id DESC LIMIT 1', [cid, customerId, name])
  if (doc) {
    await pool.query('UPDATE documents SET expires_at=?, doc_number=? WHERE id=?', [expiry, number, doc.id])
  } else if (expiry) {          // only create one when there is an expiry to track
    let uid = null
    if (userId) { const [[u]] = await pool.query('SELECT id FROM users WHERE id=?', [userId]); uid = u ? u.id : null }
    await pool.query(
      `INSERT INTO documents (company_id,branch_id,customer_id,name,file_path,doc_number,expires_at,uploaded_by)
       VALUES (?,COALESCE(?, (SELECT id FROM branches WHERE company_id=? AND is_main=1 LIMIT 1)),?,?,?,?,?,?)`,
      [cid, branchId ?? null, cid, customerId, name, '', number, expiry, uid])
  }
}

// After a customer is saved: every ID field that was part of the save gets its matching document (created or updated).
export async function syncIdDocuments(cid, customerId, userId, only) {
  const cols = ID_FIELDS.flatMap(f => [f.num, `DATE_FORMAT(${f.exp},'%Y-%m-%d') AS ${f.exp}`]).join(',')
  const [[c]] = await pool.query(`SELECT branch_id, ${cols} FROM customers WHERE id=? AND company_id=?`, [customerId, cid])
  if (!c) return
  for (const f of ID_FIELDS) {
    if (only && !only.includes(f.num) && !only.includes(f.exp)) continue
    await upsertDoc(cid, customerId, c.branch_id, f.doc, c[f.num], c[f.exp], userId)
  }
}

// legacy: the single id_type / id_number / id_expiry fields → their document
export async function syncIdDocument(cid, customerId, userId) {
  const [[c]] = await pool.query(
    "SELECT id_type, id_number, DATE_FORMAT(id_expiry,'%Y-%m-%d') AS id_expiry, branch_id FROM customers WHERE id=? AND company_id=?", [customerId, cid])
  const name = c && ID_DOC_NAME[c.id_type]
  if (!name) return
  await upsertDoc(cid, customerId, c.branch_id, name, c.id_number, c.id_expiry, userId)
}

// The old single ID (shown on prints, search, older screens) follows the new fields: Emirates ID first, then passport, then visa.
export async function syncLegacyId(cid, customerId) {
  const [[c]] = await pool.query('SELECT eid_number, eid_expiry, passport_number, passport_expiry, visa_number, visa_expiry FROM customers WHERE id=? AND company_id=?', [customerId, cid])
  if (!c) return
  const pick = ID_FIELDS.slice(0, 3).find(f => c[f.num] || c[f.exp])
  if (pick) await pool.query('UPDATE customers SET id_type=?, id_number=?, id_expiry=? WHERE id=?', [pick.idType, c[pick.num], c[pick.exp], customerId])
  else await pool.query("UPDATE customers SET id_number=NULL, id_expiry=NULL WHERE id=? AND id_type IN ('emirates_id','passport','visa')", [customerId])
}

// ID document uploaded with a number / expiry → copy them onto the customer
export async function syncCustomerFromDoc(cid, customerId, docName, number, expiry) {
  if (!number && !expiry) return
  const f = FIELD_BY_DOC[docName]
  if (f) {
    const sets = [], vals = []
    if (number) { sets.push(`${f.num}=?`); vals.push(number) }
    if (expiry) { sets.push(`${f.exp}=?`); vals.push(expiry) }
    await pool.query(`UPDATE customers SET ${sets.join(',')} WHERE id=? AND company_id=?`, [...vals, customerId, cid])
  }
  if (f && f.idType) await syncLegacyId(cid, customerId)
}
