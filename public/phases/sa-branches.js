// Super Admin: plan editor (prices, users, branch limit) and each client's branches (Manage Company page).
// Needs: apiFetch, openModal, closeModal, showToast (superadmin.html)
;(function () {
  const $ = id => document.getElementById(id)
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const errMsg = e => { let m = (e && e.message) || 'Something went wrong'; try { m = JSON.parse(m).error || m } catch (_) {} return m }
  const money = n => 'AED ' + Number(n || 0).toLocaleString('en-AE', { maximumFractionDigits: 2 })
  const parseFeatures = f => { try { const a = typeof f === 'string' ? JSON.parse(f) : f; return Array.isArray(a) ? a : [] } catch (_) { return [] } }

  // ─── Plans ──────────────────────────────────────────────────
  let PLANS = []
  let planEditId = null

  async function loadPlans() {
    const grid = $('sa-plan-grid'); if (!grid) return
    try { PLANS = await apiFetch('/plans?all=1') } catch (e) { grid.innerHTML = `<div style="color:var(--red);">${esc(errMsg(e))}</div>`; return }
    grid.innerHTML = PLANS.map(p => `
      <div class="plan-card" style="${p.is_active ? '' : 'opacity:.6;'}">
        <div class="plan-name">${esc(p.name)} ${p.is_active ? '' : '<span class="badge badge-amber" style="margin-left:4px;">Hidden</span>'}</div>
        <div class="plan-price">${money(p.price_monthly)}<span>/month</span></div>
        <div style="font-size:12px;color:var(--fg3);margin-top:4px;">${money(p.price_annual)} / year</div>
        <ul class="plan-features">
          <li><b>${p.max_users >= 999 ? 'Unlimited' : 'Up to ' + p.max_users}</b>&nbsp;users</li>
          <li><b>${p.max_branches == null ? 'Unlimited' : p.max_branches}</b>&nbsp;branch${p.max_branches === 1 ? '' : 'es'}</li>
          ${parseFeatures(p.features).map(f => `<li>${esc(f)}</li>`).join('')}
        </ul>
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center;">
          <button class="btn btn-secondary btn-sm" onclick="SAPlans.open(${p.id})">Edit Plan</button>
          <span class="badge badge-blue">${p.company_count} compan${p.company_count === 1 ? 'y' : 'ies'}</span>
        </div>
      </div>`).join('') + `
      <div class="plan-card" style="border-style:dashed;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:200px;cursor:pointer;" onclick="SAPlans.open(null)">
        <div style="font-size:28px;color:var(--fg3);margin-bottom:8px;">+</div>
        <div style="color:var(--fg2);font-weight:600;">New Plan</div>
      </div>`
  }

  function planModalHtml() {
    return `<div class="modal-overlay" id="plan-modal" hidden onclick="if(event.target===this)closeModal('plan-modal')">
      <div class="modal" style="max-width:520px;">
        <div class="modal-header"><span class="modal-title" id="pm-title">Edit Plan</span><button class="close-btn" onclick="closeModal('plan-modal')">×</button></div>
        <div class="modal-body">
          <div class="form-grid">
            <div class="form-group full"><label>Plan name *</label><input id="pm-name" style="width:100%;"></div>
            <div class="form-group"><label>Price per month (AED) *</label><input id="pm-monthly" type="number" min="0" step="1"></div>
            <div class="form-group"><label>Price per year (AED) *</label><input id="pm-annual" type="number" min="0" step="1"></div>
            <div class="form-group"><label>Max users</label><input id="pm-users" type="number" min="1" step="1"></div>
            <div class="form-group"><label>Max branches</label>
              <input id="pm-branches" type="number" min="1" step="1">
              <label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-weight:500;cursor:pointer;"><input type="checkbox" id="pm-branches-unl" style="width:auto;"> Unlimited</label>
            </div>
            <div class="form-group full"><label>Features <span style="color:var(--fg3);font-weight:400;">(one per line)</span></label><textarea id="pm-features" rows="5" style="width:100%;resize:vertical;"></textarea></div>
            <div class="form-group full"><label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="pm-active" style="width:auto;"> Offered to new clients</label></div>
          </div>
          <div style="font-size:12px;color:var(--fg3);margin-top:6px;">Lowering a branch limit never closes a client's existing branches; it only stops new ones being added.</div>
        </div>
        <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;">
          <button class="btn btn-secondary" onclick="closeModal('plan-modal')">Cancel</button>
          <button class="btn btn-primary" id="pm-save" onclick="SAPlans.save()">Save</button>
        </div>
      </div></div>`
  }

  function openPlan(id) {
    if (!$('plan-modal')) document.body.insertAdjacentHTML('beforeend', planModalHtml())
    planEditId = id
    const p = id ? PLANS.find(x => x.id === id) : null
    $('pm-title').textContent = p ? 'Edit Plan — ' + p.name : 'New Plan'
    $('pm-name').value = p ? p.name : ''
    $('pm-monthly').value = p ? Number(p.price_monthly) : ''
    $('pm-annual').value = p ? Number(p.price_annual) : ''
    $('pm-users').value = p ? p.max_users : 3
    const unl = p ? p.max_branches == null : false
    $('pm-branches-unl').checked = unl
    $('pm-branches').value = unl ? '' : (p ? p.max_branches : 1)
    $('pm-branches').disabled = unl
    $('pm-branches-unl').onchange = e => { $('pm-branches').disabled = e.target.checked; if (!e.target.checked && !$('pm-branches').value) $('pm-branches').value = 1 }
    $('pm-features').value = p ? parseFeatures(p.features).join('\n') : ''
    $('pm-active').checked = p ? !!p.is_active : true
    openModal('plan-modal')
  }

  async function savePlan() {
    const body = {
      name: $('pm-name').value.trim(),
      price_monthly: $('pm-monthly').value, price_annual: $('pm-annual').value,
      max_users: $('pm-users').value,
      max_branches: $('pm-branches-unl').checked ? null : $('pm-branches').value,
      features: $('pm-features').value.split('\n'),
      is_active: $('pm-active').checked,
    }
    if (!body.name) return showToast('Give the plan a name')
    if (!$('pm-branches-unl').checked && !(parseInt(body.max_branches) >= 1)) return showToast('Max branches must be 1 or more, or tick Unlimited')
    const btn = $('pm-save'); btn.disabled = true
    try {
      await apiFetch(planEditId ? `/plans/${planEditId}` : '/plans', { method: planEditId ? 'PATCH' : 'POST', body: JSON.stringify(body) })
      closeModal('plan-modal'); showToast(planEditId ? 'Plan saved' : 'Plan created')
      await loadPlans()
      // keep the plan lists elsewhere on the page in step
      try { plans = await apiFetch('/plans'); const sel = $('mgmt-plan'); if (sel) { const cur = sel.value; sel.innerHTML = plans.map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join(''); sel.value = cur } } catch (_) {}
    } catch (e) { showToast(errMsg(e)) } finally { btn.disabled = false }
  }

  window.SAPlans = { load: loadPlans, open: openPlan, save: savePlan }

  // ─── A client's branches (Manage Company page) ──────────────
  let CO = null           // company id being managed
  let BR = []
  let brEditId = null

  function branchCardHtml() {
    return `<div class="card card-body" style="grid-column:1/-1;" id="mgmt-branches-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--fg3);">Branches</div>
        <button class="btn btn-secondary btn-sm" id="mgmt-br-add" onclick="SABranches.open(null)">+ Add branch</button>
      </div>
      <div class="form-grid" style="margin-bottom:12px;">
        <div class="form-group">
          <label>Branch limit for this client</label>
          <input type="number" id="mgmt-max-branches" min="1" step="1">
          <div style="font-size:11px;color:var(--fg3);margin-top:4px;" id="mgmt-br-hint">Empty = the plan's limit</div>
        </div>
        <div class="form-group"><label>In use</label><div id="mgmt-br-usage" style="padding:9px 0;font-weight:600;">—</div></div>
      </div>
      <div id="mgmt-br-list" style="display:flex;flex-direction:column;gap:8px;"></div>
    </div>`
  }

  function branchModalHtml() {
    return `<div class="modal-overlay" id="sa-branch-modal" hidden onclick="if(event.target===this)closeModal('sa-branch-modal')">
      <div class="modal" style="max-width:520px;">
        <div class="modal-header"><span class="modal-title" id="sbm-title">Add Branch</span><button class="close-btn" onclick="closeModal('sa-branch-modal')">×</button></div>
        <div class="modal-body"><div class="form-grid">
          <div class="form-group"><label>Branch name *</label><input id="sbm-name"></div>
          <div class="form-group"><label>Code * (e.g. DXB)</label><input id="sbm-code" maxlength="10" style="text-transform:uppercase;"></div>
          <div class="form-group"><label>Emirate</label><select id="sbm-emirate"><option value="">—</option><option>Dubai</option><option>Sharjah</option><option>Abu Dhabi</option><option>Ajman</option><option>Fujairah</option><option>Ras Al Khaimah</option><option>Umm Al Quwain</option></select></div>
          <div class="form-group"><label>Phone</label><input id="sbm-phone"></div>
          <div class="form-group full"><label>Address</label><input id="sbm-address" style="width:100%;"></div>
          <div class="form-group"><label>TRN (if its own)</label><input id="sbm-trn" maxlength="15" inputmode="numeric"></div>
          <div class="form-group"><label>Trade licence no.</label><input id="sbm-license"></div>
        </div></div>
        <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;">
          <button class="btn btn-secondary" onclick="closeModal('sa-branch-modal')">Cancel</button>
          <button class="btn btn-primary" id="sbm-save" onclick="SABranches.save()">Save</button>
        </div>
      </div></div>`
  }

  function ensureCard() {
    if ($('mgmt-branches-card')) return
    // after the Subscription card on the Manage Company page
    const sub = document.querySelector('#page-manage-company #mgmt-status')?.closest('.card')
    if (sub) sub.insertAdjacentHTML('afterend', branchCardHtml())
    if (!$('sa-branch-modal')) document.body.insertAdjacentHTML('beforeend', branchModalHtml())
  }

  async function loadFor(companyId, ownLimit, planLimit) {
    ensureCard()
    CO = companyId
    $('mgmt-max-branches').value = ownLimit ?? ''
    $('mgmt-max-branches').placeholder = planLimit == null ? 'Plan: unlimited' : 'Plan: ' + planLimit
    $('mgmt-br-list').innerHTML = '<div style="color:var(--fg3);font-size:13px;">Loading…</div>'
    try {
      const r = await apiFetch(`/${companyId}/branches`)
      BR = r.branches
      const u = r.usage
      $('mgmt-br-usage').textContent = `${u.active} of ${u.limit == null ? 'unlimited' : u.limit}` + (u.limit != null && u.active > u.limit ? ' (over the limit — no new branches)' : '')
      const full = u.limit != null && u.active >= u.limit
      $('mgmt-br-add').disabled = full; $('mgmt-br-add').style.opacity = full ? '.45' : ''; $('mgmt-br-add').title = full ? 'Limit reached: raise the branch limit for this client first' : ''
      $('mgmt-br-list').innerHTML = BR.map(b => `
        <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;${b.is_active ? '' : 'opacity:.6;'}">
          <span class="badge badge-blue" style="min-width:44px;justify-content:center;">${esc(b.code)}</span>
          <div style="flex:1;min-width:0;">
            <div style="font-weight:600;">${esc(b.name)}${b.is_main ? ' <span class="badge badge-green" style="margin-left:4px;">Main</span>' : ''}${b.is_active ? '' : ' <span class="badge badge-amber" style="margin-left:4px;">Inactive</span>'}</div>
            <div style="font-size:11px;color:var(--fg3);">${esc([b.emirate, b.phone, b.users + ' staff'].filter(Boolean).join(' · '))}</div>
          </div>
          <button class="btn btn-secondary btn-sm" onclick="SABranches.open(${b.id})">Edit</button>
          ${b.is_main ? '' : `<button class="btn btn-secondary btn-sm" onclick="SABranches.toggle(${b.id}, ${b.is_active ? 0 : 1})">${b.is_active ? 'Deactivate' : 'Activate'}</button>`}
        </div>`).join('')
    } catch (e) { $('mgmt-br-list').innerHTML = `<div style="color:var(--red);font-size:13px;">${esc(errMsg(e))}</div>` }
  }

  const BF = { name: 'sbm-name', code: 'sbm-code', emirate: 'sbm-emirate', phone: 'sbm-phone', address: 'sbm-address', trn: 'sbm-trn', trade_license: 'sbm-license' }
  function openBranch(id) {
    brEditId = id
    const b = id ? BR.find(x => x.id === id) : null
    $('sbm-title').textContent = b ? 'Edit Branch' : 'Add Branch'
    for (const [k, el] of Object.entries(BF)) $(el).value = b ? (b[k] || '') : ''
    openModal('sa-branch-modal')
  }
  async function saveBranch() {
    const body = {}; for (const [k, el] of Object.entries(BF)) body[k] = $(el).value.trim()
    body.code = body.code.toUpperCase()
    if (!body.name) return showToast('Give the branch a name')
    if (!/^[A-Z0-9]{2,10}$/.test(body.code)) return showToast('The code needs 2–10 letters or numbers')
    const btn = $('sbm-save'); btn.disabled = true
    try {
      await apiFetch(brEditId ? `/${CO}/branches/${brEditId}` : `/${CO}/branches`, { method: brEditId ? 'PATCH' : 'POST', body: JSON.stringify(body) })
      closeModal('sa-branch-modal'); showToast(brEditId ? 'Branch updated' : 'Branch added')
      await reload()
    } catch (e) { showToast(errMsg(e)) } finally { btn.disabled = false }
  }
  async function toggleBranch(id, on) {
    try { await apiFetch(`/${CO}/branches/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active: !!on }) }); showToast(on ? 'Branch activated' : 'Branch deactivated'); await reload() }
    catch (e) { showToast(errMsg(e)) }
  }
  async function reload() {
    const c = (typeof companies !== 'undefined' ? companies : []).find(x => x.id === CO)
    await loadFor(CO, $('mgmt-max-branches').value === '' ? null : Number($('mgmt-max-branches').value), c ? c.planMaxBranches : null)
    if (c) c.branches = BR.filter(b => b.is_active).length
  }

  // value for saveManageCompany(): '' → back to the plan's limit
  window.mgmtMaxBranches = () => { const el = $('mgmt-max-branches'); return el ? (el.value === '' ? null : parseInt(el.value)) : undefined }

  window.SABranches = { loadFor, open: openBranch, save: saveBranch, toggle: toggleBranch }

  // Open a client's ERP in the "Company ERP" tab (the app around this page switches to it, on "All branches")
  window.openClientDashboard = id => {
    const c = (typeof companies !== 'undefined' ? companies : []).find(x => x.id === id)
    if (window.parent === window) return showToast('Open the Super Admin from the main app to preview a client')
    window.parent.postMessage({ type: 'tg-preview', cid: id, name: c ? c.name : '' }, window.location.origin)
  }

  function start() { loadPlans() }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
