-- ============================================================
-- ALNOOR ERP — Full Database Schema
-- MySQL 8.x | Charset: utf8mb4 | Timezone: Asia/Dubai
-- ============================================================

CREATE DATABASE IF NOT EXISTS typingo_erp
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE typingo_erp;

-- ============================================================
-- SUPER ADMIN LAYER
-- ============================================================

CREATE TABLE IF NOT EXISTS plans (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  name          VARCHAR(50)    NOT NULL,          -- Starter, Professional, Enterprise
  price_monthly DECIMAL(10,2)  NOT NULL,
  price_annual  DECIMAL(10,2)  NOT NULL,
  max_users     INT            NOT NULL DEFAULT 3,
  max_branches  INT            NULL,                -- NULL = unlimited
  features      JSON,
  is_active     TINYINT(1)     NOT NULL DEFAULT 1,
  created_at    TIMESTAMP      DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS companies (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  name            VARCHAR(150)  NOT NULL,
  name_ar         VARCHAR(150),
  trn             VARCHAR(15),                     -- UAE TRN: 15 digits ending 003
  cr_number       VARCHAR(50),
  email           VARCHAR(150)  NOT NULL,
  phone           VARCHAR(30),
  address         VARCHAR(255),
  emirate         VARCHAR(50)   DEFAULT 'Dubai',
  country_code    CHAR(2)       DEFAULT 'AE',
  logo_url        VARCHAR(255),
  plan_id         INT,
  status          ENUM('trial','active','suspended','cancelled') DEFAULT 'trial',
  trial_ends_at   DATE,
  max_branches    INT           NULL,               -- override for this client; NULL = the plan's limit
  terms_templates TEXT          NULL,               -- JSON: quotation terms & conditions templates [{ id, name, body }]
  number_config   TEXT          NULL,               -- JSON: invoice number format { invoice: { prefix, digits } }
  branch_config   TEXT          NULL,               -- JSON: customers / pricing / numbering shared or per branch (see server/branches.js)
  created_at      TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (plan_id) REFERENCES plans(id)
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  company_id     INT           NOT NULL,
  plan_id        INT           NOT NULL,
  billing_cycle  ENUM('monthly','annual') DEFAULT 'monthly',
  amount         DECIMAL(10,2) NOT NULL,
  status         ENUM('trial','active','suspended','cancelled') DEFAULT 'active',
  starts_at      DATE          NOT NULL,
  ends_at        DATE,
  renewed_at     DATE,
  created_at     TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id),
  FOREIGN KEY (plan_id)    REFERENCES plans(id)
);

CREATE TABLE IF NOT EXISTS subscription_payments (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT           NOT NULL,
  sub_id       INT           NOT NULL,
  amount       DECIMAL(10,2) NOT NULL,
  method       ENUM('bank_transfer','card','cash','cheque') DEFAULT 'bank_transfer',
  reference    VARCHAR(100),
  paid_at      TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  status       ENUM('paid','pending','failed','refunded') DEFAULT 'paid',
  FOREIGN KEY (company_id) REFERENCES companies(id),
  FOREIGN KEY (sub_id)     REFERENCES subscriptions(id)
);

CREATE TABLE IF NOT EXISTS users (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT,                               -- NULL = super admin
  name         VARCHAR(100)  NOT NULL,
  email        VARCHAR(150)  NOT NULL UNIQUE,
  password     VARCHAR(255)  NOT NULL,            -- bcrypt hash
  role         ENUM('superadmin','admin','manager','operator') DEFAULT 'operator',
  is_active    TINYINT(1)    NOT NULL DEFAULT 1,
  phone        VARCHAR(30)   NULL,
  department   VARCHAR(100)  NULL,
  job_title    VARCHAR(100)  NULL,
  commission_rate DECIMAL(5,2) NOT NULL DEFAULT 0,      -- % of service income earned by this staff member
  default_branch_id INT      NULL,                      -- branch chosen at sign-in when the user has several
  role_id      INT           NULL,                      -- the role (set of permissions) from the roles table; role above stays as the base type
  last_login   TIMESTAMP     NULL,
  session_version INT        NOT NULL DEFAULT 0,          -- bumped on password change / deactivation: ends that user's sign-in sessions
  created_at   TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

-- Roles: a named set of permissions, per company. Users point at one through users.role_id.
CREATE TABLE IF NOT EXISTS roles (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT           NOT NULL,
  name         VARCHAR(60)   NOT NULL,
  description  VARCHAR(200)  NULL,
  base         VARCHAR(10)   NOT NULL DEFAULT 'operator',  -- admin | manager | operator: the legacy type stored on users.role
  permissions  TEXT          NULL,                          -- JSON array of permission ids
  is_system    TINYINT(1)    NOT NULL DEFAULT 0,            -- built-in roles cannot be deleted
  created_at   TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_role_name (company_id, name)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  user_id      INT,
  company_id   INT,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  action       VARCHAR(100)  NOT NULL,
  target       VARCHAR(200),
  ip_address   VARCHAR(45),
  result       ENUM('success','warning','error') DEFAULT 'success',
  meta         JSON,
  created_at   TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id)    REFERENCES users(id),
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

-- ============================================================
-- BRANCHES — a company (client) can run several centres
-- ============================================================

CREATE TABLE IF NOT EXISTS branches (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  company_id     INT           NOT NULL,
  name           VARCHAR(150)  NOT NULL,
  name_ar        VARCHAR(150)  NULL,
  code           VARCHAR(10)   NOT NULL,                -- short code (DXB, SHJ…) used in document numbers
  address        VARCHAR(255)  NULL,
  phone          VARCHAR(30)   NULL,
  email          VARCHAR(150)  NULL,
  emirate        VARCHAR(50)   NULL,
  trade_license  VARCHAR(50)   NULL,
  trn            VARCHAR(15)   NULL,                    -- NULL = the company's TRN
  legal_name     VARCHAR(150)  NULL,                    -- NULL = the company's name
  legal_name_ar  VARCHAR(150)  NULL,
  is_main        TINYINT(1)    NOT NULL DEFAULT 0,
  is_active      TINYINT(1)    NOT NULL DEFAULT 1,
  created_at     TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_branch_code (company_id, code),
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

-- which branches a user may work in (users with the all_branches permission see every branch)
CREATE TABLE IF NOT EXISTS user_branches (
  user_id    INT NOT NULL,
  branch_id  INT NOT NULL,
  PRIMARY KEY (user_id, branch_id),
  KEY idx_ub_branch (branch_id)
);

-- next document number per company, branch (0 = one shared series) and document type
CREATE TABLE IF NOT EXISTS doc_sequences (
  company_id INT         NOT NULL,
  branch_id  INT         NOT NULL DEFAULT 0,
  doc_type   VARCHAR(20) NOT NULL,
  next_no    INT         NOT NULL DEFAULT 1,
  PRIMARY KEY (company_id, branch_id, doc_type)
);

-- a branch's own price for a service, when the company prices per branch (NULL = the normal price)
CREATE TABLE IF NOT EXISTS service_branch_prices (
  service_id  INT           NOT NULL,
  branch_id   INT           NOT NULL,
  unit_price  DECIMAL(10,2) NULL,
  gov_fee     DECIMAL(10,2) NULL,
  is_active   TINYINT(1)    NOT NULL DEFAULT 1,             -- 0 = this branch does not offer the service
  PRIMARY KEY (service_id, branch_id),
  KEY idx_sbp_branch (branch_id)
);

-- one-time data steps already applied (server/branches.js)
CREATE TABLE IF NOT EXISTS app_migrations (
  name    VARCHAR(100) PRIMARY KEY,
  ran_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- TYPING CENTRE ERP LAYER (per-company)
-- ============================================================

CREATE TABLE IF NOT EXISTS customers (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  company_id    INT           NOT NULL,
  branch_id    INT           NULL,                  -- NULL = shared by every branch
  name          VARCHAR(150)  NOT NULL,
  phone         VARCHAR(30),
  email         VARCHAR(150),
  nationality   VARCHAR(60),
  id_type       ENUM('emirates_id','passport','visa','other') DEFAULT 'emirates_id',
  id_number     VARCHAR(50),
  id_expiry     DATE          NULL,                     -- expiry of the ID above; kept in step with the matching document so renewals work
  emirate       VARCHAR(50)   DEFAULT 'Dubai',
  customer_type ENUM('individual','company','freelancer') DEFAULT 'individual',
  parent_id     INT           NULL,                     -- employer: the company (a customer of type company) this person works for
  opening_balance DECIMAL(12,2) NOT NULL DEFAULT 0,     -- companies: amount owed from before this system
  opening_date  DATE          NULL,
  is_active     TINYINT(1)    NOT NULL DEFAULT 1,       -- 0 = deactivated: hidden from billing / quotation pickers and reminders, history kept
  designation   VARCHAR(100)  NULL,                     -- job title at the employer company
  dob           DATE          NULL,
  gender        ENUM('male','female') NULL,
  eid_number    VARCHAR(50)   NULL,                     -- Emirates ID
  eid_expiry    DATE          NULL,
  passport_number VARCHAR(50) NULL,
  passport_expiry DATE        NULL,
  visa_number   VARCHAR(50)   NULL,                     -- residence visa file no / UID
  visa_expiry   DATE          NULL,
  trade_license_no VARCHAR(60) NULL,                    -- companies
  trade_license_expiry DATE   NULL,
  est_card_no   VARCHAR(60)   NULL,                     -- establishment (immigration) card
  est_card_expiry DATE        NULL,
  contact_person VARCHAR(150) NULL,
  contact_phone VARCHAR(30)   NULL,
  address       VARCHAR(300)  NULL,
  trn           VARCHAR(15),
  notes         TEXT,
  photo         MEDIUMTEXT    NULL,                     -- profile picture as a small data URL; served by /customers/:id/photo
  photo_version INT           NOT NULL DEFAULT 0,       -- bumps when the picture changes so browsers reload it
  created_at    TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

-- Employment of a person (customer) at a company (customer of type company), with history.
-- customers.parent_id keeps the current employer for quick lookups; this table keeps every period.
CREATE TABLE IF NOT EXISTS customer_staff (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  company_id    INT           NOT NULL,                 -- the business (tenant)
  employer_id   INT           NOT NULL,                 -- the company
  staff_id      INT           NOT NULL,                 -- the person
  designation   VARCHAR(100)  NULL,
  joined_on     DATE          NULL,
  left_on       DATE          NULL,                     -- NULL = current
  end_reason    ENUM('transfer','left','deactivated','removed') NULL,
  created_by_name VARCHAR(100) NULL,
  created_at    TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_cs_emp (company_id, employer_id),
  INDEX idx_cs_staff (company_id, staff_id),
  FOREIGN KEY (company_id)  REFERENCES companies(id),
  FOREIGN KEY (employer_id) REFERENCES customers(id) ON DELETE CASCADE,
  FOREIGN KEY (staff_id)    REFERENCES customers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS services (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT           NOT NULL,
  name         VARCHAR(150)  NOT NULL,
  category     VARCHAR(60),
  unit_price   DECIMAL(10,2) NOT NULL,                 -- total the customer pays (government fee + service charge)
  gov_fee      DECIMAL(10,2) NOT NULL DEFAULT 0,       -- part of unit_price that is a government / third-party fee (pass-through, not shop income)
  vat_category ENUM('S','Z','E','O') DEFAULT 'S',
  icon         VARCHAR(20)   DEFAULT NULL,
  is_active    TINYINT(1)    NOT NULL DEFAULT 1,
  created_at   TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

CREATE TABLE IF NOT EXISTS invoices (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  company_id      INT            NOT NULL,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  invoice_number  VARCHAR(30)    NOT NULL       ,
  type            ENUM('tax_invoice','credit_note','debit_note') DEFAULT 'tax_invoice',
  customer_id     INT,
  customer_name   VARCHAR(150),
  customer_trn    VARCHAR(15),
  issue_date      DATE           NOT NULL,
  supply_date     DATE,
  subtotal        DECIMAL(12,2)  NOT NULL DEFAULT 0,
  discount_amt    DECIMAL(12,2)  NOT NULL DEFAULT 0,
  vat_amount      DECIMAL(12,2)  NOT NULL DEFAULT 0,
  total           DECIMAL(12,2)  NOT NULL DEFAULT 0,
  payment_method  ENUM('cash','card','bank_transfer','customer_credit') DEFAULT 'cash',
  status          ENUM('draft','posted','void','deleted') DEFAULT 'posted',
  einvoice_status ENUM('none','queued','submitted','cleared','failed') DEFAULT 'none',
  einvoice_uuid   VARCHAR(100),
  notes           TEXT,
  created_by      INT            NULL,                  -- staff member who made the sale
  created_by_name VARCHAR(100)   NULL,
  no_stamp        TINYINT(1)     NOT NULL DEFAULT 0,    -- 1 = print this invoice without the PAID stamp
  bill_company_id INT            NULL,                  -- the company billed (a customer of type company), if any
  company_name    VARCHAR(150)   NULL,
  account_id      INT            NULL,                  -- Customer: account owner / who asked (the company, or the individual)
  invoice_to_id   INT            NULL,                  -- Invoice To: who is responsible for paying (company or individual)
  invoice_to_name VARCHAR(150)   NULL,
  deleted_at      DATETIME       NULL,                  -- set when an admin moves the invoice to Deleted (status='deleted')
  deleted_by      INT            NULL,
  deleted_by_name VARCHAR(100)   NULL,
  delete_reason   VARCHAR(255)   NULL,
  status_before_delete VARCHAR(10) NULL,                -- what a restore puts back
  created_at      TIMESTAMP      DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id)  REFERENCES companies(id),
  FOREIGN KEY (customer_id) REFERENCES customers(id),
  UNIQUE KEY uq_invoice_number (company_id, invoice_number)
);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id   INT            NOT NULL,
  service_id   INT,
  description  VARCHAR(255)   NOT NULL,
  quantity     DECIMAL(10,3)  NOT NULL DEFAULT 1,
  unit_price   DECIMAL(10,2)  NOT NULL,
  vat_category ENUM('S','Z','E','O') DEFAULT 'S',
  vat_rate     DECIMAL(5,4)   NOT NULL DEFAULT 0.05,
  line_amount  DECIMAL(12,2)  NOT NULL,
  vat_amount   DECIMAL(12,2)  NOT NULL DEFAULT 0,
  beneficiary_id   INT          NULL,                   -- Beneficiary: the person who receives this service
  beneficiary_name VARCHAR(150) NULL,
  FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
  FOREIGN KEY (service_id) REFERENCES services(id)
);

-- Payments received from a company on its account (not tied to an invoice)
CREATE TABLE IF NOT EXISTS customer_payments (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  company_id      INT            NOT NULL,
  branch_id       INT            NULL,
  customer_id     INT            NOT NULL,              -- the company (customer of type company) that paid
  receipt_no      VARCHAR(30)    NOT NULL,
  pay_date        DATE           NOT NULL,
  amount          DECIMAL(12,2)  NOT NULL,
  method          ENUM('cash','bank_transfer','cheque','card') DEFAULT 'cash',
  reference       VARCHAR(100)   NULL,
  notes           VARCHAR(500)   NULL,
  created_by      INT            NULL,
  created_by_name VARCHAR(100)   NULL,
  created_at      TIMESTAMP      DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_cp_cust (company_id, customer_id),
  FOREIGN KEY (company_id)  REFERENCES companies(id),
  FOREIGN KEY (customer_id) REFERENCES customers(id)
);

CREATE TABLE IF NOT EXISTS applications (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  company_id      INT           NOT NULL,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  app_number      VARCHAR(30)   NOT NULL       ,
  customer_id     INT,
  customer_name   VARCHAR(150),
  beneficiary_id  INT           NULL,                   -- the person the application is for (customer_id may be their company)
  beneficiary_name VARCHAR(150) NULL,
  invoice_to_id   INT           NULL,                   -- who pays for it
  service_type    VARCHAR(150)  NOT NULL,
  status          ENUM('new','doc_pending','ready_to_submit','submitted','processing','under_process','completed','rejected') DEFAULT 'new',
  priority        ENUM('normal','high','urgent') DEFAULT 'normal',
  govt_ref        VARCHAR(100),
  govt_ref_number VARCHAR(100),
  govt_fee        DECIMAL(10,2) DEFAULT 0,
  service_fee     DECIMAL(10,2) DEFAULT 0,
  assigned_to     VARCHAR(100),
  expected_date   DATE,
  notes           TEXT,
  submitted_at    TIMESTAMP     NULL,
  completed_at    TIMESTAMP     NULL,
  created_at      TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id)  REFERENCES companies(id),
  FOREIGN KEY (customer_id) REFERENCES customers(id),
  UNIQUE KEY uq_app_number (company_id, app_number)
);

CREATE TABLE IF NOT EXISTS application_history (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  application_id INT          NOT NULL,
  from_status    VARCHAR(50),
  to_status      VARCHAR(50)  NOT NULL,
  note           TEXT,
  changed_by     INT,
  created_at     TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (application_id) REFERENCES applications(id),
  FOREIGN KEY (changed_by)     REFERENCES users(id)
);

-- ============================================================
-- ACCOUNTING (double-entry)
-- ============================================================

CREATE TABLE IF NOT EXISTS chart_of_accounts (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT          NOT NULL,
  code         VARCHAR(20)  NOT NULL,
  name         VARCHAR(150) NOT NULL,
  type         ENUM('asset','liability','equity','revenue','expense') NOT NULL,
  is_active    TINYINT(1)   NOT NULL DEFAULT 1,
  UNIQUE KEY uq_coa (company_id, code),
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT           NOT NULL,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  je_number    VARCHAR(30)   NOT NULL,
  reference    VARCHAR(100),
  description  TEXT,
  entry_date   DATE          NOT NULL,
  status       ENUM('draft','posted') DEFAULT 'posted',
  source_type  VARCHAR(30)   NULL,   -- invoice | expense | voucher (auto-posted entries)
  source_id    INT           NULL,
  created_by   INT,
  created_at   TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_je_source (company_id, source_type, source_id),
  FOREIGN KEY (company_id) REFERENCES companies(id),
  FOREIGN KEY (created_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS journal_lines (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  je_id        INT            NOT NULL,
  account_id   INT            NOT NULL,
  description  VARCHAR(255),
  debit        DECIMAL(14,2)  NOT NULL DEFAULT 0,
  credit       DECIMAL(14,2)  NOT NULL DEFAULT 0,
  FOREIGN KEY (je_id)      REFERENCES journal_entries(id) ON DELETE CASCADE,
  FOREIGN KEY (account_id) REFERENCES chart_of_accounts(id)
);

CREATE TABLE IF NOT EXISTS expenses (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT           NOT NULL,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  expense_date DATE          NOT NULL,
  category     VARCHAR(80)   NOT NULL DEFAULT 'General',
  description  VARCHAR(255)  NOT NULL,
  amount       DECIMAL(12,2) NOT NULL DEFAULT 0,
  vat_input    DECIMAL(12,2) NOT NULL DEFAULT 0,
  supplier     VARCHAR(150),
  reference    VARCHAR(100),
  account_id   INT,
  created_at   TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id),
  FOREIGN KEY (account_id) REFERENCES chart_of_accounts(id)
);

CREATE TABLE IF NOT EXISTS cash_vouchers (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT NOT NULL,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  voucher_no   VARCHAR(30) NOT NULL,
  type         ENUM('bank_receipt','bank_payment','petty_in','petty_out') NOT NULL,
  voucher_date DATE NOT NULL,
  account_id   INT NOT NULL,
  amount       DECIMAL(12,2) NOT NULL,
  party        VARCHAR(150),
  description  VARCHAR(255),
  reference    VARCHAR(100),
  created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_cv (company_id, type),
  FOREIGN KEY (company_id) REFERENCES companies(id),
  FOREIGN KEY (account_id) REFERENCES chart_of_accounts(id)
);

CREATE TABLE IF NOT EXISTS invoice_settings (
  company_id INT PRIMARY KEY,
  template   VARCHAR(30) NOT NULL DEFAULT 'classic',
  config     TEXT NULL,
  logo       MEDIUMTEXT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

-- ============================================================
-- VAT / E-INVOICE
-- ============================================================

CREATE TABLE IF NOT EXISTS vat_periods (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT          NOT NULL,
  period_from  DATE         NOT NULL,
  period_to    DATE         NOT NULL,
  output_vat   DECIMAL(12,2) NOT NULL DEFAULT 0,
  input_vat    DECIMAL(12,2) NOT NULL DEFAULT 0,
  net_vat      DECIMAL(12,2) GENERATED ALWAYS AS (output_vat - input_vat) STORED,
  status       ENUM('open','filed') DEFAULT 'open',
  filed_at     TIMESTAMP    NULL,
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

CREATE TABLE IF NOT EXISTS einvoice_queue (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  company_id      INT          NOT NULL,
  invoice_id      INT          NOT NULL,
  status          ENUM('pending','submitted','cleared','failed') DEFAULT 'pending',
  attempts        INT          NOT NULL DEFAULT 0,
  last_attempt    TIMESTAMP    NULL,
  next_retry      TIMESTAMP    NULL,
  asp_uuid        VARCHAR(100),
  asp_response    JSON,
  created_at      TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id),
  FOREIGN KEY (invoice_id) REFERENCES invoices(id)
);

CREATE TABLE IF NOT EXISTS einvoice_logs (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT          NOT NULL,
  invoice_id   INT,
  level        ENUM('INFO','WARN','ERROR') DEFAULT 'INFO',
  message      TEXT         NOT NULL,
  created_at   TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

CREATE TABLE IF NOT EXISTS einvoice_settings (
  company_id     INT PRIMARY KEY,
  mode           ENUM('sandbox','production') NOT NULL DEFAULT 'sandbox',
  peppol_id      VARCHAR(100),
  asp_name       VARCHAR(120),
  base_url       VARCHAR(255),
  client_id      VARCHAR(255),
  client_secret  VARCHAR(255),
  updated_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

-- ============================================================
-- LEADS & QUOTATIONS
-- ============================================================

CREATE TABLE IF NOT EXISTS leads (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  company_id   INT           NOT NULL,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  name         VARCHAR(150)  NOT NULL,
  phone        VARCHAR(30),
  email        VARCHAR(150),
  company_name VARCHAR(150),
  source       ENUM('walk_in','referral','online','phone','whatsapp','other') DEFAULT 'walk_in',
  notes        TEXT,
  created_at   TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

CREATE TABLE IF NOT EXISTS quotations (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  company_id    INT           NOT NULL,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  quote_number  VARCHAR(30)   NOT NULL       ,
  lead_id       INT           DEFAULT NULL,
  lead_name     VARCHAR(150),
  lead_phone    VARCHAR(30),
  lead_email    VARCHAR(150),
  lead_company  VARCHAR(150),
  customer_id   INT           DEFAULT NULL,             -- saved customer (company or individual) the quote is for
  invoice_to_id INT           DEFAULT NULL,             -- who will pay
  issue_date    DATE          NOT NULL,
  valid_until   DATE          DEFAULT NULL,
  subtotal      DECIMAL(12,2) DEFAULT 0.00,
  discount_amt  DECIMAL(12,2) DEFAULT 0.00,
  vat_amount    DECIMAL(12,2) DEFAULT 0.00,
  total         DECIMAL(12,2) DEFAULT 0.00,
  status        ENUM('draft','sent','accepted','rejected','invoiced','expired') DEFAULT 'draft',
  notes         TEXT,
  terms_text    TEXT,
  invoice_id    INT           DEFAULT NULL,
  created_by    INT           DEFAULT NULL,
  created_at    TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id) REFERENCES companies(id),
  UNIQUE KEY uq_quote_number (company_id, quote_number)
);

CREATE TABLE IF NOT EXISTS quotation_lines (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  quotation_id   INT           NOT NULL,
  service_id     INT           DEFAULT NULL,
  description    VARCHAR(255)  NOT NULL,
  quantity       DECIMAL(10,3) DEFAULT 1.000,
  unit_price     DECIMAL(10,2) NOT NULL,
  vat_category   ENUM('S','Z','E','O') DEFAULT 'S',
  vat_rate       DECIMAL(5,4)  DEFAULT 0.0500,
  line_amount    DECIMAL(12,2) NOT NULL,
  vat_amount     DECIMAL(12,2) DEFAULT 0.00,
  beneficiary_id   INT          DEFAULT NULL,           -- employee this line is for
  beneficiary_name VARCHAR(150) DEFAULT NULL,
  FOREIGN KEY (quotation_id) REFERENCES quotations(id) ON DELETE CASCADE
);

-- ============================================================
-- DOCUMENTS
-- ============================================================

CREATE TABLE IF NOT EXISTS documents (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  company_id      INT          NOT NULL,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  customer_id     INT,
  application_id  INT,
  name            VARCHAR(200) NOT NULL,
  file_path       VARCHAR(500) NOT NULL,
  file_size       INT,
  mime_type       VARCHAR(100),
  expires_at      DATE,
  doc_number      VARCHAR(60)  NULL,                  -- the number on the document (Emirates ID no., passport no., licence no.…)
  uploaded_by     INT,
  last_reminded_at TIMESTAMP   NULL,
  reminder_count  INT          NOT NULL DEFAULT 0,
  created_at      TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (company_id)     REFERENCES companies(id),
  FOREIGN KEY (customer_id)    REFERENCES customers(id),
  FOREIGN KEY (application_id) REFERENCES applications(id),
  FOREIGN KEY (uploaded_by)    REFERENCES users(id)
);

-- Every renewal reminder sent (or attempted) to a customer
CREATE TABLE IF NOT EXISTS reminder_log (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  company_id    INT          NOT NULL,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  document_id   INT          NULL,
  customer_id   INT          NULL,
  channel       VARCHAR(20)  NOT NULL DEFAULT 'whatsapp',
  mode          VARCHAR(10)  NOT NULL DEFAULT 'manual',   -- manual (staff clicked) | auto (sent by the scheduler)
  stage_days    INT          NULL,                        -- auto reminders: 30 / 14 / 7 / 1 / 0 days before expiry
  status        VARCHAR(10)  NOT NULL DEFAULT 'sent',     -- sent | failed
  phone         VARCHAR(30)  NULL,
  message       TEXT         NULL,
  error         VARCHAR(300) NULL,
  sent_by       INT          NULL,
  created_at    TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rl_doc (document_id, stage_days, status)
);

-- Cashier shifts: opening float, expected vs counted cash, difference
CREATE TABLE IF NOT EXISTS shifts (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  company_id     INT           NOT NULL,
  branch_id    INT           NULL,                  -- the branch it belongs to (see branches)
  user_id        INT           NULL,
  user_name      VARCHAR(100)  NULL,
  opened_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at      TIMESTAMP     NULL,
  opening_cash   DECIMAL(12,2) NOT NULL DEFAULT 0,
  cash_sales     DECIMAL(12,2) NOT NULL DEFAULT 0,
  card_sales     DECIMAL(12,2) NOT NULL DEFAULT 0,
  transfer_sales DECIMAL(12,2) NOT NULL DEFAULT 0,
  credit_sales   DECIMAL(12,2) NOT NULL DEFAULT 0,
  expected_cash  DECIMAL(12,2) NULL,
  counted_cash   DECIMAL(12,2) NULL,
  difference     DECIMAL(12,2) NULL,                       -- counted - expected (negative = cash short)
  invoice_count  INT           NOT NULL DEFAULT 0,
  notes          VARCHAR(300)  NULL,
  status         VARCHAR(10)   NOT NULL DEFAULT 'open',
  INDEX idx_shift (company_id, status, opened_at)
);

-- ============================================================
-- SEED DATA
-- ============================================================

INSERT INTO plans (name, price_monthly, price_annual, max_users, max_branches, features) VALUES
('Starter',      1200.00, 12000.00,  3,  1,    '["POS & Sales","Customer management","Basic reports","Email support"]'),
('Professional', 2500.00, 25000.00,  10, 3,    '["Full accounting","Application tracking","Document management","WhatsApp notifications","UAE VAT reports","Priority support"]'),
('Enterprise',   4500.00, 48000.00,  999,NULL, '["All Professional features","UAE e-invoicing","Multi-branch","Custom integrations","Dedicated account manager","SLA 99.9%"]')
ON DUPLICATE KEY UPDATE name=name;

INSERT INTO companies (name, name_ar, trn, cr_number, email, phone, address, emirate, plan_id, status) VALUES
('Al Noor Typing & Photocopying', 'النور للطباعة والتصوير', '100234567890003', 'CN-2021-0045', 'info@alnoor.ae', '+971501234567', 'Shop 12, Al Nahda Complex', 'Dubai',    3, 'active'),
('Gulf Services LLC',             'خليج للخدمات',           '100987654300003', 'CN-2019-0122', 'info@gulfserv.ae','+971502345678', 'Office 5, Bur Dubai',         'Dubai',    2, 'active'),
('Emirates Doc Centre',           NULL,                      NULL,              NULL,            'info@edc.ae',     '+971503456789', 'Sharjah City Centre',         'Sharjah',  1, 'trial'),
('Sharjah Typing Hub',            NULL,                      '100456789100003', 'CN-2018-0300', 'info@shjtypng.ae','+971504567890', 'Al Qasba, Sharjah',           'Sharjah',  3, 'active'),
('Ajman Typing Office',           NULL,                      NULL,              NULL,            'info@ajmantyp.ae','+971505678901', 'Ajman Free Zone',             'Ajman',    2, 'suspended')
ON DUPLICATE KEY UPDATE name=name;

INSERT INTO users (company_id, name, email, password, role) VALUES
(NULL, 'Super Admin',      'admin@alnoor.ae',       '$2b$10$placeholder_hash_superadmin', 'superadmin'),
(1,    'Ahmed Al Mazrouei','ahmed@alnoor.ae',        '$2b$10$placeholder_hash_admin1',     'admin'),
(2,    'Sara Hassan',      'sara@gulfserv.ae',       '$2b$10$placeholder_hash_mgr1',       'manager'),
(3,    'Omar Khalid',      'omar@edc.ae',            '$2b$10$placeholder_hash_op1',        'operator')
ON DUPLICATE KEY UPDATE name=name;

-- Services for company 1 (Al Noor)
INSERT INTO services (company_id, name, category, unit_price, vat_category) VALUES
(1, 'Emirates ID Typing',      'Government',  250.00, 'S'),
(1, 'Visa Application',        'Government', 1200.00, 'S'),
(1, 'Visa Renewal',            'Government',  900.00, 'S'),
(1, 'MOHRE Labour Contract',   'Government',  350.00, 'S'),
(1, 'Medical Typing',          'Government',  180.00, 'S'),
(1, 'Trade Licence Renewal',   'Government',  500.00, 'S'),
(1, 'Photocopy A4 B&W',        'Photocopy',    0.50, 'S'),
(1, 'Photocopy A4 Colour',     'Photocopy',    1.00, 'S'),
(1, 'Scan to PDF',             'Photocopy',    5.00, 'S'),
(1, 'Lamination A4',           'Photocopy',    5.00, 'S'),
(1, 'Binding',                 'Photocopy',   15.00, 'S'),
(1, 'Passport Typing',         'Government',  150.00, 'S')
ON DUPLICATE KEY UPDATE name=name;

-- Chart of accounts for company 1
INSERT INTO chart_of_accounts (company_id, code, name, type) VALUES
(1, '1100', 'Cash',                   'asset'),
(1, '1200', 'Accounts Receivable',    'asset'),
(1, '2100', 'Accounts Payable',       'liability'),
(1, '2200', 'VAT Payable',            'liability'),
(1, '3100', 'Owner Equity',           'equity'),
(1, '4100', 'Service Revenue',        'revenue'),
(1, '4200', 'Govt Fee Pass-through',  'revenue'),
(1, '5100', 'Rent Expense',           'expense'),
(1, '5200', 'Salaries Expense',       'expense'),
(1, '5300', 'Utilities Expense',      'expense')
ON DUPLICATE KEY UPDATE name=name;
