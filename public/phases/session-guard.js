// Loaded first by every ERP / Super Admin page.
//  - Every /api call carries the branch the person chose (X-Branch-Id; saved by the login screen or the branch switcher).
//  - When the server says the sign-in session is gone (expired, signed out elsewhere, password changed, user
//    deactivated), go back to the login page instead of leaving a screen full of errors.
//  - When the chosen branch is no longer allowed (branch closed, user moved), forget it so the login screen asks again.
(function () {
  if (window.__sessionGuard) return
  window.__sessionGuard = true
  const BRANCH_KEY = 'tg_branch'
  const store = () => { try { return window.top.localStorage } catch (e) { return localStorage } }

  // { uid, id }  id = branch id or 'all'
  window.TG_BRANCH = {
    get() { try { return JSON.parse(store().getItem(BRANCH_KEY) || 'null') } catch (e) { return null } },
    set(uid, id) { try { store().setItem(BRANCH_KEY, JSON.stringify({ uid, id })) } catch (e) {} },
    clear() { try { store().removeItem(BRANCH_KEY) } catch (e) {} },
  }

  const _fetch = window.fetch.bind(window)
  const isApi = url => /(^|\/\/[^/]+)\/api\//.test(url)
  let leaving = false
  const restart = () => {
    if (leaving) return
    leaving = true
    try { window.top.location.reload() } catch (e) { window.location.reload() }
  }

  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || ''
    if (isApi(url)) {
      const b = window.TG_BRANCH.get()
      if (b && b.id != null) {
        const headers = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined))
        if (!headers.has('X-Branch-Id')) headers.set('X-Branch-Id', String(b.id))
        init = Object.assign({}, init, { headers })
      }
    }
    const res = await _fetch(input, init)
    if (!isApi(url) || /\/api\/auth\/login/.test(url)) return res
    if (res.status === 401) {
      try { store().removeItem('alnoor_session') } catch (e) {}
      window.TG_BRANCH.clear()
      restart()
    } else if (res.status === 403) {
      try {
        const body = await res.clone().json()
        if (body && body.code === 'branch') { window.TG_BRANCH.clear(); restart() }
      } catch (e) {}
    }
    return res
  }
})()
