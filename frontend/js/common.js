// === Announcement Bar Slider ===

function initAnnouncementSlider() {

  const slides = document.querySelectorAll('.announcement-slide');

  if (!slides.length) return;

  let current = 0;

  setInterval(() => {

    slides[current].classList.remove('active');

    current = (current + 1) % slides.length;

    slides[current].classList.add('active');

  }, 3000);

}

// === Search ===

// Full search implementation is in modern-search.js

// Keep behavior out of HTML event attributes so a strict script CSP can apply.
document.addEventListener('submit', event => {
  if (event.target.matches('.newsletter-form')) event.preventDefault();
}, true);

// One capture listener handles fallback behavior for images rendered later.
document.addEventListener('error', event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || image.dataset.imageFallbackDone) return;
  const fallback = image.dataset.imageFallback;
  if (!fallback) return;
  image.dataset.imageFallbackDone = 'true';
  if (fallback === 'cart') {
    image.style.display = 'none';
    if (image.nextElementSibling) image.nextElementSibling.style.display = 'flex';
  } else {
    image.src = typeof window.productImageUrl === 'function'
      ? window.productImageUrl(null)
      : '/images/product-placeholder.svg';
  }
}, true);

// === Cart Sidebar (UPDATED) ===

function initCart(retryCount = 0) {

  const cartBtn = document.getElementById('cartBtn');

  const cartOverlay = document.getElementById('cartOverlay');

  const cartSidebar = document.getElementById('cartSidebar');

  const cartClose = document.getElementById('cartClose');

  if (!cartBtn || !cartOverlay || !cartSidebar || !cartClose) {

    if (retryCount < 5) {

      // Retry up to 5 times (max 2.5 s) in case elements load slightly later

      setTimeout(() => initCart(retryCount + 1), 500);

    } else {

      console.warn('initCart: Cart elements not found on this page — skipping initialization.');

    }

    return;

  }

  function openCart() {

    const nav = document.getElementById('mainNav');
    const mobileOverlay = document.getElementById('mobileOverlay');
    const menuBtn = document.getElementById('mobileMenuBtn');
    if (nav && nav.classList.contains('active')) {
      nav.classList.remove('active');
      if (mobileOverlay) mobileOverlay.classList.remove('active');
      if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
      document.body.classList?.remove('mobile-nav-open');
    }

    // TRIGGER UI UPDATE ON OPEN

    if (typeof updateCartCount === 'function') updateCartCount();

    if (typeof renderCartSidebar === 'function') renderCartSidebar();

    cartOverlay.classList.add('active');

    cartSidebar.classList.add('active');

    document.body.style.overflow = 'hidden';

    cartClose.focus();

  }

  function closeCart(returnFocus = true) {

    cartOverlay.classList.remove('active');

    cartSidebar.classList.remove('active');

    document.body.style.overflow = '';

    if (returnFocus) cartBtn.focus();

  }

  cartBtn.addEventListener('click', openCart);

  cartOverlay.addEventListener('click', () => closeCart(true));

  cartClose.addEventListener('click', () => closeCart(true));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && cartSidebar.classList.contains('active')) {
      closeCart(true);
    }
  });

}

// === Mobile Drawer Sync Helpers ===

function syncDrawerCartBadge() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  const cart = typeof getCart === 'function' ? getCart() : [];
  const totalQty = cart.reduce((sum, item) => sum + (item.quantity || 1), 0);
  document.querySelectorAll('.drawer-cart-badge').forEach(el => {
    el.textContent = String(totalQty);
    el.style.display = totalQty > 0 ? 'inline-flex' : 'none';
  });
}

function syncDrawerAccountLink() {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
  const link = document.getElementById('mobileDrawerAccountLink');
  if (!link) return;
  let token = null;
  let user = null;
  try {
    if (typeof localStorage !== 'undefined') {
      token = localStorage.getItem('bg_token');
      user = JSON.parse(localStorage.getItem('bg_user'));
    }
  } catch { }
  const label = link.querySelector('.mobile-drawer-account-label');
  if (token) {
    const firstName = (user && user.name ? user.name : 'Account').split(' ')[0];
    link.setAttribute('href', 'dashboard');
    if (label) label.textContent = `My Account (${firstName})`;
  } else {
    link.setAttribute('href', 'login');
    if (label) label.textContent = 'Sign In / Register';
  }
}

function syncDrawerActiveRoute(nav) {
  if (typeof window === 'undefined' || !window.location || typeof nav.querySelectorAll !== 'function') return;
  const pathSeg = (window.location.pathname || '').split('/').pop()?.replace(/\.html$/i, '') || 'index';
  const currentParams = new URLSearchParams(window.location.search || '');
  const currentCollection = currentParams.get('collection');

  const markFirstMatch = (links) => {
    let matched = false;
    links.forEach(link => {
      link.classList.remove('nav-link-active');
      if (typeof link.removeAttribute === 'function') link.removeAttribute('aria-current');
      if (matched) return;
      const href = link.getAttribute('href') || '';
      if (!href || href.startsWith('http')) return;
      try {
        const target = new URL(href, window.location.origin || 'http://localhost');
        const targetSeg = target.pathname.split('/').pop()?.replace(/\.html$/i, '') || 'index';
        if (targetSeg !== pathSeg) return;
        if (pathSeg === 'collections') {
          const targetCol = target.searchParams.get('collection') || 'all';
          const effectiveCurrent = currentCollection || 'all';
          if (targetCol !== effectiveCurrent) return;
        }
        link.classList.add('nav-link-active');
        link.setAttribute('aria-current', 'page');
        matched = true;
      } catch { }
    });
  };

  markFirstMatch(nav.querySelectorAll('.nav-list a.nav-link'));
  markFirstMatch(nav.querySelectorAll('.mobile-drawer-extras a.mobile-drawer-link'));
}

// === Mobile Menu ===

function initMobileMenu() {

  const menuBtn = document.getElementById('mobileMenuBtn');

  const nav = document.getElementById('mainNav');

  const overlay = document.getElementById('mobileOverlay');

  if (!menuBtn || !nav) return;

  const isBrowserDom = typeof document.documentElement !== 'undefined';

  menuBtn.setAttribute('aria-controls', 'mainNav');
  menuBtn.setAttribute('aria-expanded', 'false');

  function syncDrawerQuickState() {
    if (!isBrowserDom) return;
    syncDrawerCartBadge();
    if (typeof syncDrawerAccountLink === 'function') syncDrawerAccountLink();
    syncDrawerActiveRoute(nav);
  }

  function openMenu() {

    if (isBrowserDom) {
      const cartSidebar = document.getElementById('cartSidebar');
      const cartOverlay = document.getElementById('cartOverlay');
      if (cartSidebar) cartSidebar.classList.remove('active');
      if (cartOverlay) cartOverlay.classList.remove('active');
    }

    nav.classList.add('active');
    menuBtn.setAttribute('aria-expanded', 'true');

    if (overlay) overlay.classList.add('active');

    document.body.style.overflow = 'hidden';
    document.body.classList?.add('mobile-nav-open');

    syncDrawerQuickState();

    nav.querySelector('.nav-close-btn button')?.focus();

  }

  function closeMenu(options = {}) {

    nav.classList.remove('active');
    menuBtn.setAttribute('aria-expanded', 'false');

    if (overlay) overlay.classList.remove('active');

    document.body.style.overflow = '';
    document.body.classList?.remove('mobile-nav-open');

    if (options.returnFocus !== false) {
      menuBtn.focus();
    }

  }

  menuBtn.addEventListener('click', openMenu);

  if (overlay) overlay.addEventListener('click', () => closeMenu());

  if (isBrowserDom) {
    const header = document.getElementById('mainHeader');
    if (header) {
      header.addEventListener('click', (e) => {
        if (!nav.classList.contains('active')) return;
        if (nav.contains(e.target) || menuBtn.contains(e.target)) return;
        closeMenu();
      });
    }
  }

  // Keep keyboard focus inside the open drawer and release it on Escape.
  document.addEventListener('keydown', function(e) {
    if (!nav.classList.contains('active')) return;
    if (e.key === 'Escape') {
      closeMenu();
      return;
    }
    if (e.key === 'Tab') {
      const controls = [...nav.querySelectorAll('a[href], button:not(:disabled)')].filter(control => control.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (!first) return;
      if (typeof nav.contains === 'function' && !nav.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
        return;
      }
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 768 && nav.classList.contains('active')) closeMenu({ returnFocus: false });
  });

  // Inject a close (X) button & drawer brand header at top of nav sidebar
  if (!nav.querySelector('.nav-close-btn')) {
    const closeDiv = document.createElement('div');
    closeDiv.className = 'nav-close-btn';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close menu');
    closeBtn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
    closeBtn.addEventListener('click', () => closeMenu());
    // Keep closeBtn as children[0] for storefront-mobile.test.js focus assertion
    closeDiv.appendChild(closeBtn);
    if (isBrowserDom) {
      const brand = document.createElement('div');
      brand.className = 'mobile-drawer-brand';
      brand.innerHTML = '<span class="mobile-drawer-brand-title">BrainyGrasp</span><span class="mobile-drawer-brand-sub">Explore &amp; Shop</span>';
      closeDiv.appendChild(brand);
    }
    nav.insertBefore(closeDiv, nav.firstChild);
  }

  // Inject structured Quick Access links inside mobile drawer (hidden on desktop via CSS)
  if (isBrowserDom && !nav.querySelector('.mobile-drawer-extras')) {
    const extras = document.createElement('div');
    extras.className = 'mobile-drawer-extras';
    extras.innerHTML = `
      <div class="mobile-drawer-section-label">Quick Access</div>
      <a href="index" class="mobile-drawer-link">
        <span class="mobile-drawer-link-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5L12 3l9 7.5"></path><path d="M5 10v10h14V10"></path></svg>
          <span>Home</span>
        </span>
      </a>
      <a href="gift-finder" class="mobile-drawer-link">
        <span class="mobile-drawer-link-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 12 20 22 4 22 4 12"></polyline><rect x="2" y="7" width="20" height="5"></rect><line x1="12" y1="22" x2="12" y2="7"></line><path d="M12 7H7.5a2.5 2.5 0 1 1 0-5C11 2 12 7 12 7z"></path><path d="M12 7h4.5a2.5 2.5 0 1 0 0-5C13 2 12 7 12 7z"></path></svg>
          <span>Gift Finder</span>
        </span>
      </a>
      <a href="cart" class="mobile-drawer-link">
        <span class="mobile-drawer-link-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path><line x1="3" y1="6" x2="21" y2="6"></line><path d="M16 10a4 4 0 0 1-8 0"></path></svg>
          <span>My Cart</span>
        </span>
        <span class="drawer-cart-badge" style="display:none;">0</span>
      </a>
      <a href="login" id="mobileDrawerAccountLink" class="mobile-drawer-link">
        <span class="mobile-drawer-link-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
          <span class="mobile-drawer-account-label">Sign In / Register</span>
        </span>
      </a>
      <a href="rewards" class="mobile-drawer-link">
        <span class="mobile-drawer-link-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="6"></circle><path d="M15.477 12.89L17 22l-5-3-5 3 1.523-9.11"></path></svg>
          <span>Rewards</span>
        </span>
      </a>
      <a href="blogs" class="mobile-drawer-link">
        <span class="mobile-drawer-link-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path></svg>
          <span>Blogs</span>
        </span>
      </a>
      <a href="faqs" class="mobile-drawer-link">
        <span class="mobile-drawer-link-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
          <span>FAQs &amp; Help</span>
        </span>
      </a>
      <a href="about" class="mobile-drawer-link">
        <span class="mobile-drawer-link-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
          <span>About Us</span>
        </span>
      </a>
      <a href="https://wa.me/919677406373" target="_blank" rel="noopener noreferrer" class="mobile-drawer-link mobile-drawer-link-wa">
        <span class="mobile-drawer-link-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path></svg>
          <span>WhatsApp Support</span>
        </span>
      </a>
    `;
    nav.appendChild(extras);
    extras.querySelectorAll('a').forEach(link => {
      link.addEventListener('click', () => closeMenu({ returnFocus: false }));
    });
  }

  // Mega-menu items: first tap opens dropdown, second tap navigates to page.
  document.querySelectorAll('.nav-item.has-mega .nav-link').forEach(link => {
    if (isBrowserDom) link.setAttribute('aria-expanded', 'false');
    link.addEventListener('click', (e) => {
      if (window.innerWidth <= 768) {
        const navItem = link.closest('.nav-item');
        if (navItem.classList.contains('open')) {
          // Already open — let the browser navigate to the href
          closeMenu({ returnFocus: false });
          return;
        }
        // First tap — open the mega dropdown, don't navigate
        e.preventDefault();
        // Close any other open mega menus
        document.querySelectorAll('.nav-item.has-mega.open').forEach(item => {
          if (item !== navItem) {
            item.classList.remove('open');
            item.querySelector('.nav-link')?.setAttribute('aria-expanded', 'false');
          }
        });
        navItem.classList.add('open');
        link.setAttribute('aria-expanded', 'true');
      }
    });
  });

  // Non-mega nav items — navigate and close the menu
  document.querySelectorAll('.nav-item:not(.has-mega) .nav-link').forEach(link => {
    link.addEventListener('click', () => {
      closeMenu({ returnFocus: false });
    });
  });

  // Links inside mega-menu dropdowns — navigate and close menu
  document.querySelectorAll('.mega-menu a').forEach(link => {
    link.addEventListener('click', () => {
      closeMenu({ returnFocus: false });
    });
  });

  syncDrawerQuickState();

}

// === Sticky Header ===

function initStickyHeader() {

  const header = document.getElementById('mainHeader');

  if (!header) return;

  window.addEventListener('scroll', () => {

    if (window.scrollY > 100) {

      header.classList.add('scrolled');

    } else {

      header.classList.remove('scrolled');

    }

  });

}

// === Back to Top ===

function initBackToTop() {

  const btn = document.getElementById('backToTop');

  if (!btn) return;

  window.addEventListener('scroll', () => {

    if (window.scrollY > 500) {

      btn.classList.add('visible');

    } else {

      btn.classList.remove('visible');

    }

  });

  btn.addEventListener('click', () => {

    window.scrollTo({ top: 0, behavior: 'smooth' });

  });

}

// === Essential Cart Functions ===

function getCart() {
  try {
    return JSON.parse(localStorage.getItem('bg_cart')) || [];
  } catch (e) {
    return [];
  }
}

// All mutations go through the durable queue, including removals and clear.
function syncCartToDB() { return window.CartSync.sync(); }
window.syncCartToDB = syncCartToDB;

function addToCart(item) {
  window.CartSync.edit(cart => {
    const existing = cart.find(entry => Number(entry.id) === Number(item.id));
    if (existing) existing.quantity = Math.min(100, (existing.quantity || 1) + 1);
    else cart.push({ ...item, quantity: 1 });
    return cart;
  });
}
function removeFromCart(itemId) {
  window.CartSync.edit(cart => cart.filter(item => Number(item.id) !== Number(itemId)));
}
function getCartTotal() {
  return getCart().reduce((total, item) => total + item.price * (item.quantity || 1), 0);
}
function updateQuantityInCart(itemId, delta) {
  window.CartSync.edit(cart => {
    const item = cart.find(entry => Number(entry.id) === Number(itemId));
    if (item) item.quantity = Math.min(100, Math.max(1, (item.quantity || 1) + delta));
    return cart;
  });
}
window.getCart = getCart;
window.addToCart = addToCart;
window.removeFromCart = removeFromCart;
window.getCartTotal = getCartTotal;
window.updateQuantityInCart = updateQuantityInCart;

// === escapeHTML — shared XSS-safe string encoder ===
// Shared XSS-safe string encoder; available to all pages that load common.js
function escapeHTML(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}
window.escapeHTML = escapeHTML;

// === Clear Cart ===
function clearCart() {
  window.CartSync.edit(() => []);
}
window.clearCart = clearCart;

// === Cart Count Update (local fallback only) ===

// Guard: auth-unified.js defines the full DB-aware version and should take priority.

// This version is only used when auth-unified.js is NOT loaded on the page.

if (typeof updateCartCount === 'undefined') {

  window.updateCartCount = function updateCartCount() {

    const cart = getCart();

    const totalItems = cart.reduce((total, item) => total + (item.quantity || 1), 0);

    // Update all cart count elements

    const countEls = document.querySelectorAll('.cart-count');

    countEls.forEach(el => {

      el.textContent = totalItems;

      // Hide badge when cart is empty

      el.style.display = totalItems > 0 ? 'flex' : 'none';

      // Add animation

      el.style.transform = 'scale(1.2)';

      setTimeout(() => el.style.transform = 'scale(1)', 200);

    });

    syncDrawerCartBadge();

    // Update cart sidebar if open

    const cartSidebar = document.getElementById('cartSidebar');

    if (cartSidebar && cartSidebar.classList.contains('active')) {

      renderCartSidebar();

    }

  };

}

// === Render Cart Sidebar ===

function renderCartSidebar() {

  syncDrawerCartBadge();

  const cart = getCart();

  const cartItems = document.getElementById('cartItems');

  const cartTotal = document.getElementById('cartTotal');

  const cartEmpty = document.getElementById('cartEmpty');

  if (!cartItems) return;

  // Update item count label
  const countLabel = document.getElementById('cartItemCount');
  if (countLabel) {
    const totalQty = cart.reduce((s, i) => s + (i.quantity || 1), 0);
    countLabel.textContent = totalQty;
  }

  // Update free shipping bar
  const total = cart.reduce((sum, item) => sum + (item.price * (item.quantity || 1)), 0);
  const SHIPPING_THRESHOLD = 999;
  const shippingFill = document.getElementById('shippingBarFill');
  const shippingMsg = document.getElementById('shippingBarMsg');
  if (shippingFill && shippingMsg) {
    const pct = Math.min((total / SHIPPING_THRESHOLD) * 100, 100);
    shippingFill.style.width = pct + '%';
    if (total >= SHIPPING_THRESHOLD) {
      shippingMsg.innerHTML = '<strong>🎉 You unlocked FREE shipping!</strong>';
    } else {
      const left = SHIPPING_THRESHOLD - total;
      shippingMsg.innerHTML = `Add <strong>₹${left}</strong> more for FREE shipping!`;
    }
  }

  if (cart.length === 0) {

    if (cartEmpty) cartEmpty.style.display = 'flex';

    cartItems.innerHTML = '';

    if (cartTotal) cartTotal.textContent = '₹0';

  } else {

    if (cartEmpty) cartEmpty.style.display = 'none';

    cartItems.innerHTML = cart.map(item => `

      <div class="cart-item">

        ${item.image
        ? `<img class="cart-item-img" src="${escapeHTML(item.image)}" alt="${escapeHTML(item.name)}" data-image-fallback="cart">`
        : ''}
        <div class="cart-item-img-placeholder" style="${item.image ? 'display:none' : ''}">🧸</div>

        <div class="cart-item-body">

          <div class="cart-item-name">${escapeHTML(item.name)}</div>

          <div class="cart-item-price">₹${item.price}</div>

          <div class="cart-item-actions">
            <button class="quantity-btn minus" data-id="${item.id}">−</button>
            <span class="quantity">${item.quantity || 1}</span>
            <button class="quantity-btn plus" data-id="${item.id}">+</button>
            <button class="remove-btn" data-id="${item.id}" title="Remove">×</button>
          </div>

        </div>

      </div>

    `).join('');

    if (cartTotal) cartTotal.textContent = `₹${total}`;

  }

}

// === Cart Sidebar Button Handlers ===
// Delegated listener for +/−/× buttons rendered inside #cartItems by renderCartSidebar().
// Must be initialised once — handles all dynamically rendered buttons.

function initCartSidebarActions() {

  document.addEventListener('click', function (e) {

    // ── Quantity minus ─────────────────────────────────────────────────

    const minusBtn = e.target.closest('#cartItems .quantity-btn.minus');

    if (minusBtn) {

      const id = parseInt(minusBtn.dataset.id, 10);

      if (!isNaN(id) && typeof updateQuantityInCart === 'function') updateQuantityInCart(id, -1);

      if (typeof renderCartSidebar === 'function') renderCartSidebar();

      return;

    }

    // ── Quantity plus ──────────────────────────────────────────────────

    const plusBtn = e.target.closest('#cartItems .quantity-btn.plus');

    if (plusBtn) {

      const id = parseInt(plusBtn.dataset.id, 10);

      if (!isNaN(id) && typeof updateQuantityInCart === 'function') updateQuantityInCart(id, +1);

      if (typeof renderCartSidebar === 'function') renderCartSidebar();

      return;

    }

    // ── Remove item ────────────────────────────────────────────────────

    const removeBtn = e.target.closest('#cartItems .remove-btn');

    if (removeBtn) {

      const id = parseInt(removeBtn.dataset.id, 10);

      if (!isNaN(id) && typeof removeFromCart === 'function') removeFromCart(id);

      if (typeof renderCartSidebar === 'function') renderCartSidebar();

      return;

    }

  });

}

// === Add to Cart Animation (UPDATED) ===

function initAddToCart() {

  document.addEventListener('click', (e) => {

    if (e.target.closest('.add-to-cart-btn')) {

      const btn = e.target.closest('.add-to-cart-btn');

      // visual feedback

      const originalHTML = btn.innerHTML;

      const originalBg = btn.style.background || '';

      btn.innerHTML = '<i class="fas fa-check"></i> Added!';

      btn.style.background = '#10B981';

      try {

        const card = btn.closest('.product-card');

        let item = null;

        if (card) {

          const id = parseInt(card.dataset.id) || null;

          const name = card.querySelector('.product-name')?.textContent || '';

          const priceAttr = card.dataset.price || card.querySelector('.price-current')?.textContent || '';

          const price = parseInt(String(priceAttr).replace(/\D/g, '')) || 0;

          // Capture image from the card
          const imgEl = card.querySelector('.product-image img, img');
          const image = imgEl ? imgEl.src : '';

          if (id && price > 0) {
            item = { id, name, price, image };
          } else if (id && price === 0) {
            console.warn(`addToCart: product id=${id} has no valid price. Check data-price attribute.`);
          }

        }

        // Add to storage via helper

        if (typeof addToCart === 'function' && item) {

          addToCart(item);

        } else {

          // Fallback UI update

          const countEls = document.querySelectorAll('.cart-count');

          countEls.forEach(el => {

            const n = parseInt(el.textContent) || 0;

            el.textContent = n + 1;

            el.style.transform = 'scale(1.3)';

            setTimeout(() => el.style.transform = 'scale(1)', 200);

          });

        }

        // REFRESH UI IMMEDIATELY

        if (typeof updateCartCount === 'function') updateCartCount();

      } catch (err) {

        console.error('add-to-cart failed', err);

      }

      setTimeout(() => {

        btn.innerHTML = originalHTML || '<i class="fas fa-shopping-bag"></i> Add to Cart';

        btn.style.background = originalBg;

        // Update counters again after animation duration

        if (typeof updateCartCount === 'function') updateCartCount();

      }, 1500);

    }

  });

}

function initCommerceRoutes() {

  // View Cart button → cart
  document.querySelectorAll('.btn-view-cart, .btn-view-cart-modern').forEach(btn => {

    btn.addEventListener('click', () => {

      window.location.href = 'cart';

    });

  });

  // Checkout navigation belongs to auth-unified.js, which awaits cart saves.
}


function initGlobalLinks() {

  document.querySelectorAll('a.logo, a.footer-logo').forEach(link => {

    if (link.getAttribute('href') === '/') link.setAttribute('href', 'index');

  });

  document.querySelectorAll('a.whatsapp-btn, a.whatsapp-float, a.footer-whatsapp').forEach(link => {

    if (link.getAttribute('href') === '#') {

      link.setAttribute('href', 'https://wa.me/919999999999');

      link.setAttribute('target', '_blank');

      link.setAttribute('rel', 'noopener noreferrer');

    }

  });

  document.querySelectorAll('a[href="#help"]').forEach(link => {

    link.setAttribute('href', 'faqs');

  });

  document.querySelectorAll('a[href="#"]').forEach(link => {

    const cls = link.className || '';

    if (cls.includes('btn') || cls.includes('shop') || cls.includes('blog-read-more')) {

      link.setAttribute('href', 'collections');

    }

  });

}

function initAccessibilityBasics() {

  document.querySelectorAll('button:not([type])').forEach(btn => {

    btn.setAttribute('type', 'button');

  });

  const labeledSelectors = [

    ['#mobileMenuBtn', 'Open menu'],

    ['#searchBtn', 'Open search'],

    ['#cartBtn', 'Open cart'],

    ['#cartClose', 'Close cart'],

    ['#searchClose', 'Close search'],

    ['#quickviewClose', 'Close quick view'],

    ['#backToTop', 'Back to top']

  ];

  labeledSelectors.forEach(([selector, label]) => {

    const el = document.querySelector(selector);

    if (el && !el.getAttribute('aria-label')) el.setAttribute('aria-label', label);

  });

}

function initSEOMeta() {

  const map = {

    'index': { title: 'BrainyGrasp | Learning Toys for Kids', desc: 'Shop educational toys for every age group at BrainyGrasp.' },

    'shop-by-age': { title: 'Shop By Age | BrainyGrasp', desc: 'Find age-appropriate toys from infants to 8+ years.' },

    'shop-by-category': { title: 'Shop By Category | BrainyGrasp', desc: 'Browse educational toys by category and learning goals.' },

    'collections': { title: 'Collections | BrainyGrasp', desc: 'Explore bestsellers, new launches, bundles, and gifting picks.' },

    'parents-choice': { title: 'Parents Choice | BrainyGrasp', desc: 'Curated educational toys most loved by parents.' },

    'gift-finder': { title: 'Gift Finder | BrainyGrasp', desc: 'Find the perfect educational gift in a few steps.' },

    'blogs': { title: 'BrainyGrasp Blog', desc: 'Guides and parenting ideas for playful learning.' },

    'faqs': { title: 'FAQs | BrainyGrasp', desc: 'Frequently asked questions about orders, products, and safety.' },

    'rewards': { title: 'Rewards | BrainyGrasp', desc: 'Earn and redeem points with BrainyGrasp rewards.' },

    'about': { title: 'About BrainyGrasp', desc: 'Learn our mission to make learning joyful and practical.' },

    'cart': { title: 'Your Cart | BrainyGrasp', desc: 'Review items in your cart before checkout.' },

  };

  const file = window.location.pathname.split('/').pop() || 'index';

  const data = map[file];

  if (!data) return;

  document.title = data.title;

  let desc = document.querySelector('meta[name="description"]');

  if (!desc) {

    desc = document.createElement('meta');

    desc.setAttribute('name', 'description');

    document.head.appendChild(desc);

  }

  desc.setAttribute('content', data.desc);

}

function initScrollAnimations() {

  const observer = new IntersectionObserver((entries) => {

    entries.forEach(entry => {

      if (entry.isIntersecting) {

        entry.target.classList.add('animate-in');

        observer.unobserve(entry.target);

      }

    });

  }, { threshold: 0.1 });

  document.querySelectorAll('.section-header, .product-card, .age-card, .blog-card, .testimonial-card').forEach(el => {

    observer.observe(el);

  });

}

function initImportantLinks() {

  const toggle = document.getElementById('importantLinksToggle');

  const content = document.getElementById('importantLinksContent');

  if (!toggle || !content) return;

  toggle.addEventListener('click', () => {

    toggle.classList.toggle('collapsed');

    content.classList.toggle('hidden');

  });

}

function initQuickView() {

  const modal = document.getElementById('quickviewModal');

  const overlay = document.getElementById('quickviewOverlay');

  const closeBtn = document.getElementById('quickviewClose');

  if (!modal) return;

  let currentQuickViewItem = null;

  function openQuickView(productInfo) {
    currentQuickViewItem = productInfo;

    const imgEl = document.getElementById('quickviewImg');
    if (imgEl) { imgEl.src = productImageUrl(productInfo.image); imgEl.alt = productInfo.name; }

    const description = modal.querySelector('.quickview-description');
    if (description) description.innerHTML = productDetailsHTML(productInfo);
    const gallery = modal.querySelector('#quickviewThemeGrid');
    if (gallery) {
      const pictures = productInfo.details?.images || [{ src: productInfo.image, label: 'Product' }];
      gallery.innerHTML = pictures.map((picture, index) => `<button type="button" class="theme-btn ${index === 0 ? 'active' : ''}" data-product-image="${catalogEscape(productImageUrl(picture.src))}" aria-label="View ${catalogEscape(picture.label)}"><img src="${catalogEscape(productImageUrl(picture.src))}" alt="${catalogEscape(productInfo.name + ' — ' + picture.label)}"><span>${catalogEscape(picture.label)}</span></button>`).join('');
    }
    const offer = modal.querySelector('.quickview-offer');
    if (offer) { offer.textContent = productInfo.offer || ''; offer.hidden = !productInfo.offer; }
    const addButton = document.getElementById('quickviewAddToCart');
    if (addButton) addButton.disabled = productInfo.stock_quantity === 0;

    const nameEl = document.getElementById('quickviewName');
    if (nameEl) nameEl.textContent = productInfo.name;

    const priceEl = document.getElementById('quickviewPrice');
    if (priceEl) priceEl.innerHTML = `&#8377;${productInfo.price}`;

    const originalEl = document.getElementById('quickviewOriginal');
    if (originalEl) {
      if (productInfo.originalPrice && productInfo.originalPrice !== productInfo.price) {
        originalEl.innerHTML = `&#8377;${productInfo.originalPrice}`;
        originalEl.style.display = '';
      } else {
        originalEl.innerHTML = '';
        originalEl.style.display = 'none';
      }
    }

    const saveEl = document.getElementById('quickviewSave');
    if (saveEl) {
      if (productInfo.save && productInfo.save !== '0%') {
        saveEl.textContent = `Save ${productInfo.save}`;
        saveEl.style.display = '';
      } else {
        saveEl.textContent = '';
        saveEl.style.display = 'none';
      }
    }

    const badgeEl = document.getElementById('quickviewBadge');
    if (badgeEl) {
      badgeEl.textContent = productInfo.badgeText;
      badgeEl.className = `quickview-badge ${productInfo.badgeClass}`;
    }

    const ageEl = document.getElementById('quickviewAge');
    const reviewsEl = document.getElementById('quickviewReviews');

    if (ageEl) ageEl.textContent = `Ages: ${productInfo.age || '3+ Years'}`;

    if (reviewsEl) {
      reviewsEl.hidden = !productInfo.reviews;
      const countEl = reviewsEl.querySelector('.review-count');
      if (countEl) countEl.textContent = `${productInfo.reviews || 0} reviews`;
    }

    const qtyEl = document.getElementById('quickviewQty');
    if (qtyEl) qtyEl.value = 1;

    modal.classList.add('active');
    overlay.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  function closeQuickView() {

    if (!modal.classList.contains('active')) return;

    modal.classList.remove('active');

    overlay.classList.remove('active');

    document.body.style.overflow = '';

  }

  closeBtn.addEventListener('click', closeQuickView);

  overlay.addEventListener('click', closeQuickView);

  modal.querySelector('#quickviewThemeGrid')?.addEventListener('click', event => {
    const button = event.target.closest('[data-product-image]');
    if (!button) return;
    document.getElementById('quickviewImg').src = button.dataset.productImage;
    modal.querySelectorAll('[data-product-image]').forEach(item => item.classList.toggle('active', item === button));
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeQuickView(); });

  document.addEventListener('click', (e) => {
    const card = e.target.closest('.product-card');
    if (card && !e.target.closest('.add-to-cart-btn') && !e.target.closest('.share-btn') && !e.target.closest('.share-dropdown')) {
      const selectedProduct = (window.catalogProducts || []).find(product => String(product.id) === card.dataset.id);
      if (selectedProduct) {
        openQuickView({ ...selectedProduct, badgeText: selectedProduct.badge === 'new' ? 'New Launch' : selectedProduct.badge || '', badgeClass: 'badge-blue' });
        return;
      }
      // Search has its own dialog; do not manufacture a product ID from markup.
      if (!card.dataset.id) return;
      const nameEl = card.querySelector('.product-name');
      const name = nameEl ? nameEl.textContent.trim() : 'Product';

      const imgEl = card.querySelector('img');
      const image = imgEl ? imgEl.src : '';

      const priceEl = card.querySelector('.price-current');
      const priceText = priceEl ? priceEl.textContent.replace('₹', '').trim() : '0';

      const originalPriceEl = card.querySelector('.price-original');
      const originalPriceText = originalPriceEl ? originalPriceEl.textContent.replace('₹', '').trim() : priceText;

      const saveEl = card.querySelector('.price-save');
      const saveText = saveEl ? saveEl.textContent.replace('Save ', '').trim() : '0%';

      const badge = card.querySelector('.adv-badge') || card.querySelector('.product-badge');

      const age = card.querySelector('.product-age-pill')?.textContent.replace('Ages: ', '').trim() || card.dataset.age || '3+ Years';

      const id = parseInt(card.dataset.id, 10) || Date.now();

      const reviewsText = card.querySelector('.review-count')?.textContent || '0 reviews';
      const reviews = parseInt(reviewsText.replace(/\D/g, ''), 10) || 0;

      openQuickView({
        id,
        name: name,
        image: image,
        price: priceText,
        originalPrice: originalPriceText,
        save: saveText,
        age,
        reviews,
        badgeText: badge ? badge.textContent.trim() : 'Bestseller',
        badgeClass: badge ? badge.classList[1] : 'badge-bestseller'
      });
    }
  });

  const qtyMinus = document.querySelector('.qty-minus');

  const qtyPlus = document.querySelector('.qty-plus');

  const qtyInput = document.getElementById('quickviewQty');

  if (qtyMinus && qtyPlus && qtyInput) {

    const newMinus = qtyMinus.cloneNode(true);

    const newPlus = qtyPlus.cloneNode(true);

    qtyMinus.parentNode.replaceChild(newMinus, qtyMinus);

    qtyPlus.parentNode.replaceChild(newPlus, qtyPlus);

    newMinus.addEventListener('click', () => {

      let val = parseInt(qtyInput.value);

      if (val > 1) qtyInput.value = val - 1;

    });

    newPlus.addEventListener('click', () => {

      let val = parseInt(qtyInput.value);

      if (val < 10) qtyInput.value = val + 1;

    });

  }

  const addBtn = document.getElementById('quickviewAddToCart');

  if (addBtn) {

    addBtn.addEventListener('click', () => {

      if (!currentQuickViewItem || typeof addToCart !== 'function') return;

      const qty = parseInt(document.getElementById('quickviewQty')?.value || '1', 10);

      const price = parseInt(String(currentQuickViewItem.price).replace(/\D/g, ''), 10) || 0;

      for (let i = 0; i < qty; i++) {

        addToCart({

          id: currentQuickViewItem.id,

          name: currentQuickViewItem.name,

          price,
          image: currentQuickViewItem.image

        });

      }

      closeQuickView();

    });

  }

}

function initShareDropdown() {

  document.addEventListener('click', (e) => {

    if (!e.target.closest('.product-share')) {

      document.querySelectorAll('.share-dropdown').forEach(d => d.classList.remove('active'));

    }

    if (e.target.closest('.share-btn')) {

      const btn = e.target.closest('.share-btn');

      const shareContainer = btn.closest('.product-share');

      let dropdown = shareContainer.querySelector('.share-dropdown');

      if (!dropdown) {

        dropdown = document.createElement('div');

        dropdown.className = 'share-dropdown active';

        dropdown.innerHTML = `

          <a href="#" class="share-link share-whatsapp"><i class="fab fa-whatsapp"></i></a>

          <a href="#" class="share-link share-facebook"><i class="fab fa-facebook-f"></i></a>

          <a href="#" class="share-link share-instagram"><i class="fab fa-instagram"></i></a>

          <button class="share-link share-copy"><i class="fas fa-link"></i></button>

        `;

        shareContainer.appendChild(dropdown);

      } else {

        dropdown.classList.toggle('active');

      }

    }

  });

}

document.addEventListener('DOMContentLoaded', () => {

  if (typeof initProductGrids === 'function') initProductGrids();

  initAnnouncementSlider();

  if (typeof initHeroSlider === 'function') initHeroSlider();

  if (typeof initTabs === 'function') initTabs();

  if (typeof initSearch === 'function') initSearch();

  initCart();

  initMobileMenu();

  initStickyHeader();

  initBackToTop();

  if (typeof initFAQ === 'function') initFAQ();

  if (typeof initAboutToggle === 'function') initAboutToggle();

  if (typeof initTestimonialsSlider === 'function') initTestimonialsSlider();

  initAddToCart();

  initCartSidebarActions(); // ← wire up sidebar +/−/× buttons

  if (typeof initGiftFinder === 'function') initGiftFinder();

  initImportantLinks();

  initQuickView();

  initShareDropdown();

  initCommerceRoutes();

  initGlobalLinks();

  initAccessibilityBasics();

  initSEOMeta();

  if (typeof initShopByAge === 'function') initShopByAge();

  if (typeof initShopByCategory === 'function') initShopByCategory();

  initMegaNavigation();

  if (typeof initDiscoverySliders === 'function') initDiscoverySliders();

  syncAuthHeader(); // Update header user button based on auth state

  setTimeout(initScrollAnimations, 100);

});

// === Auth Header Sync ===

// Updates #userBtn in the header to show user's name (→ dashboard) when logged in,

// or 'Sign In' (→ login) when logged out.

function syncAuthHeader() {

  const userBtn = document.getElementById('userBtn');

  if (!userBtn) return;

  const token = localStorage.getItem('bg_token');

  let user = null;

  try { user = JSON.parse(localStorage.getItem('bg_user')); } catch { }

  if (token) {

    // Logged in: show first name or 'Account' + dashboard link

    const firstName = (user && user.name ? user.name : 'Account').split(' ')[0];

    userBtn.href = 'dashboard';

    userBtn.title = `Hi, ${firstName} – View Dashboard`;

    userBtn.setAttribute('aria-label', `My Account – ${firstName}`);

    userBtn.innerHTML = `

      <i class="fas fa-user-check" style="color:#C2410C"></i>

      <span class="user-name-label">${escapeHTML(firstName)}</span>

    `;

  } else {

    // Logged out: standard Sign In link

    userBtn.href = 'login';

    userBtn.title = 'Sign In';

    userBtn.setAttribute('aria-label', 'Sign In');

    userBtn.innerHTML = `<i class="fas fa-user"></i>`;

  }

  if (typeof syncDrawerAccountLink === 'function') syncDrawerAccountLink();

}

window.syncAuthHeader = syncAuthHeader;

// Re-sync header auth state and cart count when restoring from browser bfcache
window.addEventListener('pageshow', () => {
  syncAuthHeader();
  if (typeof updateCartCount === 'function') {
    updateCartCount();
  }
});

function initMegaNavigation() {

  document.addEventListener('click', (e) => {

    const el = e.target.closest('.cat-mega-item, .parents-line-item, .mega-card, .mega-card a');

    if (!el) return;

    const anchor = el.tagName === 'A' ? el : el.closest('a');

    const href = anchor ? anchor.getAttribute('href') : null;

    if (!href) return;

    const nav = document.getElementById('mainNav'); if (nav && nav.classList.contains('active')) nav.classList.remove('active');

    const mobileOverlay = document.getElementById('mobileOverlay'); if (mobileOverlay && mobileOverlay.classList.contains('active')) mobileOverlay.classList.remove('active');

    const sidebar = document.getElementById('catFilterSidebar'); if (sidebar && sidebar.classList.contains('active')) sidebar.classList.remove('active');

    document.body.style.overflow = '';

    e.preventDefault();

    let targetUrl = href;

    try {

      const url = new URL(href, window.location.origin);

      if (url.pathname.endsWith('parents-choice') && url.hash) {

        const slug = url.hash.replace('#', '');

        const mapping = {

          foil: 'Foil Fun',

          piece: 'Piece & Play',

          poke: 'Poke-In Art',

          sand: 'Sandeezy',

          snip: 'Snip, Snip!'

        };

        if (mapping[slug]) {

          targetUrl = `shop-by-category?category=${encodeURIComponent(mapping[slug])}`;

        }

      }

    } catch (err) {

      targetUrl = href;

    }

    window.location.href = targetUrl;

  });

}

// === Affiliate Referral Link Tracking ===
function initAffiliateTracking() {
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const ref = urlParams.get('ref');
    if (ref && ref.trim()) {
      const cleanRef = ref.trim().toUpperCase();
      try { localStorage.setItem('bg_ref', cleanRef); } catch {}
      try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('bg_ref', cleanRef); } catch {}
      try { document.cookie = `bg_ref=${encodeURIComponent(cleanRef)}; path=/; SameSite=Lax`; } catch {}
      const apiBase = (window.BG_CONFIG && window.BG_CONFIG.API_BASE) || '';
      fetch(`${apiBase}/api/affiliate/track?ref=${encodeURIComponent(cleanRef)}`).catch(() => {});
    }
  } catch (e) {}
}

document.addEventListener('DOMContentLoaded', () => {
  initAffiliateTracking();
});
