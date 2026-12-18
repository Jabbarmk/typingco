// Shared customer helpers: the extra profile fields (company / person) and employment (who works for which company).
import pool from './db.js'
import { cleanDate, cleanNumber } from './ids.js'

const TEXT = { designation: 100, contact_person: 150, contact_phone: 30, address: 300 }
const NUMS = ['eid_number', 'passport_number', 'visa_number', 'trade_license_no', 'est_card_no']
const DATES = ['dob', 'eid_expiry', 'passport_expiry', 'visa_expiry', 'trade_license_expiry', 'est_card_expiry']
export const PROFILE_FIELDS = [...Object.keys(TEXT), ...NUMS, ...DATES, 'gender']
export const PERSON_ID_FIELDS = ['eid_number', 'eid_expiry', 'passport_number', 'passport_expiry', 'visa_number', 'visa_expiry']
export const COMPANY_ID_FIELDS = ['trade_license_no', 'trade_license_expiry', 'est_card_no', 'est_card_expiry']

// the profile fields present in body, cleaned for saving
export function profileUpdates(body) {
  const out = {}
  for (const [k, max] of Object.entries(TEXT)) if (body[k] !== undefined) { const s = String(body[k] ?? '').trim().slice(0, max); out[k] = s || null }
  for (const k of NUMS) if (body[k] !== undefined) out[k] = cleanNumber(body[k])
  for (const k of DATES) if (body[k] !== undefined) out[k] = cleanDate(body[k])
  if (body.gender !== undefined) out.gender = ['male', 'female'].includes(body.gender) ? body.gender : null
  return out
}

export const today = () => new Date().toISOString().slice(0, 10)

// Change a person's employer, keeping history in customer_staff. employerId null = no longer staff of any company.
// reason for the period being closed: 'transfer' (moved to another company), 'left', 'removed'.
export async function setEmployer(cid, staffId, employerId, { date, designation, reason, byName } = {}) {
  const [[p]] = await pool.query('SELECT parent_id, designation FROM customers WHERE id=? AND company_id=?', [staffId, cid])
  if (!p) return false
  const day = cleanDate(date) || today()
  const cur = p.parent_id || null, next = employerId || null
  if (cur === next) {
    if (next && designation !== undefined) {
      await pool.query('UPDATE customer_staff SET designation=? WHERE staff_id=? AND employer_id=? AND left_on IS NULL', [designation || null, staffId, next])
    }
    if (next) {     // make sure the current period exists (older data)
      const [[row]] = await pool.query('SELECT id FROM customer_staff WHERE staff_id=? AND employer_id=? AND left_on IS NULL', [staffId, next])
      if (!row) await pool.query('INSERT INTO customer_staff (company_id,employer_id,staff_id,designation,joined_on,created_by_name) VALUES (?,?,?,?,?,?)',
        [cid, next, staffId, designation ?? p.designation ?? null, day, byName || null])
    }
    return true
  }
  await pool.query('UPDATE customer_staff SET left_on=?, end_reason=? WHERE company_id=? AND staff_id=? AND left_on IS NULL',
    [day, reason || (next ? 'transfer' : 'left'), cid, staffId])
  if (next) await pool.query('INSERT INTO customer_staff (company_id,employer_id,staff_id,designation,joined_on,created_by_name) VALUES (?,?,?,?,?,?)',
    [cid, next, staffId, designation ?? p.designation ?? null, day, byName || null])
  await pool.query('UPDATE customers SET parent_id=? WHERE id=?', [next, staffId])
  return true
}

export async function employmentHistory(cid, staffId) {
  const [rows] = await pool.query(
    `SELECT s.id, s.employer_id, e.name AS employer_name, s.designation, DATE_FORMAT(s.joined_on,'%Y-%m-%d') AS joined_on,
            DATE_FORMAT(s.left_on,'%Y-%m-%d') AS left_on, s.end_reason, s.created_by_name
     FROM customer_staff s JOIN customers e ON e.id=s.employer_id
     WHERE s.company_id=? AND s.staff_id=? ORDER BY (s.left_on IS NULL) DESC, s.joined_on DESC, s.id DESC`, [cid, staffId])
  return rows
}
