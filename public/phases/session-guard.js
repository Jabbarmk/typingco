// Loaded first by every ERP / Super Admin page. When the server says the sign-in session is gone
// (expired, signed out elsewhere, password changed, user deactivated), go back to the login page
// instead of leaving a screen full of errors.
(function () {
  if (window.__sessionGuard) return
  window.__sessionGuard = true
  const _fetch = window.fetch.bind(window)
  let leaving = false
  window.fetch = async function (input, init) {
    const res = await _fetch(input, init)
    if (res.status === 401 && !leaving) {
      const url = typeof input === 'string' ? input : (input && input.url) || ''
      if (/(^|\/\/[^/]+)\/api\//.test(url) && !/\/api\/auth\/login/.test(url)) {
        leaving = true
        try { window.top.localStorage.removeItem('alnoor_session') } catch (e) { try { localStorage.removeItem('alnoor_session') } catch (_) {} }
        try { window.top.location.reload() } catch (e) { window.location.reload() }
      }
    }
    return res
  }
})()
