/* Affiliate Portal Authentication & Guard Module */
const API_BASE = (window.AFF_CONFIG && window.AFF_CONFIG.API_BASE) || '';

function getAffToken() {
  return localStorage.getItem('bg_aff_token');
}

function getAffUser() {
  try {
    return JSON.parse(localStorage.getItem('bg_aff_user')) || null;
  } catch (e) {
    return null;
  }
}

function escapeAffHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function formatOrdinalDay(day) {
  const n = parseInt(day, 10) || 1;
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
}

function checkAuth(requireAuth = true) {
  const token = getAffToken();
  const isLoginPage = window.location.pathname.endsWith('login') || window.location.pathname.endsWith('/affiliate') || window.location.pathname.endsWith('/affiliate/');

  if (requireAuth && !token) {
    if (!isLoginPage) window.location.href = 'login';
    return false;
  }
  if (!requireAuth && token) {
    if (isLoginPage) window.location.href = 'dashboard';
    return false;
  }
  return true;
}

async function loginAffiliate(email, password) {
  const msgEl = document.getElementById('loginMsg');
  const btn = document.getElementById('btnLogin');
  const origHTML = btn ? btn.innerHTML : '';

  if (msgEl) msgEl.style.display = 'none';
  if (btn) { btn.disabled = true; btn.textContent = 'Logging in...'; }

  try {
    const res = await fetch(`${API_BASE}/api/affiliate/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Login failed (HTTP ${res.status})`);
    if (!data.token) throw new Error('Server returned an invalid login response');

    localStorage.setItem('bg_aff_token', data.token);
    localStorage.setItem('bg_aff_user', JSON.stringify(data.affiliate));

    window.location.href = 'dashboard';
  } catch (err) {
    if (msgEl) {
      msgEl.className = 'msg-alert error';
      msgEl.textContent = '❌ ' + (err.message || 'Login failed');
      msgEl.style.display = 'block';
    }
    if (btn) { btn.disabled = false; btn.innerHTML = origHTML || 'Sign In to Dashboard'; }
  }
}

async function logoutAffiliate(force = false) {
  const forced = force === true;
  try {
    const token = getAffToken();
    if (token) {
      const response = await fetch(`${API_BASE}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      if (!forced && !response.ok && response.status !== 401) throw new Error('Unable to sign out');
    }
  } catch {
    if (!forced) { window.alert('Unable to sign out. Check your connection and retry.'); return; }
  }
  localStorage.removeItem('bg_aff_token');
  localStorage.removeItem('bg_aff_user');
  window.location.href = 'login';
}

function initAffDrawer() {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
  const toggleBtn = document.getElementById('mobileToggle');
  const sidebar = document.getElementById('affSidebar') || (typeof document.querySelector === 'function' ? document.querySelector('.aff-sidebar') : null);
  if (!toggleBtn || !sidebar) return;
  if (sidebar.dataset && sidebar.dataset.drawerBound === 'true') return;
  if (sidebar.dataset) sidebar.dataset.drawerBound = 'true';

  let backdrop = document.getElementById('affSidebarBackdrop');
  if (!backdrop && typeof document.createElement === 'function' && document.body) {
    backdrop = document.createElement('div');
    backdrop.id = 'affSidebarBackdrop';
    backdrop.className = 'aff-sidebar-backdrop';
    backdrop.hidden = true;
    document.body.appendChild(backdrop);
  }
  const closeBtn = document.getElementById('affSidebarClose');

  function setDrawerOpen(open, restoreFocus) {
    const isOpen = Boolean(open);
    sidebar.classList.toggle('open', isOpen);
    if (backdrop) {
      backdrop.classList.toggle('open', isOpen);
      backdrop.hidden = !isOpen;
    }
    if (typeof toggleBtn.setAttribute === 'function') {
      toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }
    if (document.body && document.body.classList) {
      document.body.classList.toggle('aff-drawer-open', isOpen);
    }
    if (isOpen) {
      const target = closeBtn || (typeof sidebar.querySelector === 'function' ? sidebar.querySelector('.aff-nav a') : null);
      if (target && typeof target.focus === 'function') {
        try { target.focus({ preventScroll: true }); } catch { target.focus(); }
      }
    } else if (restoreFocus && typeof toggleBtn.focus === 'function') {
      try { toggleBtn.focus({ preventScroll: true }); } catch { toggleBtn.focus(); }
    }
  }

  toggleBtn.addEventListener('click', () => {
    const currentlyOpen = sidebar.classList && typeof sidebar.classList.contains === 'function'
      ? sidebar.classList.contains('open')
      : false;
    setDrawerOpen(!currentlyOpen, false);
  });

  if (closeBtn) {
    closeBtn.addEventListener('click', () => setDrawerOpen(false, true));
  }
  if (backdrop) {
    backdrop.addEventListener('click', () => setDrawerOpen(false, true));
  }
  if (typeof sidebar.querySelectorAll === 'function') {
    sidebar.querySelectorAll('.aff-nav a').forEach(link => {
      link.addEventListener('click', () => setDrawerOpen(false, false));
    });
  }
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && sidebar.classList && typeof sidebar.classList.contains === 'function' && sidebar.classList.contains('open')) {
        setDrawerOpen(false, true);
      }
    });
  }
  if (typeof window !== 'undefined') {
    if (typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(min-width: 769px)');
      const onMediaChange = e => { if (e.matches) setDrawerOpen(false, false); };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMediaChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onMediaChange);
    } else if (typeof window.addEventListener === 'function') {
      window.addEventListener('resize', () => {
        if (window.innerWidth > 768) setDrawerOpen(false, false);
      });
    }
  }
}

window.escapeAffHTML = escapeAffHTML;
window.formatOrdinalDay = formatOrdinalDay;
window.getAffToken = getAffToken;
window.getAffUser = getAffUser;
window.checkAuth = checkAuth;
window.loginAffiliate = loginAffiliate;
window.logoutAffiliate = logoutAffiliate;
window.initAffDrawer = initAffDrawer;
