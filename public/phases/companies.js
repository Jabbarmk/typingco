// Companies: company accounts (staff, documents, invoices, statement, payments received on account).
// A company is a customer of type 'company'; its staff are customers whose parent_id is the company.
// Uses the page's globals: apiFetch, CID, showToast, dEsc, openModal, closeModal, can, CUSTOMERS, COMPANY, INV_SET,
// INV_DEFAULTS, QT_CSS, docHeadHtml, aedWords, ymdOf, ensureMobile, viewSavedInvoice, editCustomer.
;(function () {
  const e = v => dEsc(v)
  const n2 = v => (Number(v) || 0).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const aed = v => 'AED ' + n2(v)
  const fmtD = v => { const y = typeof ymdOf === 'function' ? ymdOf(v) : String(v || '').slice(0, 10); return y ? new Date(y + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—' }
  const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10) }
  const errMsg = err => { let m = err && err.message || String(err); try { m = JSON.parse(m).error || m } catch (_) {} return m }
  const METHOD = { cash: 'Cash', bank_transfer: 'Bank transfer', cheque: 'Cheque', card: 'Card' }
  const PAYLBL = { cash: 'Paid — cash', card: 'Paid — card', bank_transfer: 'Paid — bank', customer_credit: 'On account' }
  const balTxt = b => b < -0.004 ? 'Advance ' + aed(-b) : aed(b)

  const S = { list: null, co: null, st: null, tab: 'overview', f: { from: '', to: '', svc: '', emp: '' }, services: null, docs: null,
    staff: null, apps: null, act: null, af: { from: '', to: '', type: '' }, ef: { q: '', st: 'active' }, grid: null }
  const cust = id => (typeof CUSTOMERS !== 'undefined' ? CUSTOMERS : []).find(c => c.id === id)
  const ini = s => String(s || '?').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase()

  // ── page markup ─────────────────────────────────────────────
  function mount() {
    const page = document.getElementById('page-companies')
    if (!page || page.dataset.ready) return
    page.dataset.ready = '1'
    page.innerHTML = `
<style>
  .co-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:16px}
  .co-stat{padding:14px 16px}.co-stat .v{font-size:20px;font-weight:800;color:var(--fg)}.co-stat .l{font-size:11px;color:var(--fg3);text-transform:uppercase;letter-spacing:.05em;font-weight:700}
  .co-bal{color:var(--red,#c62828)}.co-adv{color:var(--green)}
  .co-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:14px 0}
  .co-tabs button{padding:8px 14px;border-radius:999px;border:1.5px solid var(--border);background:var(--surface);font-weight:700;font-size:12.5px;cursor:pointer;color:var(--fg2)}
  .co-tabs button.on{background:var(--accent);border-color:var(--accent);color:#fff}
  .co-filters{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px}
  .co-filters label{font-size:11px;font-weight:700;color:var(--fg3);display:block;margin-bottom:3px}
  .co-filters input,.co-filters select{width:auto;font-size:12.5px;padding:7px 10px;min-height:36px}
  .co-sec{font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;color:var(--fg3);margin:18px 0 8px}
  .co-pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700}
  .co-pill.acc{background:#fff4e5;color:#b45309}.co-pill.paid{background:var(--green-light);color:var(--green)}
  .co-pill.exp{background:#fdecec;color:#c62828}.co-pill.soon{background:#fff4e5;color:#b45309}.co-pill.ok{background:var(--surface2);color:var(--fg3)}
  .co-head{display:flex;justify-content:space-between;gap:14px;flex-wrap:wrap;align-items:flex-start}
  .co-actions{display:flex;gap:8px;flex-wrap:wrap}
  #page-companies td.r,#page-companies th.r{text-align:right}
  .co-ov{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:14px}
  @media(max-width:900px){.co-ov{grid-template-columns:1fr}}
  .co-kv{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px}
  .co-kv div{background:var(--surface2);border-radius:8px;padding:9px 11px;font-size:13px;min-width:0}
  .co-kv span{display:block;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--fg3);font-weight:700;margin-bottom:2px}
  .co-qa{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
  .co-qa button{display:flex;align-items:center;gap:8px;padding:11px 12px;border:1.5px solid var(--border);border-radius:12px;background:var(--surface);font:inherit;font-weight:700;font-size:12.5px;cursor:pointer;color:var(--fg);text-align:left}
  .co-qa button:hover{border-color:var(--accent);color:var(--accent)}
  .co-qa button i{font-style:normal;font-size:17px}
  .co-tl{display:flex;flex-direction:column}
  .co-tl-row{display:grid;grid-template-columns:34px 1fr auto;gap:10px;padding:9px 4px;border-bottom:1px solid var(--border);align-items:start}
  .co-tl-ic{width:30px;height:30px;border-radius:9px;display:flex;align-items:center;justify-content:center;font-size:14px;background:var(--surface2)}
  .co-tl-row .t{font-weight:700;font-size:13px}.co-tl-row .d{font-size:12px;color:var(--fg3)}.co-tl-row .m{text-align:right;font-size:12px;color:var(--fg3);white-space:nowrap}
  .co-ava{width:30px;height:30px;border-radius:9px;background:#e6f4ff;color:#0ea5e9;font-size:11px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;overflow:hidden;vertical-align:middle;flex-shrink:0}
  .co-ava img{width:100%;height:100%;object-fit:cover}
  .co-grid-t input,.co-grid-t select{font-size:12px;padding:5px 7px;min-height:30px;width:100%}
  .co-grid-t td{padding:3px 4px}.co-grid-t th{font-size:10.5px;white-space:nowrap}
  .co-bad td{background:#fdecec}
</style>
<div id="co-list-view">
  <div class="co-stats" id="co-stats"></div>
  <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
    <div class="search-bar" style="min-width:240px;">
      <svg width="13" height="13" fill="none" stroke="var(--fg3)" stroke-width="2" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      <input type="text" id="co-search" placeholder="Search companies…" oninput="Companies.renderList()">
    </div>
    <div class="co-actions">
      <label style="display:flex;gap:6px;align-items:center;font-size:12.5px;font-weight:600;"><input type="checkbox" id="co-due-only" onchange="Companies.renderList()" style="width:auto;min-height:0;"> Balance due only</label>
      <button class="btn btn-secondary btn-sm" onclick="Companies.printSummary()">🖨 Print summary</button>
      <button class="btn btn-secondary btn-sm" onclick="Companies.excelSummary()">⬇ Excel</button>
      <button class="btn btn-primary btn-sm needs-customers_edit" onclick="Companies.newCompany()">+ New Company</button>
    </div>
  </div>
  <div class="card"><div class="tw"><table>
    <thead><tr><th>Company</th><th class="r">Staff</th><th class="r">Invoices</th><th class="r">Billed</th><th class="r">On account</th><th class="r">Received</th><th class="r">Balance due</th><th>Last payment</th><th>Documents</th><th></th></tr></thead>
    <tbody id="co-tbody"><tr><td colspan="10" style="text-align:center;padding:24px;color:var(--fg3);">Loading…</td></tr></tbody>
  </table></div></div>
</div>
<div id="co-view" style="display:none;"></div>`
    document.body.insertAdjacentHTML('beforeend', `
<div class="modal-overlay" id="co-pay-modal" hidden onclick="if(event.target===this)closeModal('co-pay-modal')">
  <div class="modal" style="max-width:460px;width:95vw;">
    <div class="modal-header"><span class="modal-title">Receive payment</span><button class="close-btn" onclick="closeModal('co-pay-modal')">✕</button></div>
    <div class="modal-body">
      <div id="co-pay-info" style="font-size:13px;margin-bottom:12px;"></div>
      <div class="form-grid">
        <div class="fg"><label>Amount (AED)</label><input id="co-pay-amt" type="number" inputmode="decimal" min="0" step="0.01"></div>
        <div class="fg"><label>Date</label><input id="co-pay-date" type="date"></div>
        <div class="fg"><label>Method</label><select id="co-pay-method"><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option><option value="card">Card</option></select></div>
        <div class="fg"><label>Reference <small>(cheque / transfer no.)</small></label><input id="co-pay-ref" maxlength="100"></div>
        <div class="fg full"><label>Note</label><input id="co-pay-notes" maxlength="500"></div>
      </div>
      <label style="display:flex;gap:8px;align-items:center;font-weight:500;margin-top:10px;"><input type="checkbox" id="co-pay-print" checked style="width:auto;min-height:0;"> Print the receipt after saving</label>
    </div>
    <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;padding:12px 18px;">
      <button class="btn btn-secondary" onclick="closeModal('co-pay-modal')">Cancel</button>
      <button class="btn btn-primary" id="co-pay-save" onclick="Companies.savePayment()">Save payment</button>
    </div>
  </div>
</div>
<div class="modal-overlay" id="co-open-modal" hidden onclick="if(event.target===this)closeModal('co-open-modal')">
  <div class="modal" style="max-width:420px;width:95vw;">
    <div class="modal-header"><span class="modal-title">Opening balance</span><button class="close-btn" onclick="closeModal('co-open-modal')">✕</button></div>
    <div class="modal-body">
      <div style="font-size:12.5px;color:var(--fg3);margin-bottom:10px;">What the company owed before its bills were recorded here. It starts the statement and posts to Accounting (Accounts Receivable).</div>
      <div class="form-grid">
        <div class="fg"><label>Amount owed (AED)</label><input id="co-open-amt" type="number" inputmode="decimal" step="0.01"></div>
        <div class="fg"><label>As of date</label><input id="co-open-date" type="date"></div>
      </div>
    </div>
    <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;padding:12px 18px;">
      <button class="btn btn-secondary" onclick="closeModal('co-open-modal')">Cancel</button>
      <button class="btn btn-primary" onclick="Companies.saveOpening()">Save</button>
    </div>
  </div>
</div>
<div class="modal-overlay" id="co-staff-modal" hidden onclick="if(event.target===this)closeModal('co-staff-modal')">
  <div class="modal" style="max-width:460px;width:95vw;">
    <div class="modal-header"><span class="modal-title">Add staff</span><button class="close-btn" onclick="closeModal('co-staff-modal')">✕</button></div>
    <div class="modal-body">
      <div class="form-grid">
        <div class="fg"><label>Employee name</label><input id="co-staff-name" maxlength="150"></div>
        <div class="fg"><label>Mobile <small>(optional)</small></label><input id="co-staff-phone" type="tel" inputmode="tel" placeholder="05X XXX XXXX"></div>
      </div>
      <div class="co-sec">Or move an existing customer to this company</div>
      <input id="co-staff-find" placeholder="Search saved customers by name or mobile…" oninput="Companies.findStaff()" autocomplete="off">
      <div id="co-staff-found" style="max-height:220px;overflow:auto;margin-top:6px;"></div>
    </div>
    <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;padding:12px 18px;">
      <button class="btn btn-secondary" onclick="closeModal('co-staff-modal')">Close</button>
      <button class="btn btn-primary" onclick="Companies.saveStaff()">Add employee</button>
    </div>
  </div>
</div>
<div class="modal-overlay" id="co-tr-modal" hidden onclick="if(event.target===this)closeModal('co-tr-modal')">
  <div class="modal" style="max-width:440px;width:95vw;">
    <div class="modal-header"><span class="modal-title">Transfer employee</span><button class="close-btn" onclick="closeModal('co-tr-modal')">✕</button></div>
    <div class="modal-body">
      <div id="co-tr-info" style="font-size:13px;margin-bottom:12px;"></div>
      <div class="form-grid">
        <div class="fg full"><label>Move to</label><select id="co-tr-to"></select></div>
        <div class="fg"><label>From date</label><input id="co-tr-date" type="date"></div>
        <div class="fg"><label>Designation <small>(new company)</small></label><input id="co-tr-desig" maxlength="100"></div>
      </div>
      <div style="font-size:12px;color:var(--fg3);margin-top:10px;">Past bills stay on the old company's statement. New bills go to the new company. Documents move with the person.</div>
    </div>
    <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;padding:12px 18px;">
      <button class="btn btn-secondary" onclick="closeModal('co-tr-modal')">Cancel</button>
      <button class="btn btn-primary" id="co-tr-save" onclick="Companies.saveTransfer()">Transfer</button>
    </div>
  </div>
</div>
<div class="modal-overlay" id="co-grid-modal" hidden onclick="if(event.target===this)closeModal('co-grid-modal')">
  <div class="modal" style="max-width:1180px;width:97vw;">
    <div class="modal-header"><span class="modal-title" id="co-grid-title">Add employees</span><button class="close-btn" onclick="closeModal('co-grid-modal')">✕</button></div>
    <div class="modal-body">
      <div id="co-grid-info" style="font-size:12.5px;color:var(--fg3);margin-bottom:10px;"></div>
      <div class="tw" style="max-height:58vh;overflow:auto;"><table class="co-grid-t"><thead><tr><th>#</th><th>Name *</th><th>Mobile</th><th>Designation</th><th>Nationality</th><th>Emirates ID</th><th>EID expiry</th><th>Passport</th><th>Passport expiry</th><th>Visa / UID</th><th>Visa expiry</th><th></th></tr></thead>
        <tbody id="co-grid-body"></tbody></table></div>
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
        <button class="btn btn-secondary btn-sm" onclick="Companies.gridAdd(5)">+ 5 rows</button>
        <button class="btn btn-secondary btn-sm" onclick="Companies.importExcel()">⬆ Fill from Excel…</button>
        <button class="btn btn-secondary btn-sm" onclick="Companies.excelTemplate()">⬇ Excel template</button>
        <input type="file" id="co-grid-file" accept=".xlsx,.xls,.csv" hidden onchange="Companies.readExcel(this)">
      </div>
      <div id="co-grid-result" style="margin-top:10px;font-size:12.5px;"></div>
    </div>
    <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;padding:12px 18px;">
      <button class="btn btn-secondary" onclick="closeModal('co-grid-modal')">Close</button>
      <button class="btn btn-primary" id="co-grid-save" onclick="Companies.gridSave()">Save employees</button>
    </div>
  </div>
</div>
<div class="modal-overlay" id="co-next-modal" hidden onclick="if(event.target===this)closeModal('co-next-modal')">
  <div class="modal" style="max-width:460px;width:95vw;">
    <div class="modal-header"><span class="modal-title">Company saved</span><button class="close-btn" onclick="closeModal('co-next-modal')">✕</button></div>
    <div class="modal-body">
      <div id="co-next-info" style="font-size:13.5px;margin-bottom:14px;"></div>
      <div class="co-qa" id="co-next-actions"></div>
    </div>
  </div>
</div>`)
  }

  // ── list ────────────────────────────────────────────────────
  async function load() {
    mount()
    showList()
    try {
      S.list = await apiFetch(`/${CID}/companies`)
      renderList()
    } catch (err) {
      document.getElementById('co-tbody').innerHTML = `<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--red);">${e(errMsg(err))}</td></tr>`
    }
  }
  function showList() {
    document.getElementById('co-list-view').style.display = ''
    document.getElementById('co-view').style.display = 'none'
    S.co = null
  }
  function docPill(c) {
    if (c.docs_expired) return `<span class="co-pill exp">${c.docs_expired} expired</span>${c.docs_expiring ? ` <span class="co-pill soon">${c.docs_expiring} ≤30 days</span>` : ''}`
    if (c.docs_expiring) return `<span class="co-pill soon">${c.docs_expiring} expiring ≤30 days</span>`
    return '<span style="color:var(--fg3);font-size:12px;">—</span>'
  }
  function renderList() {
    if (!S.list) return
    const q = (document.getElementById('co-search').value || '').toLowerCase().trim()
    const dueOnly = document.getElementById('co-due-only').checked
    const rows = S.list.companies.filter(c => (!q || (c.name + ' ' + (c.phone || '') + ' ' + (c.trn || '')).toLowerCase().includes(q)) && (!dueOnly || c.balance > 0.004))
    const t = S.list.totals
    document.getElementById('co-stats').innerHTML = [
      ['Companies', S.list.companies.length, ''], ['Total billed', aed(t.billed), ''], ['Received', aed(t.received), ''],
      ['Balance due', aed(t.balance), 'co-bal'],
    ].map(([l, v, c]) => `<div class="card co-stat"><div class="l">${l}</div><div class="v ${c}">${v}</div></div>`).join('')
    document.getElementById('co-tbody').innerHTML = rows.length ? rows.map(c => `<tr style="cursor:pointer;" onclick="Companies.open(${c.id})">
      <td><div style="font-weight:700;">${e(c.name)}</div><div style="font-size:11px;color:var(--fg3);">${e([c.phone, c.trn && 'TRN ' + c.trn].filter(Boolean).join(' · '))}</div></td>
      <td class="r">${c.staff}</td><td class="r">${c.invoices}</td><td class="r">${n2(c.billed)}</td><td class="r">${n2(c.on_account)}</td><td class="r">${n2(c.received)}</td>
      <td class="r" style="font-weight:800;"><span class="${c.balance > 0.004 ? 'co-bal' : c.balance < -0.004 ? 'co-adv' : ''}">${balTxt(c.balance)}</span></td>
      <td>${c.last_payment ? fmtD(c.last_payment) : '—'}</td><td>${docPill(c)}</td>
      <td><button class="btn btn-secondary btn-xs" onclick="event.stopPropagation();Companies.open(${c.id})">Open</button></td></tr>`).join('')
      : `<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--fg3);">${S.list.companies.length ? 'No company matches' : 'No companies yet — add one with “+ New Company”, or in Billing type a company name'}</td></tr>`
  }

  // ── one company ─────────────────────────────────────────────
  async function open(id, tab) {
    mount()
    if (typeof nav === 'function' && !document.getElementById('page-companies').classList.contains('active')) {
      const item = document.querySelector('.nav-item[onclick*="companies"]')
      nav('companies', item, { keep: true })
    }
    S.co = { id }
    S.tab = tab || 'overview'
    S.f = { from: '', to: '', svc: '', emp: '' }
    S.af = { from: '', to: '', type: '' }
    S.docs = null; S.staff = null; S.apps = null; S.act = null
    document.getElementById('co-list-view').style.display = 'none'
    const v = document.getElementById('co-view')
    v.style.display = ''
    v.innerHTML = '<div style="padding:30px;text-align:center;color:var(--fg3);">Loading…</div>'
    if (!S.services) { try { S.services = await apiFetch(`/${CID}/services?all=1`) } catch (_) { S.services = [] } }
    await refresh()
  }
  function query() {
    const p = new URLSearchParams()
    if (S.f.from) p.set('from', S.f.from)
    if (S.f.to) p.set('to', S.f.to)
    if (S.f.svc.startsWith('c:')) p.set('category', S.f.svc.slice(2))
    else if (S.f.svc.startsWith('s:')) p.set('service_id', S.f.svc.slice(2))
    if (S.f.emp) p.set('employee_id', S.f.emp)
    return p.toString()
  }
  async function refresh() {
    try {
      S.st = await apiFetch(`/${CID}/companies/${S.co.id}/statement?${query()}`)
      S.co = S.st.company
      render()
    } catch (err) {
      document.getElementById('co-view').innerHTML = `<div class="card card-body" style="color:var(--red);">${e(errMsg(err))} <button class="btn btn-secondary btn-sm" onclick="Companies.load()">← Back</button></div>`
    }
  }
  function render() {
    const st = S.st, co = st.company, sm = st.summary
    const nStaff = st.staff.filter(s => s.current && s.is_active).length
    const tabs = [['overview', 'Overview'], ['employees', `Employees (${nStaff})`], ['applications', 'Services / Applications'], ['documents', 'Documents'],
      ['invoices', 'Invoices & Payments'], ['statement', 'Statement'], ['history', 'Transaction History']]
    const cc = cust(co.id) || {}
    document.getElementById('co-view').innerHTML = `
      <div style="margin-bottom:10px;"><button class="btn btn-secondary btn-sm" onclick="Companies.load()">← All companies</button></div>
      <div class="card card-body">
        <div class="co-head">
          <div>
            <div style="font-size:20px;font-weight:800;">🏢 ${e(co.name)} ${cc.is_active === false ? '<span class="badge b-gray" style="vertical-align:middle;">Inactive</span>' : ''}</div>
            <div style="font-size:12.5px;color:var(--fg3);">${e([co.phone, co.email, co.trn && 'TRN ' + co.trn].filter(Boolean).join(' · ') || 'No contact details')}</div>
            <div style="font-size:12px;color:var(--fg3);margin-top:4px;">Opening balance: <b>${aed(co.opening_balance)}</b>${co.opening_date ? ' as of ' + fmtD(co.opening_date) : ''}
              <a href="#" onclick="event.preventDefault();Companies.editOpening()" style="margin-left:6px;">edit</a> · <a href="#" class="needs-customers_edit" onclick="event.preventDefault();editCustomer(${co.id})">edit company</a>
              · <a href="#" class="needs-customers_edit" onclick="event.preventDefault();Companies.setActive(${co.id}, ${cc.is_active === false})">${cc.is_active === false ? 'reactivate' : 'deactivate'}</a></div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;color:var(--fg3);">${sm.balance < -0.004 ? 'Advance (credit)' : 'Balance due'}${S.f.to ? ' at ' + fmtD(S.f.to) : ''}</div>
            <div style="font-size:26px;font-weight:800;" class="${sm.balance > 0.004 ? 'co-bal' : sm.balance < -0.004 ? 'co-adv' : ''}">${aed(Math.abs(sm.balance))}</div>
            <div class="co-actions" style="justify-content:flex-end;margin-top:8px;">
              <button class="btn btn-primary btn-sm" onclick="Companies.pay()">💵 Receive payment</button>
              <button class="btn btn-secondary btn-sm" onclick="Companies.printStatement()">🖨 Print / PDF</button>
              <button class="btn btn-secondary btn-sm" onclick="Companies.whatsapp()">WhatsApp</button>
              <button class="btn btn-secondary btn-sm" onclick="Companies.excel()">⬇ Excel</button>
            </div>
          </div>
        </div>
      </div>
      <div class="co-tabs">${tabs.map(([k, l]) => `<button class="${S.tab === k ? 'on' : ''}" onclick="Companies.tab('${k}')">${l}</button>`).join('')}</div>
      <div id="co-tab-body"></div>`
    renderTab()
  }
  function filtersHtml(withSvc) {
    const st = S.st
    const cats = [...new Set((S.services || []).map(s => s.category).filter(Boolean))].sort()
    const svcOpts = `<option value="">All services</option>${cats.length ? `<optgroup label="Category">${cats.map(c => `<option value="c:${e(c)}" ${S.f.svc === 'c:' + c ? 'selected' : ''}>${e(c)}</option>`).join('')}</optgroup>` : ''}
      <optgroup label="Service">${(S.services || []).map(s => `<option value="s:${s.id}" ${S.f.svc === 's:' + s.id ? 'selected' : ''}>${e(s.name)}</option>`).join('')}</optgroup>`
    const empOpts = `<option value="">All (company + staff)</option><option value="company" ${S.f.emp === 'company' ? 'selected' : ''}>Company itself</option>${st.staff.map(s => `<option value="${s.id}" ${String(S.f.emp) === String(s.id) ? 'selected' : ''}>${e(s.name)}${s.current ? '' : ' (former)'}</option>`).join('')}`
    return `<div class="co-filters">
      <div><label>From</label><input type="date" value="${S.f.from}" onchange="Companies.setF('from',this.value)"></div>
      <div><label>To</label><input type="date" value="${S.f.to}" onchange="Companies.setF('to',this.value)"></div>
      <div><label>Quick</label><select onchange="Companies.range(this.value);this.value=''"><option value="">Choose…</option><option value="tm">This month</option><option value="lm">Last month</option><option value="ty">This year</option><option value="all">All dates</option></select></div>
      ${withSvc ? `<div><label>Service type</label><select onchange="Companies.setF('svc',this.value)">${svcOpts}</select></div>
      <div><label>Employee</label><select onchange="Companies.setF('emp',this.value)">${empOpts}</select></div>` : ''}
    </div>`
  }
  function invTable(list, withEmp = true) {
    if (!list.length) return '<div style="padding:18px;text-align:center;color:var(--fg3);">No invoices for this selection</div>'
    return `<div class="tw"><table><thead><tr><th>Date</th><th>Invoice</th>${withEmp ? '<th>Employee</th>' : ''}<th>Services</th><th class="r">Amount</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map(i => `<tr><td>${fmtD(i.date)}</td><td style="font-family:'DM Mono',monospace;font-size:11.5px;">${e(i.invoice_number)}</td>${withEmp ? `<td>${e(i.employee || (i.customer_id === S.co.id ? '—' : i.customer_name || '—'))}</td>` : ''}
        <td style="max-width:320px;">${e(i.services || '')}</td><td class="r" style="font-weight:700;">${n2(i.total)}</td>
        <td><span class="co-pill ${i.on_account ? 'acc' : 'paid'}">${PAYLBL[i.payment_method] || e(i.payment_method)}</span></td>
        <td><button class="btn btn-secondary btn-xs" onclick="viewSavedInvoice(${i.id})">View</button></td></tr>`).join('')}
      </tbody></table></div>`
  }
  function payTable(list) {
    if (!list.length) return '<div style="padding:18px;text-align:center;color:var(--fg3);">No payments in this period</div>'
    return `<div class="tw"><table><thead><tr><th>Date</th><th>Receipt</th><th>Method</th><th>Reference</th><th>Note</th><th>By</th><th class="r">Amount</th><th></th></tr></thead><tbody>
      ${list.map(p => `<tr><td>${fmtD(p.date)}</td><td style="font-family:'DM Mono',monospace;font-size:11.5px;">${e(p.receipt_no)}</td><td>${METHOD[p.method] || e(p.method)}</td><td>${e(p.reference || '')}</td><td>${e(p.notes || '')}</td><td>${e(p.created_by_name || '')}</td>
        <td class="r" style="font-weight:700;">${n2(p.amount)}</td>
        <td style="white-space:nowrap;"><button class="btn btn-secondary btn-xs" onclick="Companies.printReceipt(${p.id})">Receipt</button>
        ${can('sales_delete') ? `<button class="btn btn-xs" style="background:#fdecec;color:#c62828;border:1px solid #c62828;" onclick="Companies.delPayment(${p.id})">Delete</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>`
  }
  function ledgerTable(rows) {
    return `<div class="tw"><table><thead><tr><th>Date</th><th>Reference</th><th>Details</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">Balance</th></tr></thead><tbody>
      ${rows.map(l => `<tr${l.kind === 'open' ? ' style="background:var(--surface2);font-weight:600;"' : ''}><td>${l.date ? fmtD(l.date) : ''}</td><td style="font-family:'DM Mono',monospace;font-size:11.5px;">${e(l.ref || '')}</td><td>${e(l.details)}</td>
        <td class="r">${l.debit ? n2(l.debit) : ''}</td><td class="r">${l.credit ? n2(l.credit) : ''}</td><td class="r" style="font-weight:700;">${balTxt(l.balance)}</td></tr>`).join('')}
      </tbody></table></div>`
  }
  function summaryCards(sm) {
    return `<div class="co-stats">${[
      [S.f.from ? 'Brought forward' : 'Opening balance', aed(S.f.from ? sm.brought_forward : sm.opening)],
      ['Invoices', `${sm.invoices} · ${aed(sm.billed)}`], ['Paid at counter', aed(sm.paid_counter)], ['On account', aed(sm.on_account)],
      ['Payments received', aed(sm.received)], [sm.balance < -0.004 ? 'Advance' : 'Balance due', aed(Math.abs(sm.balance)), sm.balance > 0.004 ? 'co-bal' : 'co-adv'],
    ].map(([l, v, c]) => `<div class="card co-stat"><div class="l">${l}</div><div class="v ${c || ''}" style="font-size:16px;">${v}</div></div>`).join('')}</div>`
  }
  async function renderTab() {
    const box = document.getElementById('co-tab-body'), st = S.st
    if (S.tab === 'statement') {
      const filtered = S.f.svc || S.f.emp
      box.innerHTML = `${filtersHtml(true)}${summaryCards(st.summary)}
        <div class="card card-body"><div class="co-sec" style="margin-top:0;">Invoices</div>${invTable(st.invoices)}
        <div class="co-sec">Payments received</div>${payTable(st.payments)}
        <div class="co-sec">Account (on-account bills and payments)${filtered ? ' — all services and staff' : ''}</div>${ledgerTable(st.ledger)}</div>`
    } else if (S.tab === 'invoices') {
      box.innerHTML = `${filtersHtml(true)}<div class="card card-body"><div class="co-sec" style="margin-top:0;">Invoices (${st.invoices.length})</div>${invTable(st.invoices)}
        <div class="co-sec">Payments received (${st.payments.length})</div>${payTable(st.payments)}</div>`
    } else if (S.tab === 'overview') {
      box.innerHTML = '<div style="padding:20px;text-align:center;color:var(--fg3);">Loading…</div>'
      await Promise.all([loadStaff(), loadAct()])
      if (S.tab !== 'overview') return
      box.innerHTML = overviewHtml()
    } else if (S.tab === 'employees') {
      box.innerHTML = '<div style="padding:20px;text-align:center;color:var(--fg3);">Loading…</div>'
      await loadStaff()
      if (S.tab !== 'employees') return
      box.innerHTML = employeesHtml()
    } else if (S.tab === 'applications') {
      box.innerHTML = '<div style="padding:20px;text-align:center;color:var(--fg3);">Loading…</div>'
      if (!S.apps) { try { S.apps = await apiFetch(`/${CID}/companies/${S.co.id}/applications`) } catch (err) { S.apps = []; showToast(errMsg(err), 'error') } }
      if (S.tab !== 'applications') return
      box.innerHTML = appsHtml()
    } else if (S.tab === 'history') {
      box.innerHTML = '<div style="padding:20px;text-align:center;color:var(--fg3);">Loading…</div>'
      await loadAct()
      if (S.tab !== 'history') return
      box.innerHTML = historyHtml()
    } else if (S.tab === 'documents') {
      await loadDocs()
      const ids = new Set([S.co.id, ...st.staff.filter(s => s.current).map(s => s.id)])
      const list = (S.docs || []).filter(d => ids.has(d.customer_id)).sort((a, b) => (a.expires_at || '9999').localeCompare(b.expires_at || '9999'))
      const exp = list.filter(d => d.expires_at && d.expires_at < today()).length
      const soon = list.filter(d => d.expires_at && d.expires_at >= today() && (new Date(d.expires_at) - new Date(today())) / 864e5 <= 30).length
      box.innerHTML = `<div class="card card-body">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          <div style="font-size:12.5px;color:var(--fg3);">${list.length} document${list.length === 1 ? '' : 's'} for ${e(S.co.name)} and its current employees${exp ? ` · <span class="co-pill exp">${exp} expired</span>` : ''}${soon ? ` · <span class="co-pill soon">${soon} expiring ≤30 days</span>` : ''}</div>
          <button class="btn btn-primary btn-sm" onclick="nav('documents', document.querySelector('.nav-item[onclick*=documents]'));setTimeout(()=>{const s=document.getElementById('doc-company-filter');if(s){s.value='${S.co.id}';s.dispatchEvent(new Event('change'))}},300)">Open in Documents</button>
        </div>
        ${list.length ? `<div class="tw"><table><thead><tr><th>Employee</th><th>Document</th><th>Number</th><th>Expiry</th><th>Status</th></tr></thead><tbody>
        ${list.map(d => `<tr><td>${e(d.customer_id === S.co.id ? S.co.name + ' (company)' : d.customer_name || '')}</td><td>${e(d.name)}</td><td>${e(d.doc_number || '')}</td><td>${d.expires_at ? fmtD(d.expires_at) : '—'}</td><td>${d.expires_at ? expPill(d.expires_at) : ''}</td></tr>`).join('')}
        </tbody></table></div>` : '<div style="padding:18px;text-align:center;color:var(--fg3);">No documents for this company or its staff</div>'}</div>`
    }
    if (typeof applyPermUi === 'function') applyPermUi()
  }
  // ── overview / employees / applications / history ───────────
  async function loadStaff(force) { if (!S.staff || force) { try { S.staff = await apiFetch(`/${CID}/companies/${S.co.id}/staff`) } catch (err) { S.staff = { current: [], past: [] }; showToast(errMsg(err), 'error') } } }
  async function loadAct(force) {
    if (S.act && !force) return
    const p = new URLSearchParams(); if (S.af.from) p.set('from', S.af.from); if (S.af.to) p.set('to', S.af.to); if (S.af.type) p.set('type', S.af.type)
    try { S.act = await apiFetch(`/${CID}/companies/${S.co.id}/activity?${p}`) } catch (err) { S.act = []; showToast(errMsg(err), 'error') }
  }
  const kv = (l, v) => v ? `<div><span>${l}</span>${v}</div>` : ''
  function overviewHtml() {
    const st = S.st, sm = st.summary, c = cust(S.co.id) || {}
    const cur = S.staff.current, act = cur.filter(s => s.is_active)
    const idExp = s => [s.eid_expiry, s.passport_expiry, s.visa_expiry].filter(Boolean)
    const expd = act.reduce((a, s) => a + idExp(s).filter(d => d < today()).length, 0)
    const soon = act.reduce((a, s) => a + idExp(s).filter(d => d >= today() && (new Date(d) - new Date(today())) / 864e5 <= 30).length, 0)
    const pill = d => d ? `${fmtD(d)} ${expPill(d)}` : ''
    return `<div class="co-stats">${[
        ['Employees', `${act.length}${cur.length > act.length ? ` <small style="font-size:11px;color:var(--fg3);">+${cur.length - act.length} inactive</small>` : ''}`],
        ['Invoices', `${sm.invoices} · ${aed(sm.billed)}`], ['Payments received', aed(sm.received)],
        [sm.balance < -0.004 ? 'Advance' : 'Balance due', `<span class="${sm.balance > 0.004 ? 'co-bal' : 'co-adv'}">${aed(Math.abs(sm.balance))}</span>`],
        ['Staff IDs expired', `<span class="${expd ? 'co-bal' : ''}">${expd}</span>`], ['Expiring ≤30 days', soon],
      ].map(([l, v]) => `<div class="card co-stat"><div class="l">${l}</div><div class="v" style="font-size:17px;">${v}</div></div>`).join('')}</div>
      <div class="co-ov">
        <div class="card card-body">
          <div class="co-sec" style="margin-top:0;">Company details</div>
          <div class="co-kv">${kv('Phone', e(c.phone))}${kv('Email', e(c.email))}${kv('Emirate', e(c.emirate))}${kv('TRN', e(c.trn))}${kv('Address', e(c.address))}
            ${kv('Trade licence', [e(c.trade_license_no), pill(c.trade_license_expiry)].filter(Boolean).join('<br>'))}
            ${kv('Establishment card', [e(c.est_card_no), pill(c.est_card_expiry)].filter(Boolean).join('<br>'))}
            ${kv('Contact person', [e(c.contact_person), e(c.contact_phone)].filter(Boolean).join('<br>'))}${kv('Notes', e(c.notes))}
            ${kv('Opening balance', aed(st.company.opening_balance) + (st.company.opening_date ? ' · ' + fmtD(st.company.opening_date) : ''))}</div>
          ${!c.trade_license_no && !c.address && !c.contact_person ? `<div style="font-size:12px;color:var(--fg3);margin-top:8px;">Add the licence, address and contact person with <a href="#" onclick="event.preventDefault();editCustomer(${S.co.id})">edit company</a>.</div>` : ''}
          <div class="co-sec">Quick actions</div>
          <div class="co-qa">
            <button class="needs-customers_edit" onclick="newEmployee(${S.co.id})"><i>👤</i>Add employee</button>
            <button class="needs-customers_edit" onclick="Companies.quickGrid()"><i>▦</i>Add several</button>
            <button class="needs-customers_edit" onclick="Companies.importExcel(true)"><i>⬆</i>Import Excel</button>
            <button onclick="quickBillCustomer(${S.co.id})"><i>🧾</i>New bill</button>
            <button onclick="Companies.pay()"><i>💵</i>Receive payment</button>
            <button onclick="Companies.tab('statement')"><i>📄</i>Statement</button>
          </div>
        </div>
        <div class="card card-body">
          <div class="co-sec" style="margin-top:0;display:flex;justify-content:space-between;">Recent activity <a href="#" onclick="event.preventDefault();Companies.tab('history')" style="text-transform:none;letter-spacing:0;">See all</a></div>
          ${timeline((S.act || []).slice(0, 8))}
        </div>
      </div>`
  }
  const TL_IC = { invoice: ['🧾', '#e6f4ff'], payment: ['💵', '#e8f7ee'], application: ['📋', '#fff4e5'], document: ['📁', '#f0e6ff'], staff: ['👤', '#eef2ff'], edit: ['✏️', 'var(--surface2)'] }
  function timeline(rows) {
    if (!rows.length) return '<div style="padding:14px;text-align:center;color:var(--fg3);font-size:12.5px;">Nothing yet</div>'
    return `<div class="co-tl">${rows.map(x => { const [ic, bg] = TL_IC[x.type] || ['•', 'var(--surface2)']
      const when = x.date || String(x.at || '').slice(0, 10)
      return `<div class="co-tl-row"><div class="co-tl-ic" style="background:${bg}">${ic}</div>
        <div><div class="t">${x.type === 'invoice' && x.ref_id ? `<a href="#" onclick="event.preventDefault();viewSavedInvoice(${x.ref_id})">${e(x.title)}</a>` : e(x.title)}</div><div class="d">${[x.detail ? e(x.detail) : '', x.by ? 'by ' + e(x.by) : ''].filter(Boolean).join(' · ')}</div></div>
        <div class="m">${when ? fmtD(when) : ''}${x.amount ? `<br><b style="color:${x.amount < 0 ? 'var(--green)' : 'var(--fg)'}">${x.amount < 0 ? '−' : ''}${n2(Math.abs(x.amount))}</b>` : ''}</div></div>` }).join('')}</div>`
  }
  function historyHtml() {
    const types = [['', 'Everything'], ['invoice', 'Invoices'], ['payment', 'Payments'], ['application', 'Applications'], ['document', 'Documents'], ['staff', 'Employees'], ['edit', 'Profile edits']]
    return `<div class="co-filters">
        <div><label>From</label><input type="date" value="${S.af.from}" onchange="Companies.setAF('from',this.value)"></div>
        <div><label>To</label><input type="date" value="${S.af.to}" onchange="Companies.setAF('to',this.value)"></div>
        <div><label>Show</label><select onchange="Companies.setAF('type',this.value)">${types.map(([v, l]) => `<option value="${v}" ${S.af.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      </div>
      <div class="card card-body"><div style="font-size:12px;color:var(--fg3);margin-bottom:6px;">${(S.act || []).length} entr${(S.act || []).length === 1 ? 'y' : 'ies'} — newest first</div>${timeline(S.act || [])}</div>`
  }
  async function setAF(k, v) { S.af[k] = v; await loadAct(true); if (S.tab === 'history') document.getElementById('co-tab-body').innerHTML = historyHtml() }
  function idCell(num, d) { return num || d ? `<div style="font-size:11.5px;">${e(num || '')}</div>${d ? expPill(d) : ''}` : '<span style="color:var(--fg3);">—</span>' }
  function employeesHtml() {
    const q = S.ef.q.toLowerCase().trim(), stF = S.ef.st
    const rows = S.staff.current.filter(s => (stF === 'all' || (stF === 'active') === s.is_active) &&
      (!q || [s.name, s.phone, s.designation, s.eid_number, s.passport_number].some(v => v && String(v).toLowerCase().includes(q))))
    const canEdit = typeof can !== 'function' || can('customers_edit')
    return `<div class="card card-body">
      <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
        <div class="co-filters" style="margin:0;">
          <div><label>Search</label><input value="${e(S.ef.q)}" placeholder="Name, mobile, ID…" oninput="Companies.setEF('q',this.value)" style="min-width:200px;"></div>
          <div><label>Status</label><select onchange="Companies.setEF('st',this.value)"><option value="active" ${stF === 'active' ? 'selected' : ''}>Active</option><option value="inactive" ${stF === 'inactive' ? 'selected' : ''}>Inactive</option><option value="all" ${stF === 'all' ? 'selected' : ''}>All</option></select></div>
        </div>
        <div class="co-actions needs-customers_edit">
          <button class="btn btn-primary btn-sm" onclick="newEmployee(${S.co.id})">+ Employee</button>
          <button class="btn btn-secondary btn-sm" onclick="Companies.quickGrid()">▦ Add several</button>
          <button class="btn btn-secondary btn-sm" onclick="Companies.importExcel(true)">⬆ Import Excel</button>
          <button class="btn btn-secondary btn-sm" onclick="Companies.addStaff()">Move existing customer here</button>
        </div>
      </div>
      <div id="co-emp-table">${empTable(rows, canEdit)}</div>
      ${S.staff.past.length ? `<div class="co-sec">Former employees (${S.staff.past.length})</div>
        <div class="tw"><table><thead><tr><th>Name</th><th>Designation</th><th>Joined</th><th>Left</th><th>Now</th><th></th></tr></thead><tbody>
        ${S.staff.past.map(p => `<tr><td style="font-weight:600;">${e(p.name)}</td><td>${e(p.designation || '—')}</td><td>${p.joined_on ? fmtD(p.joined_on) : '—'}</td><td>${p.left_on ? fmtD(p.left_on) : '—'}</td>
          <td>${p.end_reason === 'transfer' && p.now_with ? '→ ' + e(p.now_with) : p.now_with ? e(p.now_with) : '<span style="color:var(--fg3);">Individual</span>'}</td>
          <td><button class="btn btn-secondary btn-xs" onclick="viewCustomerById(${p.id})">View</button></td></tr>`).join('')}</tbody></table></div>` : ''}
    </div>`
  }
  function empTable(rows, canEdit) {
    if (!rows.length) return `<div style="padding:22px;text-align:center;color:var(--fg3);">${S.staff.current.length ? 'No employee matches' : 'No employees yet — add them with the buttons above'}</div>`
    return `<div class="tw"><table><thead><tr><th>Employee</th><th>Designation</th><th>Mobile</th><th>Emirates ID</th><th>Passport</th><th>Visa</th><th>Joined</th><th></th></tr></thead><tbody>
      ${rows.map(s => `<tr style="${s.is_active ? '' : 'opacity:.6;'}">
        <td><div style="display:flex;align-items:center;gap:9px;cursor:pointer;" onclick="viewCustomerById(${s.id})"><span class="co-ava">${s.has_photo ? `<img src="/api/${CID}/customers/${s.id}/photo?v=${s.photo_version || 0}" alt="">` : ini(s.name)}</span>
          <div><div style="font-weight:700;white-space:nowrap;">${e(s.name)}</div><div style="font-size:11px;color:var(--fg3);">C-${String(s.id).padStart(4, '0')}${s.is_active ? '' : ' · <b>Inactive</b>'}${s.docs ? ` · ${s.docs} doc${s.docs === 1 ? '' : 's'}` : ''}</div></div></div></td>
        <td>${e(s.designation || '—')}</td><td>${e(s.phone || '—')}</td>
        <td>${idCell(s.eid_number, s.eid_expiry)}</td><td>${idCell(s.passport_number, s.passport_expiry)}</td><td>${idCell(s.visa_number, s.visa_expiry)}</td>
        <td>${s.joined_on ? fmtD(s.joined_on) : '—'}</td>
        <td style="white-space:nowrap;">
          <button class="btn btn-secondary btn-xs" onclick="Companies.billFor(${s.id})">Bill</button>
          <button class="btn btn-secondary btn-xs" onclick="Companies.setF('emp','${s.id}');Companies.tab('statement')">Statement</button>
          ${canEdit ? `<button class="btn btn-secondary btn-xs" onclick="editCustomer(${s.id})">Edit</button>
          <button class="btn btn-secondary btn-xs" onclick="Companies.transfer(${s.id})">Transfer</button>
          <button class="btn btn-xs" style="background:${s.is_active ? '#fdecec;color:#c62828;border:1px solid #c62828' : 'var(--green-light);color:var(--green);border:1px solid var(--green)'};" onclick="Companies.setActive(${s.id}, ${!s.is_active})">${s.is_active ? 'Deactivate' : 'Reactivate'}</button>` : ''}
        </td></tr>`).join('')}</tbody></table></div>`
  }
  function setEF(k, v) {
    S.ef[k] = v
    if (k === 'q') { const rows = S.staff.current.filter(s => (S.ef.st === 'all' || (S.ef.st === 'active') === s.is_active) && (!v.trim() || [s.name, s.phone, s.designation, s.eid_number, s.passport_number].some(x => x && String(x).toLowerCase().includes(v.toLowerCase().trim()))))
      document.getElementById('co-emp-table').innerHTML = empTable(rows, typeof can !== 'function' || can('customers_edit')); return }
    document.getElementById('co-tab-body').innerHTML = employeesHtml()
  }
  function appsHtml() {
    const list = S.apps || []
    const badge = s => (typeof APP_STATUS_BADGE !== 'undefined' && APP_STATUS_BADGE[s]) || 'b-gray'
    const label = s => (typeof APP_STATUS_LABELS !== 'undefined' && APP_STATUS_LABELS[s]) || String(s || '').replace(/_/g, ' ')
    const open = list.filter(a => !['completed', 'rejected'].includes(a.status)).length
    return `<div class="card card-body">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
        <div style="font-size:12.5px;color:var(--fg3);">${list.length} application${list.length === 1 ? '' : 's'} · ${open} open — asked for or paid by ${e(S.co.name)}</div>
        <button class="btn btn-primary btn-sm needs-apps_edit" onclick="Companies.newApp()">+ New application</button>
      </div>
      ${list.length ? `<div class="tw"><table><thead><tr><th>Ref</th><th>Date</th><th>For (employee)</th><th>Service</th><th>Status</th><th>Gov. ref</th><th class="r">Fees</th></tr></thead><tbody>
        ${list.map(a => `<tr><td style="font-family:'DM Mono',monospace;font-size:11.5px;font-weight:700;color:var(--accent);">${e(a.app_number)}</td><td>${fmtD(a.created)}</td>
          <td>${e(a.beneficiary_id === S.co.id ? '— (company)' : a.beneficiary_name || '—')}</td><td>${e(a.service_type)}</td>
          <td><span class="badge ${badge(a.status)}" style="font-size:10px;">${e(label(a.status))}</span></td><td>${e(a.govt_ref_number || a.govt_ref || '—')}</td>
          <td class="r">${n2((Number(a.govt_fee) || 0) + (Number(a.service_fee) || 0))}</td></tr>`).join('')}</tbody></table></div>`
        : '<div style="padding:18px;text-align:center;color:var(--fg3);">No applications yet</div>'}</div>`
  }
  function expPill(d) {
    const days = Math.round((new Date(d + 'T00:00:00') - new Date(today() + 'T00:00:00')) / 864e5)
    if (days < 0) return `<span class="co-pill exp">Expired ${-days}d ago</span>`
    if (days <= 30) return `<span class="co-pill soon">${days}d left</span>`
    return `<span class="co-pill ok">${days}d left</span>`
  }
  async function loadDocs() { if (!S.docs) { try { S.docs = await apiFetch(`/${CID}/documents`) } catch (_) { S.docs = [] } } }
  function docsByCustomer() { const m = new Map(); (S.docs || []).forEach(d => { if (!m.has(d.customer_id)) m.set(d.customer_id, []); m.get(d.customer_id).push(d) }); return m }

  function setF(k, v) { S.f[k] = v; refresh() }
  function range(k) {
    const d = new Date(), y = d.getFullYear(), m = d.getMonth(), pad = x => String(x).padStart(2, '0')
    const ymd = (yy, mm, dd) => `${yy}-${pad(mm + 1)}-${pad(dd)}`
    if (k === 'tm') { S.f.from = ymd(y, m, 1); S.f.to = today() }
    else if (k === 'lm') { const p = new Date(y, m - 1, 1), z = new Date(y, m, 0); S.f.from = ymd(p.getFullYear(), p.getMonth(), 1); S.f.to = ymd(z.getFullYear(), z.getMonth(), z.getDate()) }
    else if (k === 'ty') { S.f.from = `${y}-01-01`; S.f.to = today() }
    else if (k === 'all') { S.f.from = ''; S.f.to = '' }
    refresh()
  }

  // ── payments ────────────────────────────────────────────────
  function pay() {
    const sm = S.st.summary
    document.getElementById('co-pay-info').innerHTML = `<b>${e(S.co.name)}</b><br>Balance now: <b class="${sm.balance > 0 ? 'co-bal' : ''}">${balTxt(sm.balance)}</b>`
    document.getElementById('co-pay-amt').value = sm.balance > 0 ? sm.balance.toFixed(2) : ''
    document.getElementById('co-pay-date').value = today()
    document.getElementById('co-pay-method').value = 'cash'
    document.getElementById('co-pay-ref').value = ''
    document.getElementById('co-pay-notes').value = ''
    openModal('co-pay-modal')
    setTimeout(() => { const a = document.getElementById('co-pay-amt'); a.focus(); a.select() }, 50)
  }
  async function savePayment() {
    const amt = parseFloat(document.getElementById('co-pay-amt').value)
    if (!(amt > 0)) { showToast('Enter the amount received', 'error'); return }
    const btn = document.getElementById('co-pay-save'); btn.disabled = true
    try {
      const p = await apiFetch(`/${CID}/companies/${S.co.id}/payments`, { method: 'POST', body: JSON.stringify({
        amount: amt, date: document.getElementById('co-pay-date').value, method: document.getElementById('co-pay-method').value,
        reference: document.getElementById('co-pay-ref').value, notes: document.getElementById('co-pay-notes').value }) })
      closeModal('co-pay-modal')
      showToast(`Payment ${p.receipt_no} saved — ${aed(p.amount)}`)
      const print = document.getElementById('co-pay-print').checked
      await refresh()
      if (print) printReceipt(p.id, p)
    } catch (err) { showToast(errMsg(err), 'error') }
    finally { btn.disabled = false }
  }
  async function delPayment(id) {
    const p = S.st.payments.find(x => x.id === id); if (!p) return
    const reason = prompt(`Delete payment ${p.receipt_no} (${aed(p.amount)})?\n\nThe company's balance goes back up and the accounting entry is removed.\n\nReason (optional):`, '')
    if (reason === null) return
    try { await apiFetch(`/${CID}/payments/${id}`, { method: 'DELETE', body: JSON.stringify({ reason }) }); showToast(`${p.receipt_no} deleted`); refresh() }
    catch (err) { showToast(errMsg(err), 'error') }
  }

  // ── opening balance / company / staff ───────────────────────
  function editOpening() {
    document.getElementById('co-open-amt').value = S.co.opening_balance || ''
    document.getElementById('co-open-date').value = S.co.opening_date || ''
    openModal('co-open-modal')
  }
  async function saveOpening() {
    try {
      await apiFetch(`/${CID}/customers/${S.co.id}`, { method: 'PATCH', body: JSON.stringify({
        opening_balance: parseFloat(document.getElementById('co-open-amt').value) || 0, opening_date: document.getElementById('co-open-date').value || null }) })
      closeModal('co-open-modal'); showToast('Opening balance saved'); refresh()
    } catch (err) { showToast(errMsg(err), 'error') }
  }
  // the full customer form, set to Company; after saving it offers to add employees
  function newCompany() {
    openModal('new-customer-modal')
    if (typeof ncSetType === 'function') ncSetType('company', true)
    document.getElementById('nc-title').textContent = 'New Company'
    document.getElementById('nc-save-btn').textContent = 'Save company'
    setTimeout(() => document.getElementById('nc-name').focus(), 50)
  }
  function afterCompanySaved(c) {
    mount()                    // its windows are created with the Companies page
    document.getElementById('co-next-info').innerHTML = `<b>${e(c.name)}</b> is saved. Add its employees now?`
    const go = js => `closeModal('co-next-modal');${js}`
    document.getElementById('co-next-actions').innerHTML = `
      <button onclick="${go(`newEmployee(${c.id})`)}"><i>👤</i>Add employee</button>
      <button onclick="${go(`Companies.open(${c.id},'employees').then(()=>Companies.quickGrid())`)}"><i>▦</i>Add several</button>
      <button onclick="${go(`Companies.open(${c.id},'employees').then(()=>Companies.importExcel(true))`)}"><i>⬆</i>Import Excel</button>
      <button onclick="${go(`Companies.open(${c.id},'overview')`)}"><i>🏢</i>Company page</button>
      <button onclick="closeModal('co-next-modal')"><i>⏱</i>Later</button>`
    openModal('co-next-modal')
  }

  // ── transfer / deactivate ───────────────────────────────────
  let trId = null
  function transfer(id) {
    mount()
    const p = cust(id); if (!p) { showToast('Customer not loaded', 'error'); return }
    trId = id
    const from = p.parent_id && cust(p.parent_id)
    document.getElementById('co-tr-info').innerHTML = `<b>${e(p.name)}</b><br><span style="color:var(--fg3);">Now: ${from ? '🏢 ' + e(from.name) : 'no company (individual)'}</span>`
    const cos = (CUSTOMERS || []).filter(c => c.customer_type === 'company' && c.id !== p.parent_id && c.is_active !== false).sort((a, b) => String(a.name).localeCompare(b.name))
    document.getElementById('co-tr-to').innerHTML = `<option value="">— Choose a company —</option>${cos.map(c => `<option value="${c.id}">${e(c.name)}</option>`).join('')}${p.parent_id ? '<option value="none">No company — keep as an individual</option>' : ''}`
    document.getElementById('co-tr-date').value = today()
    document.getElementById('co-tr-desig').value = p.designation || ''
    openModal('co-tr-modal')
  }
  async function saveTransfer() {
    const v = document.getElementById('co-tr-to').value
    if (!v) { showToast('Choose where to move the employee', 'error'); return }
    const btn = document.getElementById('co-tr-save'); btn.disabled = true
    try {
      const c = await apiFetch(`/${CID}/customers/${trId}/transfer`, { method: 'POST', body: JSON.stringify({
        to: v === 'none' ? null : parseInt(v), date: document.getElementById('co-tr-date').value, designation: document.getElementById('co-tr-desig').value }) })
      syncCust(c)
      closeModal('co-tr-modal')
      showToast(v === 'none' ? `${c.name} is no longer with a company` : `${c.name} moved to ${(cust(parseInt(v)) || {}).name || 'the new company'}`)
      afterChange()
    } catch (err) { showToast(errMsg(err), 'error') } finally { btn.disabled = false }
  }
  async function setActive(id, active) {
    const p = cust(id) || { name: 'this customer' }
    if (!active && !confirm(`Deactivate ${p.name}?

${p.customer_type === 'company' ? 'The company and its staff' : 'They'} will no longer be offered in Billing and Quotation, and their documents leave the renewal reminders. Invoices, documents and history stay. You can reactivate any time.`)) return
    try {
      const c = await apiFetch(`/${CID}/customers/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active: !!active }) })
      syncCust(c)
      showToast(`${c.name} ${active ? 'reactivated' : 'deactivated'}`)
      afterChange()
    } catch (err) { showToast(errMsg(err), 'error') }
  }
  function syncCust(c) {
    if (!c || typeof CUSTOMERS === 'undefined') return
    const i = CUSTOMERS.findIndex(x => x.id === c.id); if (i >= 0) CUSTOMERS[i] = { ...CUSTOMERS[i], ...c }; else CUSTOMERS.push(c)
  }
  // after a change to people: refresh whatever shows them
  function afterChange() {
    if (typeof renderCustomersPage === 'function') renderCustomersPage(CUSTOMERS)
    if (S.co && S.co.id && document.getElementById('page-companies').classList.contains('active')) reloadAll()
    if (typeof refreshCustProfile === 'function') refreshCustProfile()
  }
  function reloadAll() { S.staff = null; S.act = null; S.apps = null; S.docs = null; return refresh() }
  function billFor(id) { if (typeof quickBillCustomer === 'function') quickBillCustomer(id) }
  function newApp() { if (typeof openNewAppFor === 'function') openNewAppFor(S.co.id) }

  // ── add several employees: quick grid, filled by hand or from Excel ──
  const GRID_COLS = [['name', 'text', 150], ['phone', 'tel', 30], ['designation', 'text', 100], ['nationality', 'text', 60],
    ['eid_number', 'text', 60], ['eid_expiry', 'date'], ['passport_number', 'text', 60], ['passport_expiry', 'date'], ['visa_number', 'text', 60], ['visa_expiry', 'date']]
  function quickGrid(rows) {
    mount()
    if (!S.co || !S.co.id) return
    S.grid = rows && rows.length ? rows : Array.from({ length: 5 }, () => ({}))
    document.getElementById('co-grid-title').textContent = 'Add employees — ' + S.co.name
    document.getElementById('co-grid-info').innerHTML = `Type one employee per row (only the name is required), or <b>Fill from Excel</b>. Someone already saved with the same Emirates ID, passport, or name + mobile is linked instead of added twice.`
    document.getElementById('co-grid-result').innerHTML = ''
    drawGrid()
    openModal('co-grid-modal')
    setTimeout(() => { const f = document.querySelector('#co-grid-body input'); if (f) f.focus() }, 60)
  }
  function drawGrid(bad) {
    const badRows = new Map((bad || []).map(b => [b.row - 1, b.reason]))
    document.getElementById('co-grid-body').innerHTML = S.grid.map((r, i) => `<tr class="${badRows.has(i) ? 'co-bad' : ''}" title="${e(badRows.get(i) || '')}"><td style="color:var(--fg3);font-size:11px;">${i + 1}</td>
      ${GRID_COLS.map(([k, t, max]) => `<td><input type="${t}" ${max ? `maxlength="${max}"` : ''} value="${e(r[k] || '')}" oninput="Companies.gridSet(${i},'${k}',this.value)" style="${t === 'date' ? 'min-width:130px;' : k === 'name' ? 'min-width:150px;' : 'min-width:100px;'}"></td>`).join('')}
      <td><button class="btn btn-ghost btn-xs" title="Remove row" onclick="Companies.gridDel(${i})">✕</button></td></tr>`).join('')
  }
  function gridSet(i, k, v) { if (S.grid[i]) S.grid[i][k] = v }
  function gridAdd(n) { for (let i = 0; i < n; i++) S.grid.push({}); drawGrid() }
  function gridDel(i) { S.grid.splice(i, 1); if (!S.grid.length) S.grid.push({}); drawGrid() }
  async function gridSave() {
    const rows = S.grid.map((r, i) => ({ ...r, _i: i })).filter(r => Object.entries(r).some(([k, v]) => k !== '_i' && String(v || '').trim()))
    if (!rows.length) { showToast('Type at least one employee', 'error'); return }
    const missing = rows.find(r => !String(r.name || '').trim())
    if (missing) { showToast(`Row ${missing._i + 1}: the name is missing`, 'error'); return }
    const btn = document.getElementById('co-grid-save'); btn.disabled = true; btn.textContent = 'Saving…'
    try {
      const res = await apiFetch(`/${CID}/companies/${S.co.id}/staff/bulk`, { method: 'POST', body: JSON.stringify({ rows: rows.map(({ _i, ...r }) => r) }) })
      try { CUSTOMERS = await apiFetch(`/${CID}/customers`) } catch (_) {}
      const skipped = res.skipped.map(s => ({ ...s, row: rows[s.row - 1] ? rows[s.row - 1]._i + 1 : s.row }))
      document.getElementById('co-grid-result').innerHTML = `<b style="color:var(--green);">${res.added} added</b>${res.linked ? `, <b>${res.linked} existing customer${res.linked === 1 ? '' : 's'} linked</b>` : ''}${skipped.length ? `, <b style="color:#c62828;">${skipped.length} not saved</b>:<ul style="margin:6px 0 0 18px;">${skipped.map(s => `<li>Row ${s.row}${s.name ? ' — ' + e(s.name) : ''}: ${e(s.reason)}</li>`).join('')}</ul>` : '.'}`
      showToast(`${res.added + res.linked} employee${res.added + res.linked === 1 ? '' : 's'} saved under ${S.co.name}`)
      if (skipped.length) { const keep = new Set(skipped.map(s => s.row - 1)); S.grid = S.grid.filter((_, i) => keep.has(i)); drawGrid(skipped.map((s, j) => ({ row: j + 1, reason: s.reason }))) }
      else closeModal('co-grid-modal')
      afterChange()
    } catch (err) { showToast(errMsg(err), 'error') } finally { btn.disabled = false; btn.textContent = 'Save employees' }
  }
  const XL_HEAD = ['Name', 'Mobile', 'Email', 'Designation', 'Nationality', 'Emirates ID', 'Emirates ID expiry', 'Passport', 'Passport expiry', 'Visa / UID', 'Visa expiry', 'Date of birth', 'Gender', 'Joined on']
  const XL_KEY = { name: 'name', mobile: 'phone', phone: 'phone', email: 'email', designation: 'designation', 'job title': 'designation', nationality: 'nationality',
    'emirates id': 'eid_number', eid: 'eid_number', 'emirates id expiry': 'eid_expiry', 'eid expiry': 'eid_expiry', passport: 'passport_number', 'passport no': 'passport_number',
    'passport expiry': 'passport_expiry', 'visa / uid': 'visa_number', visa: 'visa_number', uid: 'visa_number', 'visa expiry': 'visa_expiry', 'date of birth': 'dob', dob: 'dob', gender: 'gender', 'joined on': 'joined_on' }
  function excelTemplate() {
    saveBook('Employees template', [['Employees', [XL_HEAD, ['Ahmed Khan', '0501234567', '', 'Driver', 'Pakistan', '784-1990-1234567-1', '2026-08-31', 'AB1234567', '2030-01-15', '201/2024/1234567', '2026-08-31', '1990-05-20', 'male', '']]]])
  }
  function importExcel(fresh) {
    if (!S.co || !S.co.id) return
    if (fresh || document.getElementById('co-grid-modal').hidden) quickGrid()
    document.getElementById('co-grid-file').click()
  }
  const ymdCell = v => {
    if (v instanceof Date && !isNaN(v)) return new Date(v.getTime() - v.getTimezoneOffset() * 6e4).toISOString().slice(0, 10)
    const s = String(v || '').trim(); if (!s) return ''
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`     // dd/mm/yyyy (UAE)
    return s
  }
  async function readExcel(input) {
    const f = input.files && input.files[0]; input.value = ''
    if (!f) return
    try {
      const X = await loadXlsx()
      const wb = X.read(await f.arrayBuffer(), { cellDates: true, raw: true })   // raw: CSV text is not guessed (05/06 stays day/month)
      const aoa = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true })
      const hi = aoa.findIndex(r => r.some(c => XL_KEY[String(c).toLowerCase().trim()] === 'name'))
      if (hi < 0) { showToast('No "Name" column found — use the Excel template', 'error'); return }
      const keys = aoa[hi].map(c => XL_KEY[String(c).toLowerCase().trim()] || null)
      const rows = aoa.slice(hi + 1).map(r => { const o = {}; keys.forEach((k, j) => { if (k && r[j] !== '' && r[j] != null) o[k] = /expiry|dob|joined/.test(k) ? ymdCell(r[j]) : String(r[j]).trim() }); return o })
        .filter(o => Object.keys(o).length)
      if (!rows.length) { showToast('The sheet has no employee rows', 'error'); return }
      const filled = S.grid.filter(r => Object.values(r).some(v => String(v || '').trim()))
      S.grid = [...filled, ...rows]
      drawGrid()
      document.getElementById('co-grid-result').innerHTML = `${rows.length} row${rows.length === 1 ? '' : 's'} read from <b>${e(f.name)}</b>. Check them, then press <b>Save employees</b>.`
    } catch (err) { showToast('Could not read the file: ' + errMsg(err), 'error') }
  }
  function addStaff() {
    ;['co-staff-name', 'co-staff-phone', 'co-staff-find'].forEach(i => { document.getElementById(i).value = '' })
    document.getElementById('co-staff-found').innerHTML = ''
    openModal('co-staff-modal')
    setTimeout(() => document.getElementById('co-staff-name').focus(), 50)
  }
  function findStaff() {
    const q = document.getElementById('co-staff-find').value.toLowerCase().trim(), qd = q.replace(/\D/g, '')
    const box = document.getElementById('co-staff-found')
    if (q.length < 2) { box.innerHTML = ''; return }
    const rows = (CUSTOMERS || []).filter(c => c.customer_type !== 'company' && c.parent_id !== S.co.id && c.is_active !== false &&
      (String(c.name || '').toLowerCase().includes(q) || (qd.length >= 3 && String(c.phone || '').replace(/\D/g, '').includes(qd)))).slice(0, 30)
    const coName = id => { const x = (CUSTOMERS || []).find(c => c.id === id); return x ? x.name : '' }
    box.innerHTML = rows.length ? rows.map(c => `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 6px;border-bottom:1px solid var(--border);">
      <div><b>${e(c.name)}</b> <span style="font-size:12px;color:var(--fg3);">${e(c.phone || '')}${c.parent_id ? ' · now under ' + e(coName(c.parent_id)) : ''}</span></div>
      <button class="btn btn-secondary btn-xs" onclick="Companies.linkStaff(${c.id})">Move here</button></div>`).join('') : '<div style="padding:8px;color:var(--fg3);font-size:12.5px;">No customer found</div>'
  }
  async function patchParent(id, parent) {
    const c = await apiFetch(`/${CID}/customers/${id}`, { method: 'PATCH', body: JSON.stringify({ parent_id: parent }) })
    const i = (CUSTOMERS || []).findIndex(x => x.id === id); if (i >= 0) CUSTOMERS[i] = { ...CUSTOMERS[i], ...c }
    return c
  }
  async function linkStaff(id) {
    try { await patchParent(id, S.co.id); closeModal('co-staff-modal'); showToast('Moved to ' + S.co.name); S.tab = 'employees'; afterChange() }
    catch (err) { showToast(errMsg(err), 'error') }
  }
  async function unlinkStaff(id) {
    const s = S.st.staff.find(x => x.id === id)
    if (!confirm(`Remove ${s ? s.name : 'this employee'} from ${S.co.name}?\n\nThe customer stays saved as an individual; their past bills stay in the company's statement only if they were billed to the company.`)) return
    try { await patchParent(id, null); showToast('Removed from the company'); afterChange() } catch (err) { showToast(errMsg(err), 'error') }
  }
  async function saveStaff() {
    const name = document.getElementById('co-staff-name').value.trim(), phone = document.getElementById('co-staff-phone').value.trim()
    if (!name) { showToast('Enter the employee name', 'error'); return }
    try {
      const c = await apiFetch(`/${CID}/customers`, { method: 'POST', body: JSON.stringify({ name, phone: phone || null, customer_type: 'individual', parent_id: S.co.id }) })
      if (Array.isArray(CUSTOMERS)) CUSTOMERS.push(c)
      closeModal('co-staff-modal'); showToast(name + ' added'); S.tab = 'employees'; afterChange()
    } catch (err) { showToast(errMsg(err), 'error') }
  }

  // ── print: statement, receipt, all-companies summary ────────
  const DOC_CSS = `
.sd-title{display:flex;justify-content:space-between;align-items:flex-end;margin:20px 0 14px}
.sd-title h1{margin:0;font-size:24px;letter-spacing:.14em;color:var(--ac);font-weight:800}
.sd-sum{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0 16px}
.sd-sum div{border:1px solid #e5e7eb;border-radius:6px;padding:7px 10px;font-size:11px;color:#6b7280}
.sd-sum b{display:block;font-size:13.5px;color:#111827;margin-top:1px}
.sd-sum .due{background:var(--ac);border-color:var(--ac);color:#fff}.sd-sum .due b{color:#fff}
.sd-h{font-size:10.5px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--ac);margin:16px 0 6px;padding-bottom:3px;border-bottom:1px solid #e5e7eb}
.sd-t{width:100%;border-collapse:collapse;font-size:11px}
.sd-t th{background:var(--ac);color:#fff;text-align:left;padding:6px 7px;font-size:10px;text-transform:uppercase;letter-spacing:.04em;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.sd-t td{padding:5px 7px;border-bottom:1px solid #eef0f3;vertical-align:top}
.sd-t .r{text-align:right}.sd-t tfoot td{font-weight:800;border-top:2px solid #111;border-bottom:0}
.sd-t tr{page-break-inside:avoid}
.sd-note{font-size:10.5px;color:#6b7280;margin-top:4px}
.rc-amt{font-size:26px;font-weight:800;color:var(--ac);margin:4px 0}
.rc-row{display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid #eef0f3;font-size:12.5px}.rc-row span{color:#6b7280}`
  function docWrap(inner) {
    const set = (typeof INV_SET !== 'undefined' && INV_SET) || { config: {} }
    const cfg = { ...INV_DEFAULTS, ...(set.config || {}) }
    const CO = COMPANY
    const ac = /^#[0-9a-f]{6}$/i.test(cfg.qt_accent) ? cfg.qt_accent : '#111111'
    const k = Math.min(2, Math.max(0.4, (parseFloat(cfg.qt_logo_size) || 100) / 100))
    return `<style>${QT_CSS}${DOC_CSS}</style><div class="qtd" style="--ac:${ac};--logo-k:${k};min-height:0;">${docHeadHtml(cfg, set, CO, set.logo || '')}${inner}
      <div class="qtd-foot" style="margin-top:22px;">${e(cfg.qt_footer || [CO.phone && 'Tel: ' + CO.phone, CO.email && 'Email: ' + CO.email, CO.trn && 'TRN: ' + CO.trn].filter(Boolean).join('  |  '))}</div></div>`
  }
  function printHtml(title, body) {
    const w = window.open('', '_blank', 'width=900,height=1000')
    if (!w) { showToast('Allow pop-ups to print', 'error'); return }
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${e(title)}</title>
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Noto+Sans+Arabic:wght@400;600;700&display=swap">
      <style>@page{size:A4;margin:10mm 0}html,body{margin:0;background:#fff}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}.qtd{width:794px!important;padding-top:20px!important}@media screen{body{background:#e5e7eb;padding:12px}}</style>
      </head><body>${body}</body></html>`)
    w.document.close(); w.focus(); setTimeout(() => w.print(), 800)
  }
  function periodTxt() { return S.f.from || S.f.to ? `${S.f.from ? fmtD(S.f.from) : 'Start'} – ${S.f.to ? fmtD(S.f.to) : fmtD(today())}` : `All dates to ${fmtD(today())}` }
  function filterTxt() {
    const bits = []
    if (S.f.svc) { const v = S.f.svc; bits.push(v.startsWith('c:') ? 'Service type: ' + v.slice(2) : 'Service: ' + (((S.services || []).find(s => 's:' + s.id === v) || {}).name || '')) }
    if (S.f.emp) bits.push('Employee: ' + (S.f.emp === 'company' ? 'company itself' : ((S.st.staff.find(s => String(s.id) === String(S.f.emp)) || {}).name || '')))
    return bits.join(' · ')
  }
  function printStatement() {
    const st = S.st, sm = st.summary, co = st.company
    const inner = `
      <div class="sd-title"><h1>STATEMENT OF ACCOUNT</h1><div style="text-align:right;font-size:11.5px;color:#4b5563;">Period: <b style="color:#111;">${periodTxt()}</b><br>Printed: ${fmtD(today())}</div></div>
      <div class="qtd-parties" style="margin-bottom:6px;"><div class="qtd-box"><div class="lb">Account of</div><div class="to">${e(co.name)}</div>
        ${[co.phone, co.email, co.trn && 'TRN ' + co.trn].filter(Boolean).length ? `<div class="mt">${e([co.phone, co.email, co.trn && 'TRN ' + co.trn].filter(Boolean).join(' · '))}</div>` : ''}</div>
        <div class="qtd-box"><div class="lb">${sm.balance < -0.004 ? 'Advance (credit)' : 'Balance due'}</div><div class="to" style="font-size:22px;">${aed(Math.abs(sm.balance))}</div><div class="mt">as of ${S.f.to ? fmtD(S.f.to) : fmtD(today())}</div></div></div>
      ${filterTxt() ? `<div class="sd-note">Filtered — ${e(filterTxt())}. Invoice list and totals follow the filter; the account below covers all services and staff.</div>` : ''}
      <div class="sd-sum"><div>${S.f.from ? 'Brought forward' : 'Opening balance'}<b>${aed(S.f.from ? sm.brought_forward : sm.opening)}</b></div><div>Invoices (${sm.invoices})<b>${aed(sm.billed)}</b></div><div>Paid at counter<b>${aed(sm.paid_counter)}</b></div>
        <div>On account<b>${aed(sm.on_account)}</b></div><div>Payments received<b>${aed(sm.received)}</b></div><div class="due">${sm.balance < -0.004 ? 'Advance' : 'Balance due'}<b>${aed(Math.abs(sm.balance))}</b></div></div>
      <div class="sd-h">Invoices</div>
      ${st.invoices.length ? `<table class="sd-t"><thead><tr><th>Date</th><th>Invoice</th><th>Employee</th><th>Services</th><th>Status</th><th class="r">Amount</th></tr></thead><tbody>
        ${st.invoices.map(i => `<tr><td>${fmtD(i.date)}</td><td>${e(i.invoice_number)}</td><td>${e(i.employee || '')}</td><td>${e(i.services || '')}</td><td>${i.on_account ? 'On account' : 'Paid'}</td><td class="r">${n2(i.total)}</td></tr>`).join('')}
        </tbody><tfoot><tr><td colspan="5">Total</td><td class="r">${n2(sm.billed)}</td></tr></tfoot></table>` : '<div class="sd-note">No invoices in this period.</div>'}
      <div class="sd-h">Payments received</div>
      ${st.payments.length ? `<table class="sd-t"><thead><tr><th>Date</th><th>Receipt</th><th>Method</th><th>Reference</th><th class="r">Amount</th></tr></thead><tbody>
        ${st.payments.map(p => `<tr><td>${fmtD(p.date)}</td><td>${e(p.receipt_no)}</td><td>${METHOD[p.method] || e(p.method)}</td><td>${e(p.reference || '')}</td><td class="r">${n2(p.amount)}</td></tr>`).join('')}
        </tbody><tfoot><tr><td colspan="4">Total</td><td class="r">${n2(sm.received)}</td></tr></tfoot></table>` : '<div class="sd-note">No payments in this period.</div>'}
      <div class="sd-h">Account</div>
      <table class="sd-t"><thead><tr><th>Date</th><th>Reference</th><th>Details</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">Balance</th></tr></thead><tbody>
        ${st.ledger.map(l => `<tr><td>${l.date ? fmtD(l.date) : ''}</td><td>${e(l.ref || '')}</td><td>${e(l.details)}</td><td class="r">${l.debit ? n2(l.debit) : ''}</td><td class="r">${l.credit ? n2(l.credit) : ''}</td><td class="r"><b>${balTxt(l.balance)}</b></td></tr>`).join('')}
      </tbody></table>`
    printHtml('Statement — ' + co.name, docWrap(inner))
  }
  async function printReceipt(id, fresh) {
    const p = fresh || (S.st && S.st.payments.find(x => x.id === id))
    if (!p) return
    const bal = S.st ? S.st.summary.balance : null
    const inner = `
      <div class="sd-title"><h1>PAYMENT RECEIPT</h1><div style="text-align:right;font-size:12px;color:#4b5563;">Receipt No <b style="color:#111;">${e(p.receipt_no)}</b><br>Date <b style="color:#111;">${fmtD(p.date)}</b></div></div>
      <div class="qtd-box" style="margin-bottom:14px;"><div class="lb">Received from</div><div class="to">${e(S.co.name)}</div>
        <div class="rc-amt">${aed(p.amount)}</div><div class="mt">${e(typeof aedWords === 'function' ? aedWords(p.amount) : '')}</div></div>
      <div class="rc-row"><span>Payment method</span><b>${METHOD[p.method] || e(p.method)}</b></div>
      ${p.reference ? `<div class="rc-row"><span>Reference</span><b>${e(p.reference)}</b></div>` : ''}
      ${p.notes ? `<div class="rc-row"><span>Note</span><b>${e(p.notes)}</b></div>` : ''}
      <div class="rc-row"><span>Received on account (not for a single invoice)</span><b></b></div>
      ${bal != null ? `<div class="rc-row"><span>${bal < -0.004 ? 'Advance (credit) after this payment' : 'Balance due after this payment'}</span><b>${aed(Math.abs(bal))}</b></div>` : ''}
      <div class="qtd-sign" style="margin-top:50px;"><div><div class="ln"><b>Received by</b><br>${e(p.created_by_name || '')}</div></div><div><div class="ln"><b>For ${e(COMPANY.name || '')}</b><br>Signature &amp; stamp</div></div></div>`
    printHtml('Receipt ' + p.receipt_no, docWrap(inner))
  }
  function printSummary() {
    if (!S.list) return
    const rows = S.list.companies.filter(c => c.billed || c.opening_balance || c.received), t = S.list.totals
    const inner = `<div class="sd-title"><h1>COMPANY BALANCES</h1><div style="font-size:12px;color:#4b5563;">As of <b style="color:#111;">${fmtD(today())}</b></div></div>
      <table class="sd-t"><thead><tr><th>Company</th><th class="r">Staff</th><th class="r">Opening</th><th class="r">Billed</th><th class="r">On account</th><th class="r">Received</th><th class="r">Balance due</th><th>Last payment</th></tr></thead><tbody>
      ${rows.map(c => `<tr><td>${e(c.name)}</td><td class="r">${c.staff}</td><td class="r">${n2(c.opening_balance)}</td><td class="r">${n2(c.billed)}</td><td class="r">${n2(c.on_account)}</td><td class="r">${n2(c.received)}</td><td class="r"><b>${balTxt(c.balance)}</b></td><td>${c.last_payment ? fmtD(c.last_payment) : '—'}</td></tr>`).join('')}
      </tbody><tfoot><tr><td>Total (${rows.length})</td><td></td><td class="r">${n2(t.opening)}</td><td class="r">${n2(t.billed)}</td><td class="r">${n2(t.on_account)}</td><td class="r">${n2(t.received)}</td><td class="r">${n2(t.balance)}</td><td></td></tr></tfoot></table>`
    printHtml('Company balances', docWrap(inner))
  }

  // ── WhatsApp text summary ───────────────────────────────────
  async function whatsapp() {
    const st = S.st, sm = st.summary, co = st.company
    const phone = typeof ensureMobile === 'function' ? await ensureMobile({ customerId: co.id, name: co.name, current: co.phone }) : String(co.phone || '').replace(/\D/g, '')
    if (!phone) return
    const unpaid = st.invoices.filter(i => i.on_account)
    const list = unpaid.slice(0, 25).map(i => `• ${fmtD(i.date)} ${i.invoice_number}${i.employee ? ' — ' + i.employee : ''}: ${i.services || ''} = AED ${n2(i.total)}`).join('\n')
    const text = `Dear ${co.name},\n\n*Statement of account* — ${COMPANY.name || ''}\nPeriod: ${periodTxt()}${filterTxt() ? '\n' + filterTxt() : ''}\n\n` +
      `${S.f.from ? 'Brought forward' : 'Opening balance'}: AED ${n2(S.f.from ? sm.brought_forward : sm.opening)}\nInvoices: ${sm.invoices} — AED ${n2(sm.billed)}\n` +
      `Paid at counter: AED ${n2(sm.paid_counter)}\nOn account: AED ${n2(sm.on_account)}\nPayments received: AED ${n2(sm.received)}\n` +
      `*${sm.balance < -0.004 ? 'Advance (credit)' : 'Balance due'}: AED ${n2(Math.abs(sm.balance))}*\n` +
      (unpaid.length ? `\nOn-account invoices:\n${list}${unpaid.length > 25 ? `\n…and ${unpaid.length - 25} more` : ''}\n` : '') +
      `\nThank you.`
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank', 'noopener')
  }

  // ── Excel ───────────────────────────────────────────────────
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve(window.XLSX)
    return new Promise((res, rej) => {
      const s = document.createElement('script')
      s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js'
      s.onload = () => res(window.XLSX); s.onerror = () => rej(new Error('Could not load the Excel library'))
      document.head.appendChild(s)
    })
  }
  async function saveBook(name, sheets) {
    try {
      const X = await loadXlsx()
      const wb = X.utils.book_new()
      sheets.forEach(([title, rows]) => X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(rows), title.slice(0, 31)))
      X.writeFile(wb, name.replace(/[\\/:*?"<>|]+/g, ' ') + '.xlsx')
    } catch (err) {   // no internet for the library: plain CSV of the first sheet
      const csv = sheets[0][1].map(r => r.map(v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`).join(',')).join('\n')
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' })); a.download = name + '.csv'; a.click()
    }
  }
  function excel() {
    const st = S.st, sm = st.summary
    saveBook(`Statement ${st.company.name} ${S.f.from || ''}${S.f.to ? ' to ' + S.f.to : ''}`.trim(), [
      ['Invoices', [['Date', 'Invoice', 'Employee', 'Services', 'Payment', 'Subtotal', 'VAT', 'Total'],
        ...st.invoices.map(i => [i.date, i.invoice_number, i.employee || '', i.services || '', PAYLBL[i.payment_method] || i.payment_method, i.subtotal, i.vat_amount, i.total]),
        [], ['', '', '', '', 'Total', '', '', sm.billed]]],
      ['Payments', [['Date', 'Receipt', 'Method', 'Reference', 'Note', 'Amount'], ...st.payments.map(p => [p.date, p.receipt_no, METHOD[p.method] || p.method, p.reference || '', p.notes || '', p.amount])]],
      ['Account', [['Date', 'Reference', 'Details', 'Debit', 'Credit', 'Balance'], ...st.ledger.map(l => [l.date, l.ref || '', l.details, l.debit || '', l.credit || '', l.balance])]],
      ['Summary', [['Company', st.company.name], ['Period', periodTxt()], ['Filter', filterTxt()], [S.f.from ? 'Brought forward' : 'Opening balance', S.f.from ? sm.brought_forward : sm.opening],
        ['Invoices', sm.invoices], ['Billed', sm.billed], ['Paid at counter', sm.paid_counter], ['On account', sm.on_account], ['Payments received', sm.received], ['Balance due', sm.balance]]],
    ])
  }
  function excelSummary() {
    if (!S.list) return
    saveBook('Company balances ' + today(), [['Companies', [['Company', 'Phone', 'TRN', 'Staff', 'Opening', 'Invoices', 'Billed', 'Paid at counter', 'On account', 'Received', 'Balance due', 'Last invoice', 'Last payment', 'Docs expired', 'Docs expiring ≤30d'],
      ...S.list.companies.map(c => [c.name, c.phone || '', c.trn || '', c.staff, c.opening_balance, c.invoices, c.billed, c.paid_counter, c.on_account, c.received, c.balance, c.last_invoice || '', c.last_payment || '', c.docs_expired, c.docs_expiring])]]])
  }

  window.Companies = {
    load, open, renderList, tab: k => { S.tab = k; render() }, setF, range, pay, savePayment, delPayment, editOpening, saveOpening,
    newCompany, addStaff, findStaff, linkStaff, unlinkStaff, saveStaff, printStatement, printReceipt, printSummary, whatsapp, excel, excelSummary,
    afterCompanySaved, transfer, saveTransfer, setActive, billFor, newApp, setAF, setEF, quickGrid, gridSet, gridAdd, gridDel, gridSave,
    excelTemplate, importExcel, readExcel,
    reloadIfOpen: () => { const p = document.getElementById('page-companies'); if (p && p.classList.contains('active')) { if (S.co && S.co.id) reloadAll(); else load() } },
  }
})()
