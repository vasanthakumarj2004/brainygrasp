/* ============================================================
   modern-search.js – BrainyGrasp Modern Search System
   Handles: Dropdown search overlay, live API autocomplete, highlighting
   ============================================================ */

document.addEventListener('DOMContentLoaded', () => {
    const searchBtn = document.getElementById('searchBtn');
    if (!searchBtn) return;

    if (!document.querySelector('link[href*="search.css"]')) {
        const searchCss = document.createElement('link');
        searchCss.rel = 'stylesheet';
        searchCss.href = 'css/search.css';
        document.head.appendChild(searchCss);
    }

    let searchOverlay = document.getElementById('modernSearchOverlay');
    if (!searchOverlay) {
        searchOverlay = document.createElement('div');
        searchOverlay.className = 'modern-search-overlay';
        searchOverlay.id = 'modernSearchOverlay';
        searchOverlay.innerHTML = `
            <div class="modern-search-container">
                <div class="modern-search-box">
                    <i class="fas fa-search search-icon"></i>
                    <input type="text" id="modernSearchInput" placeholder="Search for toys, games, ages..." autocomplete="off">
                    <button type="button" class="modern-search-close" id="modernSearchClose" aria-label="Close search">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                    </button>
                </div>
                <div class="modern-search-results-area">
                    <div id="modernSearchResults" class="modern-search-results"></div>
                </div>
            </div>
        `;
        document.body.appendChild(searchOverlay);
    }

    const searchClose = document.getElementById('modernSearchClose');
    const searchInput = document.getElementById('modernSearchInput');
    const resultsArea = document.getElementById('modernSearchResults');
    const resultsWrapper = searchOverlay.querySelector('.modern-search-results-area');

    if (!searchClose || !searchInput) return;

    // Ensure popular search suggestions exist when opening search
    let suggestionsArea = document.getElementById('modernSearchSuggestions');
    if (!suggestionsArea && resultsWrapper) {
        suggestionsArea = document.createElement('div');
        suggestionsArea.id = 'modernSearchSuggestions';
        suggestionsArea.className = 'modern-search-suggestions';
        suggestionsArea.innerHTML = `
            <h4>Popular Searches</h4>
            <div class="suggestion-tags">
                <button type="button" class="search-tag">Sentence Safari</button>
                <button type="button" class="search-tag">Mag Clash</button>
                <button type="button" class="search-tag">Educational Toys</button>
                <button type="button" class="search-tag">6+ Years</button>
                <button type="button" class="search-tag">Birthday Gifts</button>
            </div>
        `;
        resultsWrapper.insertBefore(suggestionsArea, resultsArea || null);
    }

    searchBtn.setAttribute('aria-controls', 'modernSearchOverlay');
    searchBtn.setAttribute('aria-expanded', 'false');
    searchOverlay.setAttribute('role', 'dialog');
    searchOverlay.setAttribute('aria-modal', 'true');
    searchOverlay.setAttribute('aria-label', 'Search products');

    const API_BASE = (window.BG_CONFIG && window.BG_CONFIG.API_BASE) || '';

    // Search state
    const searchState = {
        isOpen: false,
        query: '',
        controller: null  // AbortController for in-flight requests
    };

    // Open Search
    searchBtn.addEventListener('click', (e) => {
        e.preventDefault();
        const nav = document.getElementById('mainNav');
        const mobileOverlay = document.getElementById('mobileOverlay');
        const menuBtn = document.getElementById('mobileMenuBtn');
        if (nav && nav.classList.contains('active')) {
            nav.classList.remove('active');
            if (mobileOverlay) mobileOverlay.classList.remove('active');
            if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
            document.body.classList?.remove('mobile-nav-open');
        }
        searchState.isOpen = true;
        searchOverlay.classList.add('active');
        searchBtn.setAttribute('aria-expanded', 'true');
        document.body.style.overflow = 'hidden';
        document.body.classList?.add('search-open');
        setTimeout(() => searchInput.focus(), 100);
    });

    // Close Search
    function closeSearch(returnFocus = true) {
        if (!searchState.isOpen) return;
        searchState.isOpen = false;
        searchOverlay.classList.remove('active');
        searchBtn.setAttribute('aria-expanded', 'false');
        document.body.style.overflow = '';
        document.body.classList?.remove('search-open');
        searchInput.value = '';
        if (resultsArea) resultsArea.innerHTML = '';
        if (suggestionsArea) suggestionsArea.style.display = 'block';
        // Cancel any pending fetch
        if (searchState.controller) {
            searchState.controller.abort();
            searchState.controller = null;
        }
        if (returnFocus) searchBtn.focus();
    }

    searchClose.addEventListener('click', () => closeSearch(true));
    searchOverlay.addEventListener('click', (e) => {
        if (e.target === searchOverlay) closeSearch(true);
    });

    // Close on Escape key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && searchState.isOpen) {
            closeSearch(true);
        }
    });

    // ── Highlight matched text ──────────────────────────────────────────────
    function highlightMatch(text, query) {
        if (!query) return escapeHTML(text);
        const safe = query.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const regex = new RegExp(`(${safe})`, 'gi');
        return escapeHTML(text).replace(
            new RegExp(`(${safe.replace(/&/g,'&amp;').replace(/</g,'&lt;')})`, 'gi'),
            '<span class="search-highlight">$1</span>'
        );
    }

    // XSS-safe — use shared version if common.js loaded it, else local copy
    function escapeHTML(str) {
        if (typeof window.escapeHTML === 'function') return window.escapeHTML(str);
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#x27;');
    }

    // ── Render states ───────────────────────────────────────────────────────
    function showLoading() {
        if (!resultsArea) return;
        resultsArea.innerHTML = `
            <div style="text-align:center; padding: 30px; width:100%; grid-column: 1 / -1;">
                <div class="search-loading-spinner"></div>
                <p style="color:#666; font-family:'Nunito',sans-serif; margin-top:12px;">Searching...</p>
            </div>
        `;
    }

    function showNoResults(query) {
        if (!resultsArea) return;
        resultsArea.innerHTML = `
            <div style="text-align:center; padding: 20px; width:100%; grid-column: 1 / -1;">
                <i class="fas fa-search" style="font-size: 2rem; color: #d1d1e0; margin-bottom: 10px;"></i>
                <p style="color: #666; font-family: 'Nunito', sans-serif;">
                    No products found for "<strong>${escapeHTML(query)}</strong>"
                </p>
            </div>
        `;
    }

    function showError() {
        if (!resultsArea) return;
        resultsArea.innerHTML = `
            <div style="text-align:center; padding: 20px; width:100%; grid-column: 1 / -1;">
                <i class="fas fa-wifi" style="font-size: 2rem; color: #d1d1e0; margin-bottom: 10px;"></i>
                <p style="color: #666; font-family: 'Nunito', sans-serif;">
                    Could not connect to server. Please try again.
                </p>
            </div>
        `;
    }

    // ── Live API Search ─────────────────────────────────────────────────────
    async function performSearch(query) {
        if (!resultsArea) return;

        if (query.length < 2) {
            resultsArea.innerHTML = '';
            if (suggestionsArea) suggestionsArea.style.display = 'block';
            return;
        }

        if (suggestionsArea) suggestionsArea.style.display = 'none';
        showLoading();

        // Cancel previous in-flight request
        if (searchState.controller) searchState.controller.abort();
        searchState.controller = new AbortController();

        try {
            const res = await fetch(
                `${API_BASE}/api/products/search?q=${encodeURIComponent(query)}`,
                { signal: searchState.controller.signal, cache: 'no-store' }
            );

            if (!res.ok) throw new Error(`HTTP ${res.status}`);

            const data = await res.json();
            // Price fields are numeric at the API boundary; coerce and validate
            // them before interpolating them into the result HTML.
            const parsePrice = value => {
                if ((typeof value !== 'number' && typeof value !== 'string') ||
                    (typeof value === 'string' && !value.trim())) return null;
                const parsed = Number(value);
                return Number.isFinite(parsed) ? parsed : null;
            };
            const products = (Array.isArray(data.products) ? data.products : [])
                .map(item => {
                    const price = parsePrice(item?.price);
                    return {
                        ...item,
                        price,
                        original_price: parsePrice(item?.original_price)
                    };
                })
                .filter(item => item.price !== null && item.price > 0);

            if (products.length === 0) {
                showNoResults(query);
                return;
            }

            resultsArea.innerHTML = products.map(item => `
                <a href="search-results?q=${encodeURIComponent(item.name)}" class="search-result-card">
                    <img src="${escapeHTML(item.image || '')}"
                         alt="${escapeHTML(item.name)}"
                         class="search-result-img"
                         data-image-fallback="product">
                    <div class="search-result-info">
                        <h5>${highlightMatch(item.name, query)}</h5>
                        <p>&#8377;${item.price}
                            ${item.original_price !== null && item.original_price > item.price
                                ? `<span style="text-decoration:line-through; color:#999; font-size:0.85em; margin-left:4px;">&#8377;${item.original_price}</span>`
                                : ''}
                        </p>
                        ${item.badge ? `<span style="font-size:0.75em; color:#667eea; font-weight:600;">${escapeHTML(item.badge)}</span>` : ''}
                    </div>
                </a>
            `).join('');

        } catch (err) {
            if (err.name === 'AbortError') return; // Request was intentionally cancelled
            console.error('Search API error:', err);
            showError();
        }
    }

    // ── Debounce ─────────────────────────────────────────────────────────────
    function debounce(func, wait) {
        let timeout;
        return function(...args) {
            clearTimeout(timeout);
            timeout = setTimeout(() => func.apply(this, args), wait);
        };
    }

    // Handle Input — live inline preview while typing
    searchInput.addEventListener('input', debounce((e) => {
        performSearch(e.target.value.trim());
    }, 300));

    // Navigate to search-results page (used by tags + Enter key)
    function navigateToSearch(term) {
        const q = (term || '').trim();
        if (!q) return;
        window.location.href = `search-results?q=${encodeURIComponent(q)}`;
    }

    // Enter key → navigate to full search results page
    searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            navigateToSearch(searchInput.value);
        }
    });

    // Popular-search tag click → navigate to full search results page
    // Use event delegation so this works even if tags are injected dynamically
    document.addEventListener('click', (e) => {
        const tag = e.target.closest('.search-tag');
        if (!tag) return;
        e.preventDefault();
        e.stopPropagation();
        const term = tag.textContent.trim();
        navigateToSearch(term);
    });
});
