/**
 * BrainGrasp Admin — Shared utilities (auth, API, formatting)
 */
(function () {
  const TOKEN_KEY = 'adminToken';

  document.addEventListener('error', event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.hasAttribute('data-admin-image-fallback') || image.dataset.fallbackDone) return;
    image.dataset.fallbackDone = 'true';
    image.src = '/images/product-placeholder.svg';
  }, true);

  function apiBase() {
    return (window.BG_ADMIN_CONFIG && window.BG_ADMIN_CONFIG.API_BASE) || '';
  }

  function getToken() {
    return localStorage.getItem(TOKEN_KEY);
  }

  function setToken(token) {
    localStorage.setItem(TOKEN_KEY, token);
  }

  function clearToken() {
    localStorage.removeItem(TOKEN_KEY);
  }

  function isLoginPage() {
    return window.location.pathname.includes('login');
  }

  function requireAuth() {
    if (!getToken() && !isLoginPage()) {
      window.location.href = 'login';
      return false;
    }
    return true;
  }

  function redirectIfAuthenticated() {
    if (getToken() && isLoginPage()) {
      window.location.href = 'dashboard';
    }
  }

  function bindLogout(buttonId) {
    const btn = document.getElementById(buttonId || 'logoutBtn');
    if (!btn) return;
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      try {
        if (getToken()) {
          const response = await fetch(`${apiBase()}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${getToken()}` } });
          if (!response.ok && response.status !== 401) throw new Error('Unable to sign out');
        }
      } catch { showToast('Unable to sign out. Check your connection and retry.', 'error'); return; }
      clearToken();
      window.location.href = 'login';
    });
  }

  function showToast(msg, type, toastId) {
    const el = document.getElementById(toastId || 'toast');
    if (!el) return;
    el.textContent = msg;
    const isErr = type === 'error' || type === 'err';
    el.className = isErr ? 'toast show toast-error err' : 'toast show toast-success ok';
    clearTimeout(el._hideTimer);
    el._hideTimer = setTimeout(() => {
      el.className = 'toast';
    }, 3500);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmt(n) {
    if (n === null || n === undefined) return '0';
    return Number(n).toLocaleString('en-IN');
  }

  function fmtRupee(n) {
    return '₹' + Number(n || 0).toLocaleString('en-IN');
  }

  function fmtDate(d) {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric'
    });
  }

  function animNum(el, target, prefix) {
    if (!el) return;
    let v = 0;
    const step = Math.max(target / 40, 1);
    const timer = setInterval(() => {
      v += step;
      if (v >= target) { v = target; clearInterval(timer); }
      el.textContent = (prefix || '') + Math.floor(v).toLocaleString('en-IN');
    }, 16);
  }

  /**
   * Authenticated fetch against /api/admin/* endpoints.
   * @param {string} path - e.g. '/admin/dashboard' (no /api prefix needed)
   */
  async function adminFetch(path, options) {
    const opts = options || {};
    const headers = Object.assign({}, opts.headers || {});
    const token = getToken();

    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (opts.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const url = `${apiBase()}/api${path.startsWith('/') ? path : '/' + path}`;
    const res = await fetch(url, Object.assign({}, opts, { headers }));

    if (res.status === 401 || res.status === 403) {
      clearToken();
      window.location.href = 'login';
      throw new Error('Session expired');
    }

    return res;
  }

  /** Public fetch for login (no auth header). */
  async function publicFetch(path, options) {
    const opts = options || {};
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    const url = `${apiBase()}/api${path.startsWith('/') ? path : '/' + path}`;
    return fetch(url, Object.assign({}, opts, { headers }));
  }

  function initMobileNav() {
    if (typeof document === 'undefined') return;
    const sidebar = document.getElementById('adminSidebar') || document.querySelector('.sidebar');
    if (!sidebar || sidebar.dataset.mobileNavBound === 'true') return;
    sidebar.dataset.mobileNavBound = 'true';
    if (!sidebar.id) sidebar.id = 'adminSidebar';

    let mobileBar = document.querySelector('.admin-mobile-bar');
    let toggleBtn = document.getElementById('adminMenuToggle');
    if (!mobileBar && typeof document.createElement === 'function') {
      mobileBar = document.createElement('header');
      mobileBar.className = 'admin-mobile-bar';
      mobileBar.innerHTML =
        '<button type="button" class="admin-hamburger-btn" id="adminMenuToggle" aria-label="Open navigation menu" aria-expanded="false" aria-controls="adminSidebar"><i class="fas fa-bars" aria-hidden="true"></i></button>' +
        '<div class="admin-mobile-brand"><i class="fas fa-brain" aria-hidden="true"></i><span>BrainGrasp Admin</span></div>' +
        '<div class="admin-mobile-avatar" aria-hidden="true">A</div>';
      const parent = sidebar.parentElement || document.body;
      if (parent) parent.insertBefore(mobileBar, sidebar.nextSibling);
      toggleBtn = document.getElementById('adminMenuToggle');
    }

    let backdrop = document.getElementById('adminSidebarBackdrop');
    if (!backdrop && typeof document.createElement === 'function' && document.body) {
      backdrop = document.createElement('div');
      backdrop.id = 'adminSidebarBackdrop';
      backdrop.className = 'admin-sidebar-backdrop';
      backdrop.hidden = true;
      document.body.appendChild(backdrop);
    }

    let closeBtn = document.getElementById('adminSidebarClose');
    if (!closeBtn && typeof document.createElement === 'function') {
      const logo = sidebar.querySelector('.logo, .sidebar-logo');
      if (logo) {
        closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.id = 'adminSidebarClose';
        closeBtn.className = 'admin-sidebar-close';
        closeBtn.setAttribute('aria-label', 'Close navigation menu');
        closeBtn.innerHTML = '<i class="fas fa-times" aria-hidden="true"></i>';
        logo.appendChild(closeBtn);
      }
    }

    if (!toggleBtn) return;

    function setOpen(open, restoreFocus) {
      const isOpen = Boolean(open);
      sidebar.classList.toggle('open', isOpen);
      if (backdrop) {
        backdrop.classList.toggle('open', isOpen);
        backdrop.hidden = !isOpen;
      }
      toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      if (document.body) {
        document.body.classList.toggle('admin-drawer-open', isOpen);
      }
      if (isOpen) {
        const focusTarget = closeBtn || sidebar.querySelector('nav a');
        if (focusTarget && typeof focusTarget.focus === 'function') {
          try { focusTarget.focus({ preventScroll: true }); } catch { focusTarget.focus(); }
        }
      } else if (restoreFocus && typeof toggleBtn.focus === 'function') {
        try { toggleBtn.focus({ preventScroll: true }); } catch { toggleBtn.focus(); }
      }
    }

    toggleBtn.addEventListener('click', () => {
      setOpen(!sidebar.classList.contains('open'), false);
    });

    if (closeBtn) {
      closeBtn.addEventListener('click', () => setOpen(false, true));
    }
    if (backdrop) {
      backdrop.addEventListener('click', () => setOpen(false, true));
    }
    sidebar.querySelectorAll('nav a').forEach(link => {
      link.addEventListener('click', () => setOpen(false, false));
    });

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && sidebar.classList.contains('open')) {
        event.stopPropagation();
        setOpen(false, true);
      }
    });

    if (typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(min-width: 901px)');
      const onMediaChange = event => { if (event.matches) setOpen(false, false); };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMediaChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onMediaChange);
    } else {
      window.addEventListener('resize', () => {
        if (window.innerWidth > 900) setOpen(false, false);
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMobileNav);
  } else {
    initMobileNav();
  }

  window.AdminApp = {
    apiBase,
    getToken,
    setToken,
    clearToken,
    isLoginPage,
    requireAuth,
    redirectIfAuthenticated,
    bindLogout,
    initMobileNav,
    showToast,
    esc,
    fmt,
    fmtRupee,
    fmtDate,
    animNum,
    adminFetch,
    publicFetch
  };
})();
