// One-time data moves for the Company / Individual customer model. Every step only touches rows not yet moved,
// so running it at each start is cheap and safe.
import pool from './db.js'

async function step(label, sql, params = []) {
  try {
    const [r] = await pool.query(sql, params)
    if (r.affectedRows) console.log(`customer-migrate: ${label} → ${r.affectedRows}`)
  } catch (e) { console.error(`customer-migrate: ${label}: ${e.message}`) }
}

export async function migrateCustomers() {
  // only Company and Individual remain
  await step('freelancers → individual', "UPDATE customers SET customer_type='individual' WHERE customer_type='freelancer'")

  // the old single ID → the matching separate field
  await step('Emirates ID fields', "UPDATE customers SET eid_number=id_number, eid_expiry=id_expiry WHERE id_type='emirates_id' AND eid_number IS NULL AND eid_expiry IS NULL AND (id_number IS NOT NULL OR id_expiry IS NOT NULL)")
  await step('passport fields', "UPDATE customers SET passport_number=id_number, passport_expiry=id_expiry WHERE id_type='passport' AND passport_number IS NULL AND passport_expiry IS NULL AND (id_number IS NOT NULL OR id_expiry IS NOT NULL)")
  await step('visa fields', "UPDATE customers SET visa_number=id_number, visa_expiry=id_expiry WHERE id_type='visa' AND visa_number IS NULL AND visa_expiry IS NULL AND (id_number IS NOT NULL OR id_expiry IS NOT NULL)")
  // trade licence documents already uploaded → the company's licence fields
  await step('trade licence fields', `UPDATE customers c JOIN (
      SELECT customer_id, MAX(id) AS id FROM documents WHERE name IN ('Trade Licence','Trade License') GROUP BY customer_id) x ON x.customer_id=c.id
    JOIN documents d ON d.id=x.id
    SET c.trade_license_no=d.doc_number, c.trade_license_expiry=d.expires_at
    WHERE c.customer_type='company' AND c.trade_license_no IS NULL AND c.trade_license_expiry IS NULL`)

  // every current employer link gets an employment row
  await step('employment rows', `INSERT INTO customer_staff (company_id, employer_id, staff_id, joined_on)
    SELECT c.company_id, c.parent_id, c.id, DATE(c.created_at) FROM customers c
    JOIN customers p ON p.id=c.parent_id AND p.customer_type='company'
    WHERE c.parent_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM customer_staff s WHERE s.staff_id=c.id AND s.employer_id=c.parent_id AND s.left_on IS NULL)`)

  // invoices: Customer (account) and Invoice To. Fixed now, so a later transfer does not move old bills.
  await step('invoice account', `UPDATE invoices i LEFT JOIN customers c ON c.id=i.customer_id
    SET i.account_id = COALESCE(i.bill_company_id, c.parent_id, i.customer_id)
    WHERE i.account_id IS NULL AND (i.customer_id IS NOT NULL OR i.bill_company_id IS NOT NULL)`)
  await step('invoice "invoice to"', `UPDATE invoices i LEFT JOIN customers a ON a.id=i.account_id
    SET i.invoice_to_id = i.account_id, i.invoice_to_name = COALESCE(a.name, i.company_name, i.customer_name)
    WHERE i.invoice_to_id IS NULL AND i.account_id IS NOT NULL`)
  // lines: the person on the bill received the service
  await step('invoice line beneficiary', `UPDATE invoice_lines l JOIN invoices i ON i.id=l.invoice_id JOIN customers c ON c.id=i.customer_id
    SET l.beneficiary_id=c.id, l.beneficiary_name=c.name
    WHERE l.beneficiary_id IS NULL AND c.customer_type<>'company'`)
  // applications: the person on it is the beneficiary
  await step('application beneficiary', `UPDATE applications a JOIN customers c ON c.id=a.customer_id
    SET a.beneficiary_id=c.id, a.beneficiary_name=c.name, a.invoice_to_id=COALESCE(c.parent_id, c.id)
    WHERE a.beneficiary_id IS NULL AND c.customer_type<>'company'`)
}
