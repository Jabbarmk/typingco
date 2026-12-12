// Branches in the ERP:
//  - the branch switcher in the top bar (only when the person can use more than one branch)
//  - Settings → Branches: add / edit / deactivate branches, choose the main one, and the shared-or-per-branch options
//  - the Branches field on the Users form
// Needs: CID, _SESSION, apiFetch, openModal, closeModal, showToast, can (roles.js), TG_BRANCH (session-guard.js)
;(function () {
  const $ = id => document.getElementById(id)
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const errMsg = e => { let m = (e && e.message) || 'Something went wrong'; try { m = JSON.parse(m).error || m } catch (_) {} return m }
  const EMIRATES = ['Dubai', 'Sharjah', 'Abu Dhabi', 'Ajman', 'Fujairah', 'Ras Al Khaimah', 'Umm Al Quwain']

  let ME = null              // /auth/me: { branches, all_branches, default_branch_id, branch_config }
  let LIST = []              // the company's branches (Settings)
  let USAGE = { active: 0, limit: null }
  let CONFIG = null
  let editId = null

  // ─── Platform-only buttons ──────────────────────────────────
  function hideSuperOnly() {
    if (_SESSION.role === 'superadmin') return
    document.querySelectorAll('[data-superadmin-only]').forEach(el => { el.style.display = 'none' })
  }

  // ─── Top-bar switcher ───────────────────────────────────────
  async function loadMe() {
    try {
      ME = await apiFetch('/auth/me')
      if (_SESSION.role === 'superadmin') {
        // Super Admin previewing a company: every active branch of it
        const r = await apiFetch(`/${CID}/branches`)
        ME.branches = r.branches.filter(b => b.is_active)
        ME.all_branches = true
      }
    } catch (e) { ME = null }
  }

  function currentBranchId() {
    const b = window.TG_BRANCH && TG_BRANCH.get()
    return b ? b.id : null
  }

  function renderSwitcher() {
    const old = $('tb-branch'); if (old) old.remove()
    if (!ME || !Array.isArray(ME.branches)) return
    const opts = ME.branches
    const allowAll = ME.all_branches && opts.length > 1
    if (opts.length < 2) return                           // one branch: nothing to switch
    const cur = currentBranchId() ?? (allowAll ? 'all' : ME.default_branch_id)
    const wrap = document.createElement('label')
    wrap.id = 'tb-branch'
    wrap.className = 'tb-branch'
    wrap.title = 'Branch you are working in'
    wrap.innerHTML = `<svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21h18"/><path d="M5 21V7l7-4 7 4v14"/><path d="M9 21v-6h6v6"/></svg>
      <select aria-label="Branch">${allowAll ? `<option value="all"${cur === 'all' ? ' selected' : ''}>All branches</option>` : ''}${
        opts.map(b => `<option value="${b.id}"${String(b.id) === String(cur) ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}</select>`
    wrap.querySelector('select').onchange = e => {
      const v = e.target.value
      TG_BRANCH.set(_SESSION.uid, v === 'all' ? 'all' : Number(v))
      window.location.reload()
    }
    const anchor = document.querySelector('.tb-right .tb-db') || document.querySelector('.tb-right')
    anchor.parentNode.insertBefore(wrap, anchor)
  }

  // ─── Settings → Branches ────────────────────────────────────
  function addSettingsTab() {
    const strip = document.querySelector('#page-settings .tabs')
    if (!strip || $('s-branches')) return
    const usersBtn = [...strip.querySelectorAll('.tab-btn')].find(b => /s-users/.test(b.getAttribute('onclick') || ''))
    const btn = document.createElement('button')
    btn.className = 'tab-btn'
    btn.id = 'tab-btn-branches'
    btn.textContent = 'Branches'
    btn.setAttribute('onclick', "switchTab('s-branches',this); Branches.load()")
    usersBtn ? usersBtn.after(btn) : strip.appendChild(btn)
    const panel = document.createElement('div')
    panel.className = 'tab-panel'
    panel.id = 's-branches'
    panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;gap:10px;flex-wrap:wrap;">
        <div>
          <div style="font-size:17px;font-weight:700;">Branches</div>
          <div style="font-size:12px;color:var(--fg3);margin-top:2px;" id="br-usage">Loading…</div>
        </div>
        <button class="btn btn-primary" id="br-add" onclick="Branches.open(null)">+ Add Branch</button>
      </div>
      <div class="card" style="margin-bottom:18px;"><div class="tw"><table>
        <thead><tr><th>Branch</th><th>Code</th><th>Contact</th><th>Staff</th><th>Status</th><th style="text-align:right;">Actions</th></tr></thead>
        <tbody id="br-tbody"><tr><td colspan="6" style="text-align:center;color:var(--fg3);padding:24px;">Loading…</td></tr></tbody>
      </table></div></div>
      <div class="card card-body">
        <div style="font-weight:700;font-size:15px;margin-bottom:4px;">Shared or separate per branch</div>
        <div style="font-size:12.5px;color:var(--fg2);margin-bottom:16px;">Choose what your branches share. You can change these later; existing records are kept as they are.</div>
        <div class="form-grid">
          <div class="fg"><label>Customers</label>
            <select id="br-cfg-customers"><option value="shared">Shared: every branch sees every customer</option><option value="branch">Per branch: each branch has its own customers</option></select></div>
          <div class="fg"><label>Service prices</label>
            <select id="br-cfg-pricing"><option value="shared">Same price in every branch</option><option value="branch">A branch can have its own prices</option></select></div>
          <div class="fg"><label>Invoice, quotation and application numbers</label>
            <select id="br-cfg-numbering"><option value="shared">One series for the company: INV-0001</option><option value="branch">A series for each branch: DXB-INV-0001</option></select></div>
        </div>
        <div class="ops-note" style="margin-top:14px;">A branch with its own TRN always gets its own number series (one unbroken series per TRN). Changing numbering never renumbers documents already issued. With per-branch prices, set each branch's price in Services → Edit.</div>
        <div style="margin-top:16px;"><button class="btn btn-primary" onclick="Branches.saveConfig()">Save options</button></div>
      </div>`
    const usersPanel = $('s-users')
    usersPanel ? usersPanel.after(panel) : document.querySelector('#page-settings').appendChild(panel)
    if (!$('branch-modal')) document.body.insertAdjacentHTML('beforeend', modalHtml())
  }

  function modalHtml() {
    return `<div class="modal-overlay" id="branch-modal" hidden onclick="if(event.target===this)closeModal('branch-modal')">
      <div class="modal" style="max-width:620px;">
        <div class="modal-header"><span class="modal-title" id="br-modal-title">Add Branch</span><button class="modal-close" onclick="closeModal('branch-modal')">✕</button></div>
        <div class="modal-body" style="padding:20px;">
          <div class="form-grid">
            <div class="fg"><label>Branch name *</label><input id="br-name" placeholder="e.g. Deira Branch" autocomplete="off"></div>
            <div class="fg"><label>Code * <small style="color:var(--fg3);font-weight:400;">(2–10 letters, e.g. DXB)</small></label><input id="br-code" maxlength="10" style="text-transform:uppercase;" autocomplete="off"></div>
            <div class="fg"><label>Name in Arabic</label><input id="br-name-ar" dir="rtl" autocomplete="off"></div>
            <div class="fg"><label>Emirate</label><select id="br-emirate"><option value="">—</option>${EMIRATES.map(e => `<option>${e}</option>`).join('')}</select></div>
            <div class="fg"><label>Phone</label><input id="br-phone" placeholder="+971 …"></div>
            <div class="fg"><label>Email</label><input id="br-email" type="email" placeholder="branch@company.ae"></div>
            <div class="fg full" style="grid-column:1/-1;"><label>Address <small style="color:var(--fg3);font-weight:400;">(press Enter for a new line, it prints the same way)</small></label><textarea id="br-address" rows="3" placeholder="Shop, street, area"></textarea></div>
            <div class="fg"><label>Trade licence no.</label><input id="br-license"></div>
            <div class="fg"><label>TRN <small style="color:var(--fg3);font-weight:400;">(leave empty to use the company's)</small></label><input id="br-trn" inputmode="numeric" maxlength="15" placeholder="15 digits"></div>
            <div class="fg"><label>Legal name <small style="color:var(--fg3);font-weight:400;">(if different)</small></label><input id="br-legal"></div>
            <div class="fg"><label>Legal name in Arabic</label><input id="br-legal-ar" dir="rtl"></div>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn" onclick="closeModal('branch-modal')">Cancel</button>
          <button class="btn btn-primary" id="br-save" onclick="Branches.save()">Save</button>
        </div>
      </div>
    </div>`
  }

  async function load() {
    try {
      const r = await apiFetch(`/${CID}/branches`)
      LIST = r.branches; USAGE = r.usage; CONFIG = r.config
    } catch (e) { $('br-tbody').innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--red);padding:24px;">${esc(errMsg(e))}</td></tr>`; return }
    render()
  }

  function render() {
    const full = USAGE.limit != null && USAGE.active >= USAGE.limit
    $('br-usage').textContent = USAGE.limit == null
      ? `${USAGE.active} active branch${USAGE.active === 1 ? '' : 'es'} · no limit on your plan`
      : `${USAGE.active} of ${USAGE.limit} branch${USAGE.limit === 1 ? '' : 'es'} used on your plan` + (full ? ' · contact support to add more' : '')
    const add = $('br-add'); add.disabled = full; add.title = full ? 'Your plan limit is reached' : ''
    add.style.opacity = full ? '.45' : ''; add.style.cursor = full ? 'not-allowed' : ''
    $('br-tbody').innerHTML = LIST.map(b => `<tr>
      <td><div style="font-weight:600;">${esc(b.name)} ${b.is_main ? '<span class="badge b-blue" style="margin-left:4px;">Main</span>' : ''}</div>
        <div style="font-size:11px;color:var(--fg3);">${esc([b.emirate, b.trn ? 'TRN ' + b.trn : ''].filter(Boolean).join(' · '))}</div></td>
      <td><span class="badge b-gray">${esc(b.code)}</span></td>
      <td style="font-size:12px;color:var(--fg2);">${esc(b.phone || '')}${b.phone && b.address ? '<br>' : ''}${esc(b.address || '')}${!b.phone && !b.address ? '—' : ''}</td>
      <td>${b.users}</td>
      <td>${b.is_active ? '<span class="badge b-green">Active</span>' : '<span class="badge b-gray">Inactive</span>'}</td>
      <td style="text-align:right;white-space:nowrap;">
        <button class="btn btn-sm" onclick="Branches.open(${b.id})">Edit</button>
        ${!b.is_main && b.is_active ? `<button class="btn btn-sm" onclick="Branches.makeMain(${b.id})">Make main</button>` : ''}
        ${!b.is_main ? `<button class="btn btn-sm" onclick="Branches.toggle(${b.id}, ${b.is_active ? 0 : 1})">${b.is_active ? 'Deactivate' : 'Activate'}</button>` : ''}
      </td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--fg3);padding:24px;">No branches</td></tr>'
    if (CONFIG) {
      $('br-cfg-customers').value = CONFIG.customers
      $('br-cfg-pricing').value = CONFIG.pricing
      $('br-cfg-numbering').value = CONFIG.numbering
    }
  }

  const FIELDS = { name: 'br-name', code: 'br-code', name_ar: 'br-name-ar', emirate: 'br-emirate', phone: 'br-phone', email: 'br-email',
    address: 'br-address', trade_license: 'br-license', trn: 'br-trn', legal_name: 'br-legal', legal_name_ar: 'br-legal-ar' }

  function open(id) {
    editId = id
    const b = id ? LIST.find(x => x.id === id) : null
    $('br-modal-title').textContent = b ? 'Edit Branch' : 'Add Branch'
    for (const [k, el] of Object.entries(FIELDS)) $(el).value = b ? (b[k] || '') : ''
    openModal('branch-modal')
    setTimeout(() => $('br-name').focus(), 50)
  }

  async function save() {
    const body = {}
    for (const [k, el] of Object.entries(FIELDS)) body[k] = $(el).value.trim()
    body.code = body.code.toUpperCase()
    if (!body.name) return showToast('Give the branch a name', 'error')
    if (!/^[A-Z0-9]{2,10}$/.test(body.code)) return showToast('The code needs 2–10 letters or numbers, e.g. DXB', 'error')
    if (body.trn && !/^\d{15}$/.test(body.trn)) return showToast('A TRN has 15 digits', 'error')
    const btn = $('br-save'); btn.disabled = true
    try {
      await apiFetch(editId ? `/${CID}/branches/${editId}` : `/${CID}/branches`, { method: editId ? 'PATCH' : 'POST', body: JSON.stringify(body) })
      closeModal('branch-modal')
      showToast(editId ? 'Branch updated' : 'Branch added')
      await load(); refreshAfterChange()
    } catch (e) { showToast(errMsg(e), 'error') } finally { btn.disabled = false }
  }

  async function patch(id, body, okMsg) {
    try { await apiFetch(`/${CID}/branches/${id}`, { method: 'PATCH', body: JSON.stringify(body) }); showToast(okMsg); await load(); refreshAfterChange() }
    catch (e) { showToast(errMsg(e), 'error') }
  }
  const toggle = (id, on) => {
    const b = LIST.find(x => x.id === id)
    if (!on && !confirm(`Deactivate ${b ? b.name : 'this branch'}? Its records are kept. Staff who only worked there move to the main branch.`)) return
    return patch(id, { is_active: !!on }, on ? 'Branch activated' : 'Branch deactivated')
  }
  const makeMain = id => patch(id, { is_main: true }, 'Main branch changed')

  async function saveConfig() {
    const body = { customers: $('br-cfg-customers').value, pricing: $('br-cfg-pricing').value, numbering: $('br-cfg-numbering').value }
    try { CONFIG = await apiFetch(`/${CID}/branch-config`, { method: 'PUT', body: JSON.stringify(body) }); if (ME) ME.branch_config = CONFIG; showToast('Branch options saved') }
    catch (e) { showToast(errMsg(e), 'error') }
  }

  // the switcher and the Users form follow the branch list
  async function refreshAfterChange() { await loadMe(); renderSwitcher() }

  // ─── Users form: which branches ─────────────────────────────
  function activeBranches() { return (LIST.length ? LIST : (ME && ME.branches) || []).filter(b => b.is_active !== 0) }

  function addUserField() {
    if ($('emp-branches-wrap')) return
    const grid = document.querySelector('#emp-modal .form-grid')
    if (!grid) return
    grid.insertAdjacentHTML('beforeend', `<div class="fg" id="emp-branches-wrap" style="grid-column:1/-1;display:none;">
      <label>Branches <small style="color:var(--fg3);font-weight:400;">(where this person works; roles with "every branch" see all)</small></label>
      <div id="emp-branches" style="display:flex;flex-wrap:wrap;gap:8px 16px;padding:8px 0;"></div>
      <label style="margin-top:6px;">Usual branch <small style="color:var(--fg3);font-weight:400;">(chosen first at sign-in)</small></label>
      <select id="emp-default-branch"></select>
    </div>`)
    $('emp-branches').addEventListener('change', fillDefault)
  }

  function fillDefault() {
    const sel = $('emp-default-branch'); const cur = sel.value
    const ticked = [...document.querySelectorAll('#emp-branches input:checked')].map(i => Number(i.value))
    const list = activeBranches().filter(b => ticked.includes(b.id))
    sel.innerHTML = list.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('') || '<option value="">Main branch</option>'
    if (list.some(b => String(b.id) === cur)) sel.value = cur
  }

  async function fillUserField(emp) {
    addUserField()
    if (!LIST.length) { try { const r = await apiFetch(`/${CID}/branches`); LIST = r.branches; USAGE = r.usage; CONFIG = r.config } catch (e) {} }
    const list = activeBranches()
    const wrap = $('emp-branches-wrap')
    wrap.style.display = list.length > 1 ? '' : 'none'               // one branch: nothing to choose
    if (list.length < 2) return
    const mine = emp && emp.branch_ids ? String(emp.branch_ids).split(',').map(Number) : [list.find(b => b.is_main)?.id ?? list[0].id]
    $('emp-branches').innerHTML = list.map(b => `<label style="display:flex;align-items:center;gap:6px;font-weight:500;cursor:pointer;">
      <input type="checkbox" value="${b.id}" ${mine.includes(b.id) ? 'checked' : ''} style="width:16px;height:16px;"> ${esc(b.name)} <small style="color:var(--fg3);">${esc(b.code)}</small></label>`).join('')
    fillDefault()
    if (emp && emp.default_branch_id && mine.includes(emp.default_branch_id)) $('emp-default-branch').value = String(emp.default_branch_id)
  }

  // extra fields for saveEmployee(); nothing when the company has one branch
  window.empBranchPayload = () => {
    const wrap = $('emp-branches-wrap')
    if (!wrap || wrap.style.display === 'none') return {}
    const ids = [...document.querySelectorAll('#emp-branches input:checked')].map(i => Number(i.value))
    if (!ids.length) { showToast('Tick at least one branch', 'error'); throw new Error('no-branch') }
    return { branch_ids: ids, default_branch_id: Number($('emp-default-branch').value) || ids[0] }
  }

  // branch names for the user cards
  window.empBranchLabel = emp => {
    const list = activeBranches()
    if (list.length < 2 || !emp.branch_ids) return ''
    const ids = String(emp.branch_ids).split(',').map(Number)
    const names = list.filter(b => ids.includes(b.id)).map(b => b.code)
    return names.length ? `<div style="color:var(--fg3);">Branches</div><div style="font-weight:500;">${esc(names.join(', '))}</div>` : ''
  }

  // ─── Services: each branch's own price ──────────────────────
  const pricingPerBranch = () => ((ME && ME.branch_config) || CONFIG || {}).pricing === 'branch'

  async function fillServicePrices(svc) {
    let box = $('svc-branch-prices')
    if (!box) {
      const anchor = $('svc-split') && $('svc-split').parentElement
      if (!anchor) return
      anchor.insertAdjacentHTML('afterend', `<div id="svc-branch-prices" style="grid-column:1/-1;margin-top:6px;display:none;">
        <label style="display:block;font-weight:600;margin-bottom:4px;">Price in each branch</label>
        <div style="font-size:12px;color:var(--fg3);margin-bottom:8px;">Leave empty to use the price above. Untick a branch that does not offer this service.</div>
        <div class="tw"><table><thead><tr><th>Branch</th><th>Price (AED)</th><th>Gov. fee</th><th>Offered</th></tr></thead><tbody id="svc-bp-rows"></tbody></table></div>
      </div>`)
      box = $('svc-branch-prices')
    }
    if (!pricingPerBranch()) { box.style.display = 'none'; return }
    if (!LIST.length) { try { const r = await apiFetch(`/${CID}/branches`); LIST = r.branches; CONFIG = r.config } catch (e) { box.style.display = 'none'; return } }
    const list = LIST.filter(b => b.is_active)
    if (list.length < 2) { box.style.display = 'none'; return }
    const own = new Map(((svc && svc.branch_prices) || []).map(p => [p.branch_id, p]))
    $('svc-bp-rows').innerHTML = list.map(b => {
      const p = own.get(b.id) || {}
      const v = x => x == null ? '' : Number(x)
      return `<tr data-bid="${b.id}"><td><b>${esc(b.name)}</b> <small style="color:var(--fg3);">${esc(b.code)}</small></td>
        <td><input type="number" min="0" step="0.01" class="bp-price" value="${v(p.unit_price)}" placeholder="same" style="width:110px;"></td>
        <td><input type="number" min="0" step="0.01" class="bp-gov" value="${v(p.gov_fee)}" placeholder="same" style="width:100px;"></td>
        <td><input type="checkbox" class="bp-on" ${p.is_active === 0 ? '' : 'checked'} style="width:16px;height:16px;"></td></tr>`
    }).join('')
    box.style.display = ''
  }

  async function saveServicePrices(serviceId) {
    const box = $('svc-branch-prices')
    if (!serviceId || !box || box.style.display === 'none') return
    const prices = [...document.querySelectorAll('#svc-bp-rows tr')].map(tr => ({
      branch_id: Number(tr.dataset.bid),
      unit_price: tr.querySelector('.bp-price').value, gov_fee: tr.querySelector('.bp-gov').value,
      is_active: tr.querySelector('.bp-on').checked,
    }))
    await apiFetch(`/${CID}/services/${serviceId}/branch-prices`, { method: 'PUT', body: JSON.stringify({ prices }) })
  }

  // In "All branches" a sale cannot be saved: say so on the POS screen
  function posNotice() {
    const page = $('page-pos'); if (!page) return
    const old = $('pos-branch-note'); if (old) old.remove()
    if (!ME || !Array.isArray(ME.branches) || ME.branches.length < 2 || currentBranchId() !== 'all') return
    page.insertAdjacentHTML('afterbegin', `<div id="pos-branch-note" class="ops-note warn" style="margin-bottom:14px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
      <span style="flex:1;min-width:200px;"><b>All branches</b> is selected. Choose the branch you are selling in before saving a sale, opening a shift or adding an expense.</span>
      <button class="btn btn-sm btn-primary" onclick="Branches.focusSwitcher()">Choose branch</button></div>`)
  }
  function focusSwitcher() {
    const sel = document.querySelector('#tb-branch select')
    if (!sel) return
    sel.focus()
    try { sel.showPicker && sel.showPicker() } catch (e) {}
  }

  // ─── Printing: whose name, address and TRN go on a document ─
  // A company with one branch prints its own details exactly as before. With several branches (or a branch with its
  // own TRN) the document carries the branch's own details where it has them, and the branch name.
  window.branchIdentity = branchId => {
    const co = (typeof COMPANY !== 'undefined' && COMPANY) || {}
    const b = LIST.find(x => x.id === Number(branchId))
    const active = LIST.filter(x => x.is_active).length
    if (!b || (active < 2 && !b.trn)) return co
    const addr = [b.address, b.emirate].filter(Boolean).join(', ')
    return { ...co,
      name: b.legal_name || co.name, name_ar: b.legal_name_ar || co.name_ar, trn: b.trn || co.trn,
      phone: b.phone || co.phone, email: b.email || co.email,
      address: [active > 1 ? b.name : '', addr || co.address].filter(Boolean).join(' — '),
      branch_name: active > 1 ? b.name : '' }
  }
  // "Deira" when one branch is being viewed in a company with several; '' otherwise
  window.branchViewLabel = () => {
    if (!ME || !Array.isArray(ME.branches) || ME.branches.length < 2) return ''
    const cur = currentBranchId()
    if (cur === 'all' || cur == null) return 'All branches'
    const b = ME.branches.find(x => x.id === Number(cur))
    return b ? b.name : ''
  }

  // VAT page: one block per TRN, when a branch files under its own TRN
  async function vatByTrn() {
    const page = $('page-vat'); if (!page) return
    let box = $('vat-trn-card')
    let r
    try { r = await apiFetch(`/${CID}/vat/by-trn`) } catch (e) { return }
    if (!r.groups || r.groups.length < 2) { if (box) box.remove(); return }
    if (!box) {
      const anchor = page.querySelector('.stat-grid')
      ;(anchor || page.firstChild).insertAdjacentHTML('afterend', '<div class="card" id="vat-trn-card" style="margin-bottom:20px;"></div>')
      box = $('vat-trn-card')
    }
    const aed = n => 'AED ' + Number(n || 0).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    box.innerHTML = `<div class="card-header"><span class="card-title">VAT by TRN — ${esc(r.from)} to ${esc(r.to)}</span></div>
      <div style="padding:0 16px 6px;font-size:12px;color:var(--fg3);">A branch with its own TRN files its own VAT return.</div>
      <div class="tw"><table><thead><tr><th>Registered as</th><th>TRN</th><th>Branches</th><th>Invoices</th><th>Output VAT</th><th>Input VAT</th><th>Net VAT due</th></tr></thead><tbody>
      ${r.groups.map(g => `<tr><td style="font-weight:600;">${esc(g.name)}</td><td style="font-family:'DM Mono',monospace;font-size:12px;">${esc(g.trn || '—')}</td>
        <td>${esc(g.branches.join(', '))}</td><td>${g.invoices}</td><td>${aed(g.output_vat)}</td><td>${aed(g.input_vat)}</td>
        <td style="font-weight:700;">${aed(g.net_vat)}</td></tr>`).join('')}
      </tbody></table></div>`
  }

  // ─── Dashboard: branches side by side ("All branches" view) ─
  function switchTo(id) {
    TG_BRANCH.set(_SESSION.uid, id === 'all' ? 'all' : Number(id))
    window.location.reload()
  }
  async function dashBranches() {
    const page = $('page-dashboard'); if (!page) return
    const old = $('dash-branches')
    const viewingAll = currentBranchId() === 'all' || (currentBranchId() == null && ME && ME.all_branches)
    if (!ME || !Array.isArray(ME.branches) || ME.branches.length < 2 || !viewingAll) { if (old) old.remove(); return }
    let r
    try { r = await apiFetch(`/${CID}/branches/summary`) } catch (e) { return }
    if (!r.branches || r.branches.length < 2) { if (old) old.remove(); return }
    const aed = n => 'AED ' + Number(n || 0).toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
    const best = Math.max(...r.branches.map(b => b.month_sales), 0)
    const bar = v => best > 0 ? `<div style="height:4px;border-radius:2px;background:var(--accent-light);margin-top:5px;"><div style="height:4px;border-radius:2px;background:var(--accent);width:${Math.round(v / best * 100)}%;"></div></div>` : ''
    const html = `<div class="card mb20" id="dash-branches">
      <div class="card-header"><span class="card-title">Branches</span><span style="font-size:12px;color:var(--fg3);">This month · click a branch to open it</span></div>
      <div class="tw"><table>
        <thead><tr><th>Branch</th><th style="text-align:right;">Today</th><th style="text-align:right;">This month</th><th style="text-align:right;">Invoices</th>
          <th style="text-align:right;">Expenses</th><th style="text-align:right;">Open shifts</th><th style="text-align:right;">Pending apps</th></tr></thead>
        <tbody>${r.branches.map(b => `<tr class="dash-br-row" data-bid="${b.id}" style="cursor:pointer;" title="Open ${esc(b.name)}">
          <td><div style="display:flex;align-items:center;gap:8px;"><span class="badge b-gray">${esc(b.code)}</span><b>${esc(b.name)}</b>${b.is_main ? ' <span class="badge b-blue">Main</span>' : ''}</div></td>
          <td style="text-align:right;">${aed(b.today)}<div style="font-size:11px;color:var(--fg3);">${b.today_invoices} sale${b.today_invoices === 1 ? '' : 's'}</div></td>
          <td style="text-align:right;font-weight:700;min-width:120px;">${aed(b.month_sales)}${bar(b.month_sales)}</td>
          <td style="text-align:right;">${b.month_invoices}</td>
          <td style="text-align:right;">${aed(b.month_expenses)}</td>
          <td style="text-align:right;">${b.open_shifts ? `<span class="badge b-green">${b.open_shifts}</span>` : '0'}</td>
          <td style="text-align:right;">${b.pending_apps ? `<span class="badge b-amber">${b.pending_apps}</span>` : '0'}</td></tr>`).join('')}
          <tr style="background:var(--surface2);font-weight:700;"><td>Total</td><td style="text-align:right;">${aed(r.totals.today)}</td><td style="text-align:right;">${aed(r.totals.month_sales)}</td>
            <td style="text-align:right;">${r.totals.month_invoices}</td><td style="text-align:right;">${aed(r.totals.month_expenses)}</td>
            <td style="text-align:right;">${r.totals.open_shifts}</td><td style="text-align:right;">${r.totals.pending_apps}</td></tr>
        </tbody></table></div></div>`
    if (old) old.outerHTML = html
    else { const grid = page.querySelector('.stat-grid'); grid ? grid.insertAdjacentHTML('afterend', html) : page.insertAdjacentHTML('beforeend', html) }
    $('dash-branches').querySelectorAll('.dash-br-row').forEach(tr => { tr.onclick = () => switchTo(tr.dataset.bid) })
  }

  // ─── Start ──────────────────────────────────────────────────
  window.Branches = { load, open, save, toggle, makeMain, saveConfig, fillUserField, fillServicePrices, saveServicePrices, focusSwitcher, vatByTrn, dashBranches }

  async function start() {
    hideSuperOnly()
    addSettingsTab()
    if (typeof applyPermissions === 'function') applyPermissions()     // roles.js shows the tab to people with branches_manage
    await loadMe()
    renderSwitcher()
    posNotice()
    dashBranches()
    // the assistant's header says which branch its answers are for
    const cbSub = document.querySelector('#cb-panel .cb-head small'), bv = window.branchViewLabel()
    if (cbSub && bv) cbSub.textContent = `Answering for ${bv} · sales, customers, renewals… or how to do anything`
    // the branch list is needed for printing (branch address / TRN on invoices)
    try { const r = await apiFetch(`/${CID}/branches`); LIST = r.branches; USAGE = r.usage; CONFIG = r.config } catch (e) {}
    if (window.EMPLOYEES && EMPLOYEES.length && typeof renderEmpCards === 'function') { try { const r = await apiFetch(`/${CID}/branches`); LIST = r.branches; renderEmpCards() } catch (e) {} }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
