/* BrainGrasp Admin — Registered Users (live list, search/filters, detail modal) */
(function () {
  const {
    requireAuth, bindLogout, adminFetch, esc, fmtDate, fmtRupee
  } = window.AdminApp;

  if (!requireAuth()) return;
  bindLogout();

  let currentRole = 'all';
  let currentProfile = 'all';
  let currentSearch = '';
  let currentPage = 1;
  let modalRequestSeq = 0;

  const PAGE_SIZE = 20;

  function roleBadge(role) {
    const normalized = String(role || 'CUSTOMER').trim().toUpperCase();
    const cls = normalized === 'AFFILIATE' ? 'b-affiliate' : 'b-customer';
    return `<span class="badge ${cls}">${esc(normalized)}</span>`;
  }

  function profileBadge(completed) {
    return completed
      ? '<span class="badge b-completed">Completed</span>'
      : '<span class="badge b-incomplete">Incomplete</span>';
  }

  function orderStatusClass(status) {
    const s = String(status || '').trim().toLowerCase();
    if (s === 'delivered') return 'b-delivered';
    if (['cancelled', 'rto', 'lost', 'damaged', 'destroyed'].includes(s)) return 'b-cancelled';
    return 'b-placed';
  }

  async function loadUsers() {
    const tbody = document.getElementById('usersTbody');
    tbody.innerHTML = '<tr><td colspan="9" class="loading"><i class="fas fa-spinner"></i></td></tr>';

    try {
      const params = new URLSearchParams({ page: currentPage, limit: PAGE_SIZE });
      if (currentRole !== 'all') params.set('role', currentRole);
      if (currentProfile !== 'all') params.set('profile', currentProfile);
      if (currentSearch) params.set('search', currentSearch);

      const res = await adminFetch(`/admin/users?${params}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Server returned ${res.status}`);
      }

      const { users = [], total = 0 } = await res.json();
      renderTable(users);

      const countEl = document.getElementById('userCount');
      if (countEl) countEl.textContent = `${total} registered user${total !== 1 ? 's' : ''}`;

      document.getElementById('pageInfo').textContent =
        `Showing ${users.length} of ${total} (page ${currentPage})`;
      document.getElementById('prevBtn').disabled = currentPage <= 1;
      document.getElementById('nextBtn').disabled = currentPage * PAGE_SIZE >= total;
    } catch (err) {
      if (err.message !== 'Session expired') {
        tbody.innerHTML = '<tr><td colspan="9" class="no-data">❌ Could not load users — check that the API is running and try again.</td></tr>';
        const countEl = document.getElementById('userCount');
        if (countEl) countEl.textContent = 'Could not load users';
        document.getElementById('pageInfo').textContent = '—';
        document.getElementById('prevBtn').disabled = true;
        document.getElementById('nextBtn').disabled = true;
      }
    }
  }

  function renderTable(users) {
    const tbody = document.getElementById('usersTbody');
    if (!users.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="no-data">No registered users found.</td></tr>';
      return;
    }

    tbody.innerHTML = users.map(u => {
      const locationParts = [u.city, u.state, u.pincode].filter(Boolean);
      const location = locationParts.length ? locationParts.join(', ') : '—';
      const orderCount = Number(u.order_count || 0);
      const cartCount = Number(u.cart_count || 0);
      const spendText = orderCount > 0 ? `${orderCount} order${orderCount !== 1 ? 's' : ''} · ${fmtRupee(u.total_spent || 0)}` : 'No orders';
      const cartNote = cartCount > 0 ? `<div class="sub-text">${cartCount} item${cartCount !== 1 ? 's' : ''} in cart</div>` : '';

      return `<tr data-id="${u.id}">
        <td><span class="uid">#${u.id}</span></td>
        <td>
          <div style="font-weight:600">${esc(u.name || 'No name yet')}</div>
          <div class="sub-text">${esc(u.email || '—')}</div>
        </td>
        <td>${esc(u.phone || '—')}</td>
        <td>${esc(location)}</td>
        <td>${roleBadge(u.role)}</td>
        <td>${profileBadge(Boolean(u.profile_completed))}</td>
        <td>
          <div>${esc(spendText)}</div>
          ${cartNote}
        </td>
        <td style="font-size:12px;color:var(--muted)">${fmtDate(u.created_at)}</td>
        <td class="user-actions-cell" style="text-align:center">
          <button type="button" class="btn-view-user" data-id="${u.id}">View details</button>
        </td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('tr[data-id]').forEach(tr => {
      tr.onclick = () => openModal(tr.dataset.id);
    });
    tbody.querySelectorAll('.user-actions-cell').forEach(cell => {
      cell.addEventListener('click', event => event.stopPropagation());
    });
    tbody.querySelectorAll('.btn-view-user').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        openModal(btn.dataset.id);
      };
    });
  }

  function closeModal() {
    modalRequestSeq++;
    document.getElementById('modalOverlay')?.classList.remove('open');
    if (document.body && document.body.classList) {
      document.body.classList.remove('admin-modal-open');
    }
  }

  async function openModal(id) {
    const reqSeq = ++modalRequestSeq;
    document.getElementById('modalOverlay')?.classList.add('open');
    if (document.body && document.body.classList) {
      document.body.classList.add('admin-modal-open');
    }
    document.getElementById('modalTitle').textContent = `User #${id}`;
    document.getElementById('modalInfo').innerHTML =
      '<div style="color:var(--muted);grid-column:1/-1">Loading…</div>';
    document.getElementById('modalAddresses').innerHTML = '';
    document.getElementById('modalOrders').innerHTML = '';
    document.getElementById('modalCart').innerHTML = '';

    try {
      const res = await adminFetch(`/admin/users/${id}`);
      const data = await res.json().catch(() => ({}));
      if (reqSeq !== modalRequestSeq) return;
      if (!res.ok) throw new Error(data.error || `Failed to load user (HTTP ${res.status})`);

      const u = data.user || {};
      const stats = data.stats || {};
      const addresses = Array.isArray(data.addresses) ? data.addresses : [];
      const orders = Array.isArray(data.orders) ? data.orders : [];
      const cart = Array.isArray(u.cart) ? u.cart : [];
      const affiliate = data.affiliate || null;

      document.getElementById('modalTitle').textContent =
        `User #${u.id} · ${u.name || u.email || 'Account'}`;

      const fullAddress = [u.address, u.city, u.state, u.pincode, u.country].filter(Boolean).join(', ');
      document.getElementById('modalInfo').innerHTML = `
        <div class="info-block"><label>Full Name</label><span>${esc(u.name || '—')}</span></div>
        <div class="info-block"><label>Email</label><span>${esc(u.email || '—')}</span></div>
        <div class="info-block"><label>Phone</label><span>${esc(u.phone || '—')}</span></div>
        <div class="info-block"><label>Gender</label><span>${esc(u.gender || '—')}</span></div>
        <div class="info-block"><label>Role</label><span>${roleBadge(u.role)}</span></div>
        <div class="info-block"><label>Profile Status</label><span>${profileBadge(Boolean(u.profile_completed))}</span></div>
        <div class="info-block"><label>Orders / Total Spend</label><span>${Number(stats.order_count || 0)} order(s) · ${fmtRupee(stats.total_spent || 0)}</span></div>
        <div class="info-block"><label>Joined / Updated</label><span>${fmtDate(u.created_at)} · ${fmtDate(u.updated_at)}</span></div>
        <div class="info-block" style="grid-column:1/-1"><label>Profile Address</label><span>${esc(fullAddress || '—')}</span></div>
        ${affiliate ? `<div class="info-block" style="grid-column:1/-1"><label>Affiliate Account</label><span>Code: <strong>${esc(affiliate.affiliate_code)}</strong> · Commission: ${esc(affiliate.commission_pct)}% · Status: ${esc(affiliate.status)}</span></div>` : ''}
      `;

      document.getElementById('modalAddresses').innerHTML = addresses.length
        ? `<div class="detail-list">${addresses.map(a => {
            const line = [a.line1, a.line2, a.city, a.state, a.pincode].filter(Boolean).join(', ');
            return `<div class="detail-card">
              <div class="detail-row">
                <strong>${esc(a.full_name || '—')} · ${esc(a.phone || '—')}</strong>
                ${a.is_default ? '<span class="badge b-completed">Default</span>' : ''}
              </div>
              <div class="sub-text">${esc(line || '—')}</div>
            </div>`;
          }).join('')}</div>`
        : '<div class="empty-note">No saved delivery addresses.</div>';

      document.getElementById('modalOrders').innerHTML = orders.length
        ? `<div class="detail-list">${orders.map(o => `<div class="detail-card">
            <div class="detail-row">
              <span><strong class="uid">#${o.id}</strong> · ${esc((o.payment_method || 'cod').toUpperCase())}</span>
              <span class="badge ${orderStatusClass(o.status)}">${esc(o.status || 'Placed')}</span>
            </div>
            <div class="detail-row sub-text" style="margin-top:6px">
              <span>${fmtDate(o.created_at)}${o.awb_number ? ` · AWB: ${esc(o.awb_number)}` : ''}</span>
              <strong style="color:var(--green)">${fmtRupee(o.total)}</strong>
            </div>
          </div>`).join('')}</div>`
        : '<div class="empty-note">No orders placed yet.</div>';

      document.getElementById('modalCart').innerHTML = cart.length
        ? `<div class="detail-list">${cart.map(item => `<div class="detail-card">
            <div class="detail-row">
              <strong>${esc(item.name || `Product #${item.id || '—'}`)}</strong>
              <span>Qty: ${Number(item.quantity || 1)} · ${fmtRupee((Number(item.price) || 0) * (Number(item.quantity) || 1))}</span>
            </div>
          </div>`).join('')}</div>`
        : '<div class="empty-note">Cart is currently empty.</div>';
    } catch (err) {
      if (reqSeq === modalRequestSeq && err.message !== 'Session expired') {
        document.getElementById('modalInfo').innerHTML =
          `<div style="color:var(--red);grid-column:1/-1">${esc(err.message || 'Failed to load user.')}</div>`;
      }
    }
  }

  document.getElementById('modalClose')?.addEventListener('click', closeModal);
  document.getElementById('modalOverlay')?.addEventListener('click', (e) => {
    if (e.target.id === 'modalOverlay') closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.getElementById('modalOverlay')?.classList.contains('open')) {
      closeModal();
    }
  });

  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentRole = btn.dataset.role || 'all';
      currentPage = 1;
      loadUsers();
    });
  });

  document.getElementById('profileFilter')?.addEventListener('change', (e) => {
    currentProfile = e.target.value || 'all';
    currentPage = 1;
    loadUsers();
  });

  let searchTimer;
  document.getElementById('searchInput')?.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      currentSearch = e.target.value.trim();
      currentPage = 1;
      loadUsers();
    }, 400);
  });

  document.getElementById('prevBtn')?.addEventListener('click', () => {
    currentPage--;
    loadUsers();
  });
  document.getElementById('nextBtn')?.addEventListener('click', () => {
    currentPage++;
    loadUsers();
  });

  loadUsers();
})();
