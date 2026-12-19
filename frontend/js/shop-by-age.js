// === Shop By Age Filtering & Sorting ===
let refreshAgeProducts;

function normalizeAgeParam(raw) {
  if (!raw) return null;
  const val = String(raw).trim().toLowerCase();
  if (val === '0-3' || val === '0-2') return '0-3';
  if (val === '3+' || val === '2-4' || val === '4-6') return '3+';
  if (val === '6+' || val === '6-8') return '6+';
  if (val === '8+') return '8+';
  return null;
}

const AGE_COPY = {
  '0-3': { title: 'Toys for 0–3 Years', subtitle: 'Sensory and early discovery play built for tiny hands.' },
  '3+': { title: 'Toys for 3+ Years', subtitle: 'Hands-on building, reading, and creative learning for growing minds.' },
  '6+': { title: 'Toys for 6+ Years', subtitle: 'Logic, language, and skill-building games for curious learners.' },
  '8+': { title: 'Toys for 8+ Years', subtitle: 'Strategy and STEM-inspired play for older kids and families.' },
};

function initShopByAge() {
  if (refreshAgeProducts) { refreshAgeProducts(); return; }

  const shopByAgeLink = document.querySelector('a[href="#shopByAge"]');
  if (shopByAgeLink) {
    shopByAgeLink.addEventListener('click', (e) => {
      e.preventDefault();
      const section = document.getElementById('shopByAge');
      if (section) {
        const headerOffset = 80;
        const offsetPosition = section.getBoundingClientRect().top + window.pageYOffset - headerOffset;
        window.scrollTo({ top: offsetPosition, behavior: 'smooth' });
        const nav = document.getElementById('mainNav');
        if (nav && nav.classList.contains('active')) nav.classList.remove('active');
      }
    });
  }

  const grid = document.getElementById('shopByAgeGrid');
  if (!grid) return;

  const titleEl = document.getElementById('ageDynamicTitle');
  const subtitleEl = document.getElementById('ageDynamicSubtitle');
  const countEl = document.getElementById('shopByAgeCount');
  const filterSidebar = document.getElementById('filterSidebar');
  const urlParams = new URLSearchParams(window.location.search);

  let uniqueProducts = Array.from(new Map((window.catalogProducts || []).map(item => [item.id, item])).values());
  let currentFilters = {
    ageGroup: normalizeAgeParam(urlParams.get('age')),
    minPrice: null,
    maxPrice: null,
  };
  let currentSort = 'default';

  function createCheckboxes(containerId, items, filterType) {
    const container = document.getElementById(containerId);
    if (!container) return;
    if (!items.length) {
      container.innerHTML = '<p style="font-size:13px;color:#64748b;margin:0;">No options available</p>';
      return;
    }
    const selected = new Set(Array.from(container.querySelectorAll('input:checked')).map(input => input.value));
    container.innerHTML = items.map(item => `
      <label class="filter-checkbox">
        <input type="checkbox" value="${catalogEscape(item)}" data-filter-type="${filterType}" ${selected.has(item) ? 'checked' : ''}>
        <span class="checkmark"></span> ${catalogEscape(item)}
      </label>
    `).join('');
  }

  function populateDynamicFilters() {
    createCheckboxes('ageFilterCategories', [...new Set(uniqueProducts.map(p => p.category).filter(Boolean))], 'categories');
    createCheckboxes('ageFilterSkills', [...new Set(uniqueProducts.flatMap(p => p.skills || []))], 'skills');
    createCheckboxes('ageFilterThemes', [...new Set(uniqueProducts.map(p => p.theme).filter(Boolean))], 'themes');
  }

  function syncAgeControls() {
    const activeAge = currentFilters.ageGroup;
    document.querySelectorAll('.skillmatics-age-card').forEach(card => {
      const isMatch = Boolean(activeAge) && card.dataset.age === activeAge;
      card.classList.toggle('active', isMatch);
      card.setAttribute('aria-pressed', String(isMatch));
    });
    document.querySelectorAll('#agePills .age-pill').forEach(pill => {
      const pillAge = pill.dataset.age || '';
      const isMatch = (!activeAge && pillAge === '') || (Boolean(activeAge) && pillAge === activeAge);
      pill.classList.toggle('active', isMatch);
    });
    const copy = activeAge ? AGE_COPY[activeAge] : null;
    if (titleEl) titleEl.textContent = copy ? copy.title : 'Shop by Age';
    if (subtitleEl) subtitleEl.textContent = copy ? copy.subtitle : "Find the perfect hands-on learning toy for your child's age group.";
  }

  function renderShopByAge(list) {
    if (countEl) countEl.textContent = `${list.length} Products`;
    if (list.length === 0) {
      grid.innerHTML = `
        <div class="age-empty-state">
          <i class="fas fa-search"></i>
          <h3>No products match your filters</h3>
          <p>Try picking another age group or clearing your selected filters.</p>
          <button type="button" class="btn btn-primary" data-age-clear>Clear Filters</button>
        </div>
      `;
      return;
    }
    grid.innerHTML = list.map(createProductCard).join('');
  }

  function applyFiltersAndSort() {
    let filtered = [...uniqueProducts];

    if (currentFilters.ageGroup) {
      filtered = filtered.filter(p => productMatchesAge(p, currentFilters.ageGroup));
    }

    const selectedCategories = Array.from(document.querySelectorAll('#ageFilterCategories input:checked')).map(cb => cb.value);
    if (selectedCategories.length > 0) {
      filtered = filtered.filter(p => selectedCategories.includes(p.category));
    }

    const selectedSkills = Array.from(document.querySelectorAll('#ageFilterSkills input:checked')).map(cb => cb.value);
    if (selectedSkills.length > 0) {
      filtered = filtered.filter(p => p.skills && p.skills.some(s => selectedSkills.includes(s)));
    }

    const selectedThemes = Array.from(document.querySelectorAll('#ageFilterThemes input:checked')).map(cb => cb.value);
    if (selectedThemes.length > 0) {
      filtered = filtered.filter(p => selectedThemes.includes(p.theme));
    }

    if (currentFilters.minPrice !== null && !isNaN(currentFilters.minPrice)) {
      filtered = filtered.filter(p => Number(p.price) >= currentFilters.minPrice);
    }
    if (currentFilters.maxPrice !== null && !isNaN(currentFilters.maxPrice) && currentFilters.maxPrice > 0) {
      filtered = filtered.filter(p => Number(p.price) <= currentFilters.maxPrice);
    }

    if (currentSort === 'price-low') {
      filtered.sort((a, b) => Number(a.price) - Number(b.price));
    } else if (currentSort === 'price-high') {
      filtered.sort((a, b) => Number(b.price) - Number(a.price));
    } else if (currentSort === 'newest') {
      filtered.sort((a, b) => new Date(b.launchDate || b.launch_date) - new Date(a.launchDate || a.launch_date));
    } else if (currentSort === 'oldest') {
      filtered.sort((a, b) => new Date(a.launchDate || a.launch_date) - new Date(b.launchDate || b.launch_date));
    } else if (currentSort === 'bestsellers') {
      filtered.sort((a, b) => (Number(b.sales) || 0) - (Number(a.sales) || 0));
    }

    syncAgeControls();
    renderShopByAge(filtered);
  }

  function clearAllFilters() {
    currentFilters.ageGroup = null;
    currentFilters.minPrice = null;
    currentFilters.maxPrice = null;
    currentSort = 'default';
    const minInput = document.getElementById('agePriceMin');
    const maxInput = document.getElementById('agePriceMax');
    const sortSelect = document.getElementById('sortBySelect');
    if (minInput) minInput.value = '';
    if (maxInput) maxInput.value = '';
    if (sortSelect) sortSelect.value = 'default';
    document.querySelectorAll('#filterSidebar input[type="checkbox"]').forEach(cb => { cb.checked = false; });
    applyFiltersAndSort();
  }

  function scrollToResults() {
    const shopArea = document.getElementById('shopLayout');
    if (shopArea) {
      const offsetPosition = shopArea.getBoundingClientRect().top + window.pageYOffset - 80;
      window.scrollTo({ top: offsetPosition, behavior: 'smooth' });
    }
  }

  // Age Cards
  document.querySelectorAll('.skillmatics-age-card').forEach(card => {
    card.addEventListener('click', () => {
      const chosen = card.dataset.age || null;
      currentFilters.ageGroup = currentFilters.ageGroup === chosen ? null : chosen;
      applyFiltersAndSort();
      scrollToResults();
    });
  });

  // Quick Age Pills
  document.querySelectorAll('#agePills .age-pill').forEach(pill => {
    pill.addEventListener('click', () => {
      const chosen = pill.dataset.age || null;
      currentFilters.ageGroup = chosen && currentFilters.ageGroup === chosen ? null : chosen;
      applyFiltersAndSort();
    });
  });

  // Delegated dynamic sidebar checkbox listener
  if (filterSidebar) {
    filterSidebar.addEventListener('change', (e) => {
      if (e.target && e.target.type === 'checkbox') applyFiltersAndSort();
    });
  }

  // Clear filters button inside empty state
  grid.addEventListener('click', (e) => {
    if (e.target && e.target.closest('[data-age-clear]')) clearAllFilters();
  });

  // Price Apply
  const priceApplyBtn = document.getElementById('agePriceApply');
  if (priceApplyBtn) {
    priceApplyBtn.addEventListener('click', () => {
      const minInput = document.getElementById('agePriceMin');
      const maxInput = document.getElementById('agePriceMax');
      const minVal = minInput ? minInput.value.trim() : '';
      const maxVal = maxInput ? maxInput.value.trim() : '';
      currentFilters.minPrice = minVal !== '' && !isNaN(parseInt(minVal, 10)) ? parseInt(minVal, 10) : null;
      currentFilters.maxPrice = maxVal !== '' && !isNaN(parseInt(maxVal, 10)) && parseInt(maxVal, 10) > 0 ? parseInt(maxVal, 10) : null;
      applyFiltersAndSort();
    });
  }

  // Sort Dropdown
  const sortSelect = document.getElementById('sortBySelect');
  if (sortSelect) {
    sortSelect.addEventListener('change', (e) => {
      currentSort = e.target.value;
      applyFiltersAndSort();
    });
  }

  // Mobile Filter Drawer
  const filterBtn = document.getElementById('mobileFilterBtn');
  const filterClose = document.getElementById('filterCloseBtn');
  const closeFilterDrawer = () => {
    if (!filterSidebar) return;
    filterSidebar.classList.remove('active');
    document.body.style.overflow = '';
  };
  if (filterBtn && filterSidebar) {
    filterBtn.addEventListener('click', () => {
      filterSidebar.classList.add('active');
      document.body.style.overflow = 'hidden';
    });
    if (filterClose) filterClose.addEventListener('click', closeFilterDrawer);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && filterSidebar.classList.contains('active')) closeFilterDrawer();
    });
  }

  refreshAgeProducts = (success = true) => {
    uniqueProducts = Array.from(new Map((window.catalogProducts || []).map(item => [item.id, item])).values());
    if (!success) {
      if (countEl) countEl.textContent = 'Products unavailable';
      grid.innerHTML = `
        <div class="age-empty-state">
          <i class="fas fa-exclamation-circle"></i>
          <h3>Products are temporarily unavailable</h3>
          <p>Please refresh the page in a moment.</p>
        </div>
      `;
      return;
    }
    populateDynamicFilters();
    applyFiltersAndSort();
  };

  populateDynamicFilters();
  applyFiltersAndSort();
}

document.addEventListener('productsUpdated', event => {
  if (refreshAgeProducts) refreshAgeProducts(event.detail?.success);
  else if (event.detail?.success) initShopByAge();
});

function initDiscoverySliders() {}
