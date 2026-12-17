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

  const S = { list: null, co: null, st: null, tab: 'statement', f: { from: '', to: '', svc: '', emp: '' }, services: null, docs: null }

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
    S.co = { id }
    S.tab = tab || 'statement'
    S.f = { from: '', to: '', svc: '', emp: '' }
    S.docs = null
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
    const tabs = [['statement', 'Statement'], ['invoices', 'Invoices'], ['payments', 'Payments'], ['staff', `Staff (${st.staff.length})`], ['documents', 'Documents & expiry']]
    document.getElementById('co-view').innerHTML = `
      <div style="margin-bottom:10px;"><button class="btn btn-secondary btn-sm" onclick="Companies.load()">← All companies</button></div>
      <div class="card card-body">
        <div class="co-head">
          <div>
            <div style="font-size:20px;font-weight:800;">${e(co.name)}</div>
            <div style="font-size:12.5px;color:var(--fg3);">${e([co.phone, co.email, co.trn && 'TRN ' + co.trn].filter(Boolean).join(' · ') || 'No contact details')}</div>
            <div style="font-size:12px;color:var(--fg3);margin-top:4px;">Opening balance: <b>${aed(co.opening_balance)}</b>${co.opening_date ? ' as of ' + fmtD(co.opening_date) : ''}
              <a href="#" onclick="event.preventDefault();Companies.editOpening()" style="margin-left:6px;">edit</a> · <a href="#" onclick="event.preventDefault();editCustomer(${co.id})">edit company</a></div>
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
    const empOpts = `<option value="">All (company + staff)</option><option value="company" ${S.f.emp === 'company' ? 'selected' : ''}>Company itself</option>${st.staff.map(s => `<option value="${s.id}" ${String(S.f.emp) === String(s.id) ? 'selected' : ''}>${e(s.name)}</option>`).join('')}`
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
      box.innerHTML = `${filtersHtml(true)}<div class="card card-body">${invTable(st.invoices)}</div>`
    } else if (S.tab === 'payments') {
      box.innerHTML = `${filtersHtml(false)}<div class="card card-body">${payTable(st.payments)}</div>`
    } else if (S.tab === 'staff') {
      await loadDocs()
      const byCust = docsByCustomer()
      box.innerHTML = `<div class="card card-body">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;"><div style="font-size:12.5px;color:var(--fg3);">Staff are customers saved under ${e(S.co.name)}. In Billing, choose the company to pick one of them.</div>
        <button class="btn btn-primary btn-sm needs-customers_edit" onclick="Companies.addStaff()">+ Add staff</button></div>
        ${st.staff.length ? `<div class="tw"><table><thead><tr><th>Name</th><th>Mobile</th><th>Documents</th><th>Next expiry</th><th></th></tr></thead><tbody>
          ${st.staff.map(s => { const d = (byCust.get(s.id) || []).filter(x => x.expires_at).sort((a, b) => a.expires_at.localeCompare(b.expires_at))[0]
            return `<tr><td style="font-weight:600;">${e(s.name)}</td><td>${e(s.phone || '—')}</td><td>${(byCust.get(s.id) || []).length}</td><td>${d ? `${e(d.name)} — ${expPill(d.expires_at)}` : '—'}</td>
            <td style="white-space:nowrap;"><button class="btn btn-secondary btn-xs" onclick="editCustomer(${s.id})">Edit</button>
            <button class="btn btn-secondary btn-xs" onclick="Companies.setF('emp','${s.id}');Companies.tab('statement')">Statement</button>
            <button class="btn btn-xs needs-customers_edit" style="background:#fdecec;color:#c62828;border:1px solid #c62828;" onclick="Companies.unlinkStaff(${s.id})">Remove</button></td></tr>` }).join('')}
          </tbody></table></div>` : '<div style="padding:18px;text-align:center;color:var(--fg3);">No staff yet</div>'}</div>`
    } else if (S.tab === 'documents') {
      await loadDocs()
      const ids = new Set([S.co.id, ...st.staff.map(s => s.id)])
      const list = (S.docs || []).filter(d => ids.has(d.customer_id)).sort((a, b) => (a.expires_at || '9999').localeCompare(b.expires_at || '9999'))
      box.innerHTML = `<div class="card card-body">${list.length ? `<div class="tw"><table><thead><tr><th>Employee</th><th>Document</th><th>Number</th><th>Expiry</th><th>Status</th></tr></thead><tbody>
        ${list.map(d => `<tr><td>${e(d.customer_id === S.co.id ? S.co.name : d.customer_name || '')}</td><td>${e(d.name)}</td><td>${e(d.doc_number || '')}</td><td>${d.expires_at ? fmtD(d.expires_at) : '—'}</td><td>${d.expires_at ? expPill(d.expires_at) : ''}</td></tr>`).join('')}
        </tbody></table></div>` : '<div style="padding:18px;text-align:center;color:var(--fg3);">No documents for this company or its staff</div>'}</div>`
    }
    if (typeof applyPermUi === 'function') applyPermUi()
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
  async function newCompany() {
    const name = (prompt('Company name:') || '').trim(); if (!name) return
    const dup = (CUSTOMERS || []).find(c => c.customer_type === 'company' && c.name.toLowerCase() === name.toLowerCase())
    if (dup) { showToast('That company is already saved'); open(dup.id); return }
    try {
      const c = await apiFetch(`/${CID}/customers`, { method: 'POST', body: JSON.stringify({ name, customer_type: 'company' }) })
      if (Array.isArray(CUSTOMERS)) CUSTOMERS.push(c)
      showToast('Company saved — add its phone, e-mail and TRN with “edit company”')
      open(c.id)
    } catch (err) { showToast(errMsg(err), 'error') }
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
    const rows = (CUSTOMERS || []).filter(c => c.customer_type !== 'company' && c.parent_id !== S.co.id &&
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
    try { await patchParent(id, S.co.id); closeModal('co-staff-modal'); showToast('Moved to ' + S.co.name); S.tab = 'staff'; refresh() }
    catch (err) { showToast(errMsg(err), 'error') }
  }
  async function unlinkStaff(id) {
    const s = S.st.staff.find(x => x.id === id)
    if (!confirm(`Remove ${s ? s.name : 'this employee'} from ${S.co.name}?\n\nThe customer stays saved as an individual; their past bills stay in the company's statement only if they were billed to the company.`)) return
    try { await patchParent(id, null); showToast('Removed from the company'); refresh() } catch (err) { showToast(errMsg(err), 'error') }
  }
  async function saveStaff() {
    const name = document.getElementById('co-staff-name').value.trim(), phone = document.getElementById('co-staff-phone').value.trim()
    if (!name) { showToast('Enter the employee name', 'error'); return }
    try {
      const c = await apiFetch(`/${CID}/customers`, { method: 'POST', body: JSON.stringify({ name, phone: phone || null, customer_type: 'individual', parent_id: S.co.id }) })
      if (Array.isArray(CUSTOMERS)) CUSTOMERS.push(c)
      closeModal('co-staff-modal'); showToast(name + ' added'); S.tab = 'staff'; refresh()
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
    reloadIfOpen: () => { const p = document.getElementById('page-companies'); if (p && p.classList.contains('active')) { if (S.co && S.co.id) refresh(); else load() } },
  }
})()
