/* Admin Monthly Affiliate Payouts Module */
(function () {
  const { requireAuth, bindLogout, adminFetch, showToast, esc } = window.AdminApp;

  if (!requireAuth()) return;
  bindLogout();

  function escapeHTML(str) {
    return esc(str);
  }

  let activeSelectedAffiliateId = null;

  document.addEventListener('DOMContentLoaded', async () => {
    await loadWallets();
    await loadPayoutHistory();

    // Save payout day setting
    const btnSave = document.getElementById('btnSaveDay');
    if (btnSave) {
      btnSave.addEventListener('click', async () => {
        const day = document.getElementById('payoutDayInput').value;
        try {
          const res = await adminFetch('/admin/affiliate-settings', {
            method: 'PUT',
            body: JSON.stringify({ payout_day: day })
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Failed to update schedule');
          showToast('✅ ' + data.message, 'ok');
          await loadWallets();
        } catch (e) {
          if (e.message !== 'Session expired') showToast('❌ ' + e.message, 'err');
        }
      });
    }

    // Modal Cancel, backdrop, and Escape handlers
    function closePayoutModal() {
      document.getElementById('payoutModal')?.classList.remove('open');
      if (document.body && document.body.classList) {
        document.body.classList.remove('admin-modal-open');
      }
      activeSelectedAffiliateId = null;
    }

    const cancelBtn = document.getElementById('modalCancelBtn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', closePayoutModal);
    }

    const payoutModalEl = document.getElementById('payoutModal');
    if (payoutModalEl) {
      payoutModalEl.addEventListener('click', e => {
        if (e.target === payoutModalEl) closePayoutModal();
      });
    }

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && document.getElementById('payoutModal')?.classList.contains('open')) {
        closePayoutModal();
      }
    });

    // Modal Confirm handler
    const confirmBtn = document.getElementById('modalConfirmBtn');
    if (confirmBtn) {
      confirmBtn.addEventListener('click', async () => {
        if (!activeSelectedAffiliateId) return;
        const ref = document.getElementById('m_ref').value;
        const note = document.getElementById('m_note').value;
        await processMarkAsPaid(activeSelectedAffiliateId, ref, note);
      });
    }
  });

  async function loadWallets() {
    const tbody = document.getElementById('walletsTableBody');
    const infoEl = document.getElementById('scheduleInfo');

    try {
      const res = await adminFetch('/admin/affiliate-wallets');
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Server returned ${res.status}`);
      }

      const data = await res.json();
      const { payoutConfig, affiliates } = data;

      if (infoEl && payoutConfig) {
        infoEl.textContent = `Payouts occur monthly on day ${payoutConfig.payoutDay}. Next scheduled payout: ${payoutConfig.nextPayoutDate} (${payoutConfig.daysRemaining} days remaining)`;
      }
      const inputDay = document.getElementById('payoutDayInput');
      if (inputDay && payoutConfig) inputDay.value = payoutConfig.payoutDay;

      renderWalletsTable(affiliates || []);
    } catch (err) {
      if (err.message !== 'Session expired') {
        if (infoEl) infoEl.textContent = 'Could not load payout schedule configuration.';
        if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="no-data">❌ Couldn't connect to server — check that the API is running and try again.</td></tr>`;
      }
    }
  }

  function fmtPayoutDate(raw, opts) {
    if (!raw) return null;
    const d = new Date(raw);
    return Number.isFinite(d.getTime()) ? d.toLocaleDateString('en-GB', opts) : null;
  }

  function renderWalletsTable(affiliates) {
    const tbody = document.getElementById('walletsTableBody');
    if (!tbody) return;
    if (!tbody.dataset.actionsBound) {
      tbody.dataset.actionsBound = 'true';
      tbody.addEventListener('click', event => {
        const button = event.target.closest('[data-payout-id]');
        if (button) openPayoutModal(Number(button.dataset.payoutId), button.dataset.payoutName, Number(button.dataset.payoutBalance));
      });
    }

    if (!affiliates.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="no-data">No affiliates registered yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = affiliates.map(a => {
      const bal = Number(a.current_balance);
      const hasUnpaid = bal > 0;

      return `
        <tr>
          <td><code style="background:rgba(79,126,247,.15); color:#4f7ef7; padding:2px 8px; border-radius:4px; font-weight:700;">${escapeHTML(a.affiliate_code)}</code></td>
          <td><strong>${escapeHTML(a.name)}</strong></td>
          <td>${escapeHTML(a.email)} ${a.phone ? '<br><small style="color:#64748b">' + escapeHTML(a.phone) + '</small>' : ''}</td>
          <td><strong style="font-size:1.1rem; color:${hasUnpaid ? '#22c55e' : '#64748b'}">₹${bal.toLocaleString()}</strong></td>
          <td>₹${Number(a.total_earned || 0).toLocaleString()}</td>
          <td>${fmtPayoutDate(a.last_payout_date) || 'Never'}</td>
          <td>
            ${hasUnpaid ? `
              <button type="button" class="btn-primary btn-mark-paid" data-payout-id="${Number(a.affiliate_id)}" data-payout-name="${escapeHTML(a.name)}" data-payout-balance="${Number(bal)}">
                <i class="fas fa-check-circle"></i> Mark as Paid
              </button>
            ` : `
              <span style="color:#64748b; font-size:12px; font-weight:600;"><i class="fas fa-check"></i> Paid Up</span>
            `}
          </td>
        </tr>
      `;
    }).join('');
  }

  function openPayoutModal(affiliateId, name, amount) {
    activeSelectedAffiliateId = affiliateId;
    document.getElementById('modalTitle').textContent = `Pay ₹${amount.toLocaleString()} to ${name}`;
    document.getElementById('modalSub').textContent = `Confirm manual offline payment. This action will reset the affiliate's current wallet balance to ₹0.`;
    document.getElementById('m_ref').value = '';
    document.getElementById('m_note').value = '';
    document.getElementById('payoutModal').classList.add('open');
    if (document.body && document.body.classList) {
      document.body.classList.add('admin-modal-open');
    }
  }

  async function processMarkAsPaid(affiliateId, payment_reference, admin_note) {
    const btn = document.getElementById('modalConfirmBtn');
    btn.disabled = true;

    try {
      const res = await adminFetch(`/admin/affiliate-payouts/${affiliateId}`, {
        method: 'POST',
        body: JSON.stringify({ payment_reference, admin_note })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to process payout');

      showToast('✅ ' + data.message, 'ok');
      document.getElementById('payoutModal').classList.remove('open');
      if (document.body && document.body.classList) {
        document.body.classList.remove('admin-modal-open');
      }
      activeSelectedAffiliateId = null;

      await loadWallets();
      await loadPayoutHistory();
    } catch (err) {
      if (err.message !== 'Session expired') showToast('❌ ' + err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  }

  async function loadPayoutHistory() {
    const tbody = document.getElementById('payoutHistoryTableBody');
    if (!tbody) return;

    try {
      const res = await adminFetch('/admin/affiliate-payouts');
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Server returned ${res.status}`);
      }

      const payouts = await res.json();
      if (!payouts.length) {
        tbody.innerHTML = `<tr><td colspan="6" class="no-data">No recorded payout history yet.</td></tr>`;
        return;
      }

      tbody.innerHTML = payouts.map(p => `
        <tr>
          <td>${fmtPayoutDate(p.paid_at, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) || '—'}</td>
          <td><strong>${escapeHTML(p.affiliate_name)}</strong></td>
          <td><code style="background:rgba(79,126,247,.15); color:#4f7ef7; padding:2px 8px; border-radius:4px; font-weight:700;">${escapeHTML(p.affiliate_code)}</code></td>
          <td><strong style="color:#22c55e">₹${Number(p.amount || 0).toLocaleString()}</strong></td>
          <td>${p.payment_reference ? escapeHTML(p.payment_reference) : '<span style="color:#64748b">Manual Transfer</span>'}</td>
          <td>${p.admin_note ? escapeHTML(p.admin_note) : '-'}</td>
        </tr>
      `).join('');
    } catch (err) {
      if (err.message !== 'Session expired') {
        if (tbody) tbody.innerHTML = `<tr><td colspan="6" class="no-data">❌ Couldn't connect to server — check that the API is running and try again.</td></tr>`;
      }
    }
  }

  window.openPayoutModal = openPayoutModal;
})();
