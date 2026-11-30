(function () {
  'use strict';

  let products = [];
  let cart = [];

  const grid = document.getElementById('productsGrid');
  const meta = document.getElementById('productsMeta');
  const cartCount = document.getElementById('cartCount');
  const cartModal = document.getElementById('cartModal');
  const cartItems = document.getElementById('cartItems');
  const checkoutMsg = document.getElementById('checkoutStatusMsg');

  function formatVnd(n) {
    return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(n);
  }

  async function loadProducts(q = '') {
    try {
      const url = q ? `/api/products?search=${encodeURIComponent(q)}` : '/api/products';
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || `HTTP ${res.status}`);
      products = data.data || [];
      meta.textContent = `${products.length} sản phẩm sẵn sàng`;
      grid.innerHTML = products
        .map(
          (p) => `
          <div class="product-card">
            <div>
              <span class="cat-tag">${p.category}</span>
              <h4>${p.name}</h4>
              <p>${p.description}</p>
            </div>
            <div class="prod-foot">
              <span class="price">${formatVnd(p.price)}</span>
              <button class="btn-primary add-cart-btn" data-id="${p.id}">+ Thêm Giỏ</button>
            </div>
          </div>`
        )
        .join('');
      document.querySelectorAll('.add-cart-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const item = products.find((x) => x.id === btn.getAttribute('data-id'));
          if (item) {
            cart.push(item);
            cartCount.textContent = String(cart.length);
          }
        });
      });
    } catch (err) {
      meta.textContent = `Lỗi kết nối API: ${err.message}`;
      grid.innerHTML = `<div style="padding: 24px; color: #DC2626; font-weight: 700;">API trả lỗi: ${err.message}</div>`;
    }
  }

  async function pollTelemetry() {
    try {
      const res = await fetch('/api/metrics');
      const data = await res.json();
      const m = data.metrics || {};
      document.getElementById('podHostname').textContent = m.hostname || '--';
      document.getElementById('appVersionBadge').textContent = m.version || '--';
      document.getElementById('activeDbName').textContent = data.database?.activeDatabase || 'in-memory';
      document.getElementById('mRps').textContent = `${Number(m.rps || 0).toFixed(1)}`;
      document.getElementById('mLatency').textContent = `${m.avgLatencyMs || 0} ms`;
      document.getElementById('m5xx').textContent = `${Number(m.http5xxRate || 0).toFixed(1)}%`;
      document.getElementById('mRam').textContent = `${m.memoryMb || 0} / +${m.leakedMemoryMb || 0} MB`;
      document.getElementById('mDisk').textContent = `${Number(m.diskPercent || 12).toFixed(1)}%`;
      document.getElementById('mCpu').textContent = `${Number(m.simulatedCpuPercent || 0).toFixed(0)}%`;

      const faults = [];
      if (m.is5xxRegressionActive) faults.push(`HTTP_${m.regressionStatusCode}`);
      if (m.isLivenessFailing) faults.push('LIVENESS_FAIL');
      if (m.probeDelayMs > 0) faults.push(`PROBE_DELAY_${m.probeDelayMs}ms`);
      if (m.isDiskFullActive) faults.push(`DISK_${m.diskPercent}%`);
      if (m.dependencyFault?.enabled) faults.push(`DEP_${m.dependencyFault.mode.toUpperCase()}`);
      if (m.networkFault?.enabled) faults.push(`NET_${m.networkFault.mode.toUpperCase()}`);
      if (m.leakedMemoryMb > 0) faults.push(`RAM_LEAK_${m.leakedMemoryMb}MB`);

      document.getElementById('mFaults').textContent = faults.length ? faults.join(', ') : 'None';
      const pill = document.getElementById('faultBannerPill');
      if (faults.length || m.isUnderAttack) {
        pill.className = 'fault-pill danger';
        pill.textContent = `🔴 ĐANG MÔ PHỎNG LỖI: ${faults.join(' | ') || 'TẢI CAO'}`;
      } else {
        pill.className = 'fault-pill';
        pill.textContent = '🟢 HỆ THỐNG KHỎE MẠNH';
      }
    } catch {}
  }

  document.getElementById('btnSearch').addEventListener('click', () => {
    loadProducts(document.getElementById('searchInput').value.trim());
  });
  document.getElementById('btnToggleDbFailover').addEventListener('click', async () => {
    await fetch('/api/chaos/stepdown-master', { method: 'POST' });
    pollTelemetry();
  });
  document.getElementById('btnOpenCart').addEventListener('click', () => {
    cartModal.style.display = 'flex';
    cartItems.innerHTML = cart.length
      ? cart.map((c, i) => `<div>${i + 1}. ${c.name} — ${formatVnd(c.price)}</div>`).join('')
      : '<div style="color:#64748B;">Chưa có sản phẩm nào trong giỏ.</div>';
  });
  document.getElementById('btnCloseCart').addEventListener('click', () => {
    cartModal.style.display = 'none';
  });
  document.getElementById('btnCheckoutOrder').addEventListener('click', async () => {
    const items = cart.length ? cart.map((c) => ({ productId: c.id, quantity: 1 })) : [{ productId: 'prod-001', quantity: 1 }];
    try {
      const res = await fetch('/api/cart/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerName: document.getElementById('customerNameInput').value, items }),
      });
      const data = await res.json();
      checkoutMsg.style.color = res.ok ? '#059669' : '#DC2626';
      checkoutMsg.textContent = res.ok ? `✅ Đặt hàng thành công: ${data.order?.orderId}` : `❌ Lỗi (${res.status}): ${data.message || data.error}`;
      if (res.ok) {
        cart = [];
        cartCount.textContent = '0';
      }
    } catch (e) {
      checkoutMsg.style.color = '#DC2626';
      checkoutMsg.textContent = `❌ ${e.message}`;
    }
  });

  loadProducts();
  pollTelemetry();
  setInterval(pollTelemetry, 2000);
})();
