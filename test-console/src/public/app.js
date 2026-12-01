(() => {
  const state = {
    catalog: null,
    selectedGroup: 'all',
    selectedSection: 'all',
    builderIntensity: 'medium',
    builderDuration: 30,
    builderRamp: 'gradual',
    scenarioConfigs: {},
    scenarioResults: {},
    actionConfigs: {},
    actionResults: {},
    suiteRunning: false,
    suiteLogs: [],
  };

  const PRESETS = {
    testagent4: {
      url: 'http://testagent4-store-service:8080',
      deployment: 'testagent4-store-app',
    },
    ecommerce: {
      url: 'http://ecommerce-store-service:8080',
      deployment: 'ecommerce-store-app',
    },
    'local-v4': {
      url: 'http://localhost:30897',
      deployment: 'testagent4-store-app',
    },
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function getTarget() {
    return {
      targetUrl: ($('#target-url').value || 'http://testagent4-store-service:8080').trim(),
      targetDeployment: ($('#target-deployment').value || 'testagent4-store-app').trim(),
    };
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function appendSuiteLog(message, kind = 'info') {
    const time = new Date().toLocaleTimeString('vi-VN');
    state.suiteLogs.unshift({ time, message, kind });
    if (state.suiteLogs.length > 150) state.suiteLogs.pop();
    renderSuiteTerminal();
  }

  function renderSuiteTerminal() {
    const box = $('#terminal-suite-logs');
    if (!box) return;
    if (!state.suiteLogs.length) {
      box.innerHTML = '<div class="muted">Chưa có kịch bản hoặc Action nào được chạy...</div>';
      return;
    }
    box.innerHTML = state.suiteLogs
      .map(
        (l) =>
          `<div class="log-line ${l.kind === 'err' ? 'log-err' : l.kind === 'ok' ? 'log-2xx' : 'log-info'}">[${escapeHtml(l.time)}] ${escapeHtml(l.message)}</div>`
      )
      .join('');
  }

  async function apiJson(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.success === false) {
      throw new Error(data.error || data.message || `HTTP ${res.status}`);
    }
    return data;
  }

  // -----------------------------------------------------------
  // Catalog & Initialization
  // -----------------------------------------------------------
  async function loadCatalog() {
    const data = await apiJson('/api/catalog');
    state.catalog = data;
    if (data.defaultTargetUrl && $('#target-url').value === 'http://testagent4-store-service:8080') {
      $('#target-url').value = data.defaultTargetUrl;
    }
    if (data.defaultDeployment) {
      $('#target-deployment').value = data.defaultDeployment;
    }

    for (const sc of data.rootCauseScenarios || []) {
      state.scenarioConfigs[sc.id] = {
        durationSeconds: sc.defaultDuration || 15,
        intensityLevel: sc.defaultIntensity || 'medium',
      };
    }
    for (const act of data.actionsCatalog || []) {
      state.actionConfigs[act.id] = {
        durationSeconds: act.defaultDuration || 10,
        intensityLevel: act.defaultIntensity || 'medium',
      };
    }

    renderCauses();
    renderActions();
    updateSuiteCounters();
  }

  // -----------------------------------------------------------
  // Render 16 Root Causes (25 Scenarios)
  // -----------------------------------------------------------
  function renderCauses() {
    const container = $('#causes-container');
    if (!container || !state.catalog) return;

    const list = (state.catalog.rootCauseScenarios || []).filter(
      (s) => state.selectedGroup === 'all' || s.group === state.selectedGroup
    );

    const grouped = new Map();
    for (const item of list) {
      if (!grouped.has(item.groupName)) grouped.set(item.groupName, []);
      grouped.get(item.groupName).push(item);
    }

    let html = '';
    for (const [groupName, items] of grouped.entries()) {
      html += `<div class="group-block"><div class="group-header"><span>${escapeHtml(groupName)}</span><small>${items.length} kịch bản</small></div><div class="cards-grid">`;
      for (const sc of items) {
        const cfg = state.scenarioConfigs[sc.id] || { durationSeconds: 15, intensityLevel: 'medium' };
        const res = state.scenarioResults[sc.id];
        const statusCls = res ? (res.status === 'PASS' ? 'status-pass' : res.status === 'RUNNING' ? 'status-running' : 'status-fail') : '';
        const badgeHtml = !res
          ? '<span class="badge badge-neutral">Chưa chạy</span>'
          : res.status === 'PASS'
          ? '<span class="badge badge-pass">✔ PASS</span>'
          : res.status === 'RUNNING'
          ? '<span class="badge badge-run">⏳ Đang chạy</span>'
          : '<span class="badge badge-fail">✖ FAIL</span>';

        html += `
          <article class="item-card ${statusCls}" data-scenario-id="${escapeHtml(sc.id)}">
            <div class="item-head">
              <div class="item-title-row">
                <span class="item-icon">${escapeHtml(sc.icon)}</span>
                <div>
                  <div class="item-name">${escapeHtml(sc.name)}</div>
                  <div class="item-code">${escapeHtml(sc.causeTitle)}</div>
                </div>
              </div>
              ${badgeHtml}
            </div>
            <p class="item-desc">${escapeHtml(sc.description)}</p>
            <div class="item-meta">
              <span>Cause: <code>${escapeHtml(sc.causeCode)}</code></span>
              <span>Expected: <strong>${escapeHtml(sc.expectedAction)}</strong></span>
            </div>
            <div class="item-controls">
              <div class="inline-ctrl-row">
                <div class="dur-group">
                  <span>⏱ Thời gian (s):</span>
                  <input type="number" class="dur-input sc-dur-input" data-id="${escapeHtml(sc.id)}" min="3" max="180" value="${cfg.durationSeconds}" />
                </div>
                <div class="mini-int-pills">
                  ${renderMiniIntensityPills('sc', sc.id, cfg.intensityLevel)}
                </div>
              </div>
              <button class="btn btn-primary btn-sm btn-run-scenario" data-id="${escapeHtml(sc.id)}">🚀 Chạy Ca Kiểm Thử</button>
            </div>
            ${res?.summary ? `<div class="item-result">${escapeHtml(res.summary)}</div>` : ''}
          </article>
        `;
      }
      html += '</div></div>';
    }
    container.innerHTML = html || '<p class="muted">Không có kịch bản nào trong nhóm đã chọn.</p>';
  }

  // -----------------------------------------------------------
  // Render Full 22 Actions Page
  // -----------------------------------------------------------
  function renderActions() {
    const container = $('#actions-container');
    if (!container || !state.catalog) return;

    const list = (state.catalog.actionsCatalog || []).filter(
      (a) => state.selectedSection === 'all' || a.section === state.selectedSection
    );

    const grouped = new Map();
    for (const item of list) {
      if (!grouped.has(item.sectionName)) grouped.set(item.sectionName, []);
      grouped.get(item.sectionName).push(item);
    }

    let html = '';
    for (const [secName, items] of grouped.entries()) {
      html += `<div class="group-block"><div class="group-header"><span>${escapeHtml(secName)}</span><small>${items.length} actions</small></div><div class="cards-grid">`;
      for (const act of items) {
        const cfg = state.actionConfigs[act.id] || { durationSeconds: 10, intensityLevel: 'medium' };
        const res = state.actionResults[act.id];
        const statusCls = res ? (res.status === 'PASS' ? 'status-pass' : res.status === 'RUNNING' ? 'status-running' : 'status-fail') : '';
        const badgeHtml = !res
          ? '<span class="badge badge-neutral">Chưa test</span>'
          : res.status === 'PASS'
          ? '<span class="badge badge-pass">✔ PASS</span>'
          : res.status === 'RUNNING'
          ? '<span class="badge badge-run">⏳ Đang chạy</span>'
          : '<span class="badge badge-fail">✖ FAIL</span>';

        html += `
          <article class="item-card ${statusCls}" data-action-id="${escapeHtml(act.id)}">
            <div class="item-head">
              <div class="item-title-row">
                <span class="item-icon">${escapeHtml(act.icon)}</span>
                <div>
                  <div class="item-name">${escapeHtml(act.name)}</div>
                  <div class="item-code">${escapeHtml(act.targetKind)}</div>
                </div>
              </div>
              ${badgeHtml}
            </div>
            <p class="item-desc">${escapeHtml(act.description)}</p>
            <div class="item-controls">
              <div class="inline-ctrl-row">
                <div class="dur-group">
                  <span>⏱ Thời gian (s):</span>
                  <input type="number" class="dur-input act-dur-input" data-id="${escapeHtml(act.id)}" min="2" max="120" value="${cfg.durationSeconds}" />
                </div>
                <div class="mini-int-pills">
                  ${renderMiniIntensityPills('act', act.id, cfg.intensityLevel)}
                </div>
              </div>
              <button class="btn btn-primary btn-sm btn-run-action" data-id="${escapeHtml(act.id)}">▶️ Thực Thi ${escapeHtml(act.id)}</button>
            </div>
            ${res?.summary ? `<div class="item-result">${escapeHtml(res.summary)}</div>` : ''}
          </article>
        `;
      }
      html += '</div></div>';
    }
    container.innerHTML = html || '<p class="muted">Không có action nào trong mục đã chọn.</p>';
  }

  function renderMiniIntensityPills(kind, id, activeLevel) {
    const labels = [
      { id: 'low', label: 'Nhẹ' },
      { id: 'medium', label: 'Vừa' },
      { id: 'high', label: 'Nặng' },
      { id: 'extreme', label: 'Cực Đại' },
    ];
    return labels
      .map(
        (l) =>
          `<button type="button" class="mini-pill ${kind}-int-pill ${activeLevel === l.id ? 'active' : ''}" data-kind="${kind}" data-id="${escapeHtml(id)}" data-level="${l.id}">${l.label}</button>`
      )
      .join('');
  }

  function updateSuiteCounters() {
    const scTotal = state.catalog?.rootCauseScenarios?.length || 0;
    const scVals = Object.values(state.scenarioResults);
    $('#causes-total').textContent = scTotal;
    $('#causes-pass').textContent = scVals.filter((r) => r.status === 'PASS').length;
    $('#causes-fail').textContent = scVals.filter((r) => r.status === 'FAIL').length;

    const actTotal = state.catalog?.actionsCatalog?.length || 0;
    const actVals = Object.values(state.actionResults);
    $('#actions-total').textContent = actTotal;
    $('#actions-pass').textContent = actVals.filter((r) => r.status === 'PASS').length;
    $('#actions-fail').textContent = actVals.filter((r) => r.status === 'FAIL').length;
  }

  // -----------------------------------------------------------
  // Execution Handlers (Single & Batch Suites)
  // -----------------------------------------------------------
  async function executeScenario(scenarioId) {
    const cfg = state.scenarioConfigs[scenarioId] || { durationSeconds: 15, intensityLevel: 'medium' };
    state.scenarioResults[scenarioId] = { status: 'RUNNING', summary: `Đang thực thi ${cfg.durationSeconds}s @ mức ${cfg.intensityLevel}...` };
    renderCauses();
    updateSuiteCounters();

    const { targetUrl, targetDeployment } = getTarget();
    appendSuiteLog(`Bắt đầu kịch bản ${scenarioId} (${cfg.durationSeconds}s, mức ${cfg.intensityLevel}) -> ${targetUrl}`);
    try {
      const startRes = await apiJson('/api/scenarios/run', {
        method: 'POST',
        body: JSON.stringify({
          scenarioId,
          durationSeconds: cfg.durationSeconds,
          intensityLevel: cfg.intensityLevel,
          targetUrl,
          targetDeployment,
          asyncMode: true,
        }),
      });

      let finalResult = startRes.result;
      if (startRes.async && startRes.jobId) {
        let lastRenderText = '';
        while (true) {
          await new Promise((r) => setTimeout(r, 1000));
          const jobRes = await apiJson(`/api/scenarios/jobs/${encodeURIComponent(startRes.jobId)}`);
          const job = jobRes.job || {};
          if (job.status !== 'RUNNING') {
            if (job.status === 'FAIL') {
              throw new Error(job.error || job.result?.summary || 'Scenario failed');
            }
            finalResult = job.result;
            break;
          }
          const progressText = job.liveNote || `Đang thực thi ${job.elapsedSeconds ?? 0}s / ${job.durationSeconds ?? cfg.durationSeconds}s @ mức ${cfg.intensityLevel}...`;
          if (progressText !== lastRenderText) {
            lastRenderText = progressText;
            state.scenarioResults[scenarioId] = { status: 'RUNNING', summary: progressText };
            renderCauses();
          }
        }
      }

      state.scenarioResults[scenarioId] = {
        status: finalResult?.status || 'PASS',
        summary: finalResult?.summary || 'Hoàn tất.',
      };
      appendSuiteLog(`PASS ${scenarioId}: ${finalResult?.summary}`, 'ok');
    } catch (err) {
      state.scenarioResults[scenarioId] = { status: 'FAIL', summary: `Lỗi: ${err.message}` };
      appendSuiteLog(`FAIL ${scenarioId}: ${err.message}`, 'err');
    }
    renderCauses();
    updateSuiteCounters();
  }

  async function executeAction(actionId, overrideDuration = null, overrideIntensity = null) {
    const cfg = state.actionConfigs[actionId] || { durationSeconds: 10, intensityLevel: 'medium' };
    const durationSeconds = overrideDuration || cfg.durationSeconds;
    const intensityLevel = overrideIntensity || cfg.intensityLevel;

    state.actionResults[actionId] = { status: 'RUNNING', summary: `Đang thực thi ${durationSeconds}s @ mức ${intensityLevel}...` };
    renderActions();
    updateSuiteCounters();

    const { targetUrl, targetDeployment } = getTarget();
    appendSuiteLog(`Thực thi Action ${actionId} (${durationSeconds}s, mức ${intensityLevel}) trên ${targetDeployment}`);
    try {
      const data = await apiJson('/api/actions/run', {
        method: 'POST',
        body: JSON.stringify({
          action: actionId,
          durationSeconds,
          intensityLevel,
          targetUrl,
          targetDeployment,
        }),
      });
      const summary = data.result?.summary || 'Hoàn tất.';
      state.actionResults[actionId] = { status: data.result?.status || 'PASS', summary };
      $('#builder-quick-result').textContent = `[${actionId}] ${summary}`;
      appendSuiteLog(`PASS ${actionId}: ${summary}`, 'ok');
    } catch (err) {
      state.actionResults[actionId] = { status: 'FAIL', summary: `Lỗi: ${err.message}` };
      $('#builder-quick-result').textContent = `[${actionId} ERROR] ${err.message}`;
      appendSuiteLog(`FAIL ${actionId}: ${err.message}`, 'err');
    }
    renderActions();
    updateSuiteCounters();
  }

  async function runScenarioBatch(filterGroup = 'all') {
    if (state.suiteRunning || !state.catalog) return;
    state.suiteRunning = true;
    const targets = state.catalog.rootCauseScenarios.filter((s) => filterGroup === 'all' || s.group === filterGroup);
    appendSuiteLog(`=== Bắt đầu chạy hàng loạt ${targets.length} kịch bản (group=${filterGroup}) ===`);
    for (const sc of targets) {
      await executeScenario(sc.id);
    }
    appendSuiteLog(`=== Hoàn tất batch ${targets.length} kịch bản ===`, 'ok');
    state.suiteRunning = false;
  }

  async function runActionBatch(filterSection = 'all') {
    if (state.suiteRunning || !state.catalog) return;
    state.suiteRunning = true;
    const targets = state.catalog.actionsCatalog.filter((a) => filterSection === 'all' || a.section === filterSection);
    appendSuiteLog(`=== Bắt đầu chạy Suite ${targets.length} Actions (section=${filterSection}) ===`);
    for (const act of targets) {
      await executeAction(act.id);
    }
    appendSuiteLog(`=== Hoàn tất Suite ${targets.length} Actions ===`, 'ok');
    state.suiteRunning = false;
  }

  // -----------------------------------------------------------
  // Live Telemetry & K8s Polling
  // -----------------------------------------------------------
  async function pollAttackStatus() {
    try {
      const res = await fetch('/api/attack/status');
      const data = await res.json();
      if (!data.success) return;
      const st = data.stats || {};
      const activeTasks = Array.isArray(data.activeTasks) ? data.activeTasks : [];

      const sent = st.requestsSent ?? 0;
      const dispatched = st.requestsDispatched ?? sent;
      const attempted = st.requestsAttempted ?? dispatched;
      const inFlight = st.inFlightRequests ?? 0;
      const e5xx = st.errors5xx ?? 0;
      const netErr = st.networkErrors ?? 0;
      const timeoutErr = st.timeoutErrors ?? 0;
      const droppedLimit = st.requestsDroppedLimit ?? 0;
      const lost = st.requestsLost ?? (e5xx + netErr + droppedLimit);
      const lossDenom = Math.max(attempted, sent, 1);
      const lossRate = (attempted > 0 || sent > 0) ? ((lost / lossDenom) * 100).toFixed(1) : '0.0';
      const rate5xx = sent ? ((e5xx / sent) * 100).toFixed(1) : '0.0';
      const pct = st.progressPercent ?? (st.durationSeconds ? Math.min(100, Math.round(((st.elapsedSeconds || 0) / st.durationSeconds) * 100)) : 0);

      $('#kpi-sent').textContent = sent;
      $('#kpi-attack-name').textContent = st.attackName || 'Hệ thống đang chờ lệnh';
      if ($('#kpi-sent-detail')) {
        $('#kpi-sent-detail').textContent = `Đã phát: ${dispatched} · In-flight: ${inFlight}`;
      }
      $('#kpi-rps').textContent = `${st.currentRps ?? 0} RPS`;
      $('#kpi-timer').textContent = `${st.elapsedSeconds ?? 0}s / ${st.durationSeconds ?? 0}s (${pct}% · còn ${st.remainingSeconds ?? 0}s)`;
      if ($('#kpi-actual-rps')) {
        $('#kpi-actual-rps').textContent = `Thực đạt: ${st.actualRps ?? 0} RPS`;
      }
      $('#kpi-2xx').textContent = st.success2xx ?? 0;
      $('#kpi-4xx').textContent = `4xx: ${st.errors4xx ?? 0}`;
      $('#kpi-5xx').textContent = e5xx;
      $('#kpi-5xx-rate').textContent = `Tỷ lệ: ${rate5xx}%`;

      if ($('#kpi-lost')) $('#kpi-lost').textContent = lost;
      if ($('#kpi-lost-rate')) $('#kpi-lost-rate').textContent = `Tỷ lệ mất: ${lossRate}%`;
      if ($('#kpi-lost-breakdown')) {
        $('#kpi-lost-breakdown').textContent = `Drop: ${netErr} (TO:${timeoutErr}) · 5xx: ${e5xx} · Nghẽn: ${droppedLimit}`;
      }

      $('#kpi-latency').textContent = `${st.avgLatencyMs ?? 0} ms`;
      $('#kpi-net-err').textContent = `Network Drop: ${netErr} · Timeout: ${timeoutErr}`;

      const pill = $('#pill-worker');
      if (st.isAttacking) {
        pill.className = 'pill pill-live';
        pill.textContent = `🔥 Worker: ĐANG CHẠY (${st.currentRps} RPS · ${pct}% · ${st.remainingSeconds}s)`;
      } else if (activeTasks.length > 0) {
        pill.className = 'pill pill-live';
        pill.textContent = `⚙️ Đang chạy ${activeTasks.length} tác vụ (${activeTasks[0].id})`;
      } else if (st.lastStatusReason === 'COMPLETED') {
        pill.className = 'pill pill-ok';
        pill.textContent = `✅ Worker: Hoàn tất (${sent} RQ · Mất ${lost})`;
      } else {
        pill.className = 'pill pill-idle';
        pill.textContent = '● Worker: Đang chờ';
      }

      // Update Live Running Process Monitor
      const procBox = $('#process-monitor');
      if (procBox) {
        const badge = $('#proc-status-badge');
        const btnStopProc = $('#btn-stop-proc');
        const reason = st.lastStatusReason || (st.isAttacking ? 'RUNNING' : 'IDLE');

        procBox.classList.remove('is-running', 'is-done', 'is-idle');
        badge.classList.remove('is-running', 'is-done', 'is-stopped', 'is-idle');

        if (st.isAttacking) {
          procBox.classList.add('is-running');
          badge.classList.add('is-running');
          badge.textContent = `🔥 ĐANG CHẠY · ${st.currentRps} RPS`;
          btnStopProc?.classList.remove('hidden');
        } else if (activeTasks.length > 0) {
          procBox.classList.add('is-running');
          badge.classList.add('is-running');
          badge.textContent = `⚙️ ĐANG CHẠY TÁC VỤ (${activeTasks.length})`;
          btnStopProc?.classList.add('hidden');
        } else if (reason === 'COMPLETED') {
          procBox.classList.add('is-done');
          badge.classList.add('is-done');
          badge.textContent = '✅ HOÀN TẤT 100%';
          btnStopProc?.classList.add('hidden');
        } else if (reason === 'MANUAL_STOP' || reason === 'REPLACED') {
          procBox.classList.add('is-idle');
          badge.classList.add('is-stopped');
          badge.textContent = `⏹ ĐÃ DỪNG (${reason})`;
          btnStopProc?.classList.add('hidden');
        } else {
          procBox.classList.add('is-idle');
          badge.classList.add('is-idle');
          badge.textContent = '● ĐANG CHỜ LỆNH';
          btnStopProc?.classList.add('hidden');
        }

        $('#proc-title').textContent = st.attackId ? `${st.attackName || st.attackType}` : (activeTasks[0]?.label || 'Chưa có tiến trình tải nào đang chạy');
        $('#proc-meta').textContent = st.attackId
          ? `ID: ${st.attackId} · ${st.targetUrl || ''} · ${st.intensityLevel || 'medium'} / ${st.rampMode || 'gradual'}`
          : 'Chọn kịch bản bên dưới rồi nhấn Bắt đầu để theo dõi tiến trình trực tiếp';
        $('#proc-time-label').textContent = `${st.elapsedSeconds ?? 0}s / ${st.durationSeconds ?? 0}s (còn ${st.remainingSeconds ?? 0}s)`;
        $('#proc-pct-label').textContent = `${pct}%`;
        $('#proc-bar-fill').style.width = `${pct}%`;
        $('#proc-counters').textContent = `Mục tiêu tick: ${attempted} · Đã phát: ${dispatched} · Hoàn tất: ${sent} · Đang chờ (In-flight): ${inFlight}/250 · RQ mất: ${lost} (${lossRate}%)`;

        const tasksEl = $('#proc-active-tasks');
        if (tasksEl) {
          if (!activeTasks.length) {
            tasksEl.innerHTML = '';
          } else {
            tasksEl.innerHTML = activeTasks
              .map((t) => `<span class="proc-task-chip">⏳ ${escapeHtml(t.kind)} ${escapeHtml(t.id)} · ${t.elapsedSeconds}s/${t.durationSeconds}s (${t.progressPercent}%)</span>`)
              .join('');
          }
        }
      }

      const logBox = $('#terminal-http-logs');
      if (logBox && Array.isArray(data.recentLogs)) {
        if (!data.recentLogs.length) {
          logBox.innerHTML = '<div class="muted">Chưa có HTTP request nào...</div>';
        } else {
          logBox.innerHTML = data.recentLogs
            .map((l) => {
              const cls = l.statusCode >= 500 || l.statusCode === 0 ? 'log-5xx' : l.statusCode >= 400 ? 'log-4xx' : 'log-2xx';
              return `<div class="log-line ${cls}">[${escapeHtml(l.time)}] ${escapeHtml(l.method)} ${escapeHtml(l.endpoint)} -> HTTP ${l.statusCode} (${l.latencyMs}ms)</div>`;
            })
            .join('');
        }
      }
    } catch {
      // keep polling silently
    }
  }

  async function refreshK8sStatus() {
    const { targetUrl, targetDeployment } = getTarget();
    try {
      const qs = new URLSearchParams({ targetUrl, targetDeployment }).toString();
      const data = await apiJson(`/api/k8s/status?${qs}`);

      const k8sPill = $('#pill-k8s');
      const offlineBanner = $('#k8s-offline-banner');
      if (!data.inCluster) {
        k8sPill.className = 'pill pill-warn';
        k8sPill.textContent = '☸️ K8s: Standalone (Ngoài cụm)';
        offlineBanner?.classList.remove('hidden');
        $('#k8s-deployment-box').innerHTML = '<div class="muted">Không kết nối được K8s in-cluster API khi chạy local ngoài Pod.</div>';
        $('#k8s-pods-tbody').innerHTML = '<tr><td colspan="7" class="muted">Chỉ hiển thị khi console chạy trong cụm Kubernetes (test-lab).</td></tr>';
        $('#k8s-nodes-tbody').innerHTML = '<tr><td colspan="6" class="muted">N/A (Standalone mode)</td></tr>';
        $('#k8s-events-tbody').innerHTML = '<tr><td colspan="5" class="muted">N/A (Standalone mode)</td></tr>';
        $('#k8s-np-box').innerHTML = '<span class="muted">N/A</span>';
        return;
      }

      const dep = data.deployment || {};
      const depName = dep.name || targetDeployment;
      const targetPods = (data.pods || []).filter((p) => (p.name || '').startsWith(`${depName}-`));
      const readyPods = dep.ready ?? targetPods.filter((p) => p.ready).length;
      const desiredPods = dep.desired ?? targetPods.length;

      k8sPill.className = 'pill pill-ok';
      k8sPill.textContent = `☸️ K8s: ${depName} (${readyPods}/${desiredPods} Pods)`;
      offlineBanner?.classList.add('hidden');
      $('#k8s-deployment-box').innerHTML = `
        <div class="kv-item"><span>Deployment</span><strong>${escapeHtml(depName)}</strong></div>
        <div class="kv-item"><span>Version</span><strong>${escapeHtml(dep.version)}</strong></div>
        <div class="kv-item"><span>Replicas (Available / Ready / Desired)</span><strong>${dep.available ?? 0} / ${dep.ready ?? 0} / ${dep.desired ?? 0}</strong></div>
        <div class="kv-item"><span>Container Limits</span><strong>CPU: ${escapeHtml(dep.limits?.cpu || '--')} · RAM: ${escapeHtml(dep.limits?.memory || '--')}</strong></div>
      `;

      const nps = data.networkPolicies || [];
      $('#k8s-np-box').innerHTML = nps.length
        ? nps.map((np) => `<span class="badge badge-info">🛡️ ${escapeHtml(np)}</span>`).join('')
        : '<span class="muted">Chưa có NetworkPolicy nào trong namespace test-lab.</span>';

      $('#k8s-pods-tbody').innerHTML = (data.pods || []).length
        ? data.pods
            .map(
              (p) => `
            <tr>
              <td><code>${escapeHtml(p.name)}</code></td>
              <td>${escapeHtml(p.phase)}</td>
              <td>${p.ready ? '<span class="badge badge-pass">Ready</span>' : '<span class="badge badge-fail">NotReady</span>'}</td>
              <td>${p.restarts}</td>
              <td>${escapeHtml(p.nodeName)}</td>
              <td><code>${escapeHtml(p.podIP)}</code></td>
              <td>${escapeHtml(p.reason)}</td>
            </tr>`
            )
            .join('')
        : '<tr><td colspan="7" class="muted">Không tìm thấy Pod.</td></tr>';

      $('#k8s-nodes-tbody').innerHTML = (data.nodes || []).length
        ? data.nodes
            .map(
              (n) => `
            <tr>
              <td><strong>${escapeHtml(n.name)}</strong></td>
              <td>${n.ready ? '✅ True' : '❌ False'}</td>
              <td>${n.unschedulable ? '⚠️ Cordoned' : 'False'}</td>
              <td>${n.networkUnavailable ? '🔴 True' : 'False'}</td>
              <td>${n.memoryPressure ? '🟠 True' : 'False'}</td>
              <td>${n.diskPressure ? '🟠 True' : 'False'}</td>
            </tr>`
            )
            .join('')
        : '<tr><td colspan="6" class="muted">Không có dữ liệu Node.</td></tr>';

      $('#k8s-events-tbody').innerHTML = (data.events || []).length
        ? data.events
            .map(
              (e) => `
            <tr>
              <td>${e.time ? escapeHtml(new Date(e.time).toLocaleTimeString('vi-VN')) : '--'}</td>
              <td><span class="badge ${e.type === 'Warning' ? 'badge-fail' : 'badge-neutral'}">${escapeHtml(e.type)}</span></td>
              <td><strong>${escapeHtml(e.reason)}</strong></td>
              <td><code>${escapeHtml(e.object)}</code></td>
              <td>${escapeHtml(e.message)}</td>
            </tr>`
            )
            .join('')
        : '<tr><td colspan="5" class="muted">Chưa ghi nhận Event nào gần đây.</td></tr>';
    } catch (err) {
      const k8sPill = $('#pill-k8s');
      k8sPill.className = 'pill pill-bad';
      k8sPill.textContent = `☸️ K8s Error: ${err.message}`;
    }
  }

  async function pingTarget() {
    const pill = $('#pill-target-health');
    pill.className = 'pill pill-warn';
    pill.textContent = '🎯 Target: Đang ping...';
    try {
      const data = await apiJson('/api/attack/probe', {
        method: 'POST',
        body: JSON.stringify({ ...getTarget(), intensityLevel: 'low' }),
      });
      const r = data.probeResult || {};
      if (r.status >= 200 && r.status < 400) {
        pill.className = 'pill pill-ok';
        pill.textContent = `🎯 Target: OK HTTP ${r.status} (${r.duration}ms)`;
      } else {
        pill.className = 'pill pill-bad';
        pill.textContent = `🎯 Target: HTTP ${r.status || 'DROP'} (${r.duration || 0}ms)`;
      }
      return r;
    } catch (err) {
      pill.className = 'pill pill-bad';
      pill.textContent = `🎯 Target: Lỗi (${err.message})`;
      return null;
    }
  }

  // -----------------------------------------------------------
  // Event Binding
  // -----------------------------------------------------------
  function bindEvents() {
    // Tabs
    $$('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('.tab-btn').forEach((b) => b.classList.remove('active'));
        $$('.tab-pane').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        $(`#tab-${btn.dataset.tab}`)?.classList.add('active');
        if (btn.dataset.tab === 'k8s') refreshK8sStatus();
      });
    });

    // Target Preset switcher
    $('#target-preset').addEventListener('change', (e) => {
      const preset = PRESETS[e.target.value];
      if (preset) {
        $('#target-url').value = preset.url;
        $('#target-deployment').value = preset.deployment;
        pingTarget();
        refreshK8sStatus();
      }
    });

    $('#target-url')?.addEventListener('change', () => {
      pingTarget();
      refreshK8sStatus();
    });

    $('#target-deployment')?.addEventListener('change', () => {
      refreshK8sStatus();
    });

    $('#btn-ping').addEventListener('click', pingTarget);

    $('#btn-probe').addEventListener('click', async () => {
      const r = await pingTarget();
      if (r) {
        $('#builder-quick-result').textContent = `[1 Probe] ${r.endpoint} -> HTTP ${r.status} (${r.duration}ms)`;
        appendSuiteLog(`Probe ${r.endpoint} -> HTTP ${r.status} (${r.duration}ms)`, r.status >= 200 && r.status < 400 ? 'ok' : 'err');
      }
    });

    $('#btn-stop').addEventListener('click', () => apiJson('/api/attack/stop', { method: 'POST' }).then(pollAttackStatus));
    $('#btn-stop-attack-main').addEventListener('click', () => apiJson('/api/attack/stop', { method: 'POST' }).then(pollAttackStatus));
    $('#btn-stop-proc')?.addEventListener('click', () => apiJson('/api/attack/stop', { method: 'POST' }).then(pollAttackStatus));

    async function handleCleanAll() {
      appendSuiteLog('Đang thực thi Clean All (reset cờ chaos, xóa Pod Pending & NetworkPolicy)...');
      try {
        const data = await apiJson('/api/attack/clean-all', {
          method: 'POST',
          body: JSON.stringify(getTarget()),
        });
        $('#builder-quick-result').textContent = `[CLEAN ALL] ${(data.notes || []).join(' | ') || data.message}`;
        appendSuiteLog(`Clean All thành công: ${(data.notes || []).join(' | ')}`, 'ok');
        await Promise.all([pollAttackStatus(), refreshK8sStatus(), pingTarget()]);
      } catch (err) {
        appendSuiteLog(`Clean All thất bại: ${err.message}`, 'err');
      }
    }

    $('#btn-clean-all').addEventListener('click', handleCleanAll);
    $('#btn-k8s-cleanup').addEventListener('click', handleCleanAll);
    $('#btn-k8s-rollback').addEventListener('click', () => executeAction('ROLLBACK_DEPLOYMENT', 10, 'low').then(refreshK8sStatus));
    $('#btn-k8s-refresh').addEventListener('click', refreshK8sStatus);

    // Builder intensity, duration, ramp controls
    $$('#builder-intensity-pills .intensity-card').forEach((card) => {
      card.addEventListener('click', () => {
        $$('#builder-intensity-pills .intensity-card').forEach((c) => c.classList.remove('active'));
        card.classList.add('active');
        state.builderIntensity = card.dataset.level;
        const rps = state.catalog?.intensityLevels?.[state.builderIntensity]?.rps || 65;
        $('#builder-rps-slider').value = rps;
        $('#builder-rps-val').textContent = rps;
      });
    });

    $$('#builder-duration-pills .choice-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        $$('#builder-duration-pills .choice-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        state.builderDuration = parseInt(pill.dataset.dur, 10) || 30;
        $('#builder-duration-input').value = state.builderDuration;
      });
    });

    $('#builder-duration-input').addEventListener('change', (e) => {
      state.builderDuration = Math.min(Math.max(parseInt(e.target.value, 10) || 30, 5), 600);
      e.target.value = state.builderDuration;
    });

    $('#builder-rps-slider').addEventListener('input', (e) => {
      $('#builder-rps-val').textContent = e.target.value;
    });

    $$('#builder-ramp-pills .choice-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        $$('#builder-ramp-pills .choice-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        state.builderRamp = pill.dataset.ramp;
      });
    });

    $('#btn-start-attack').addEventListener('click', async () => {
      const vec = $('#builder-vector');
      const payload = {
        ...getTarget(),
        attackType: vec.value,
        attackName: vec.options[vec.selectedIndex]?.text || vec.value,
        durationSeconds: parseInt($('#builder-duration-input').value, 10) || state.builderDuration,
        targetRps: parseInt($('#builder-rps-slider').value, 10) || 65,
        intensityLevel: state.builderIntensity,
        rampMode: state.builderRamp,
      };
      try {
        await apiJson('/api/attack/start', { method: 'POST', body: JSON.stringify(payload) });
        appendSuiteLog(`Phát động tải ${payload.attackType} (${payload.durationSeconds}s @ ${payload.targetRps} RPS, ramp=${payload.rampMode})`, 'ok');
        await pollAttackStatus();
      } catch (err) {
        appendSuiteLog(`Không thể start attack: ${err.message}`, 'err');
      }
    });

    // Quick scale & actions in Builder tab
    $$('.quick-scale').forEach((btn) => {
      btn.addEventListener('click', () => executeAction('SCALE_REPLICAS', 8, btn.dataset.intensity).then(refreshK8sStatus));
    });

    $$('.quick-act').forEach((btn) => {
      btn.addEventListener('click', () =>
        executeAction(btn.dataset.action, parseInt(btn.dataset.dur || '6', 10), btn.dataset.intensity || 'medium')
      );
    });

    // Causes filters & global controls
    $$('#causes-group-filters .filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#causes-group-filters .filter-pill').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.selectedGroup = btn.dataset.group;
        renderCauses();
      });
    });

    $('#btn-apply-causes-global').addEventListener('click', () => {
      const dur = parseInt($('#causes-global-dur').value, 10);
      const inten = $('#causes-global-int').value;
      for (const sc of state.catalog?.rootCauseScenarios || []) {
        if (!state.scenarioConfigs[sc.id]) state.scenarioConfigs[sc.id] = {};
        if (dur >= 3 && dur <= 180) state.scenarioConfigs[sc.id].durationSeconds = dur;
        if (inten) state.scenarioConfigs[sc.id].intensityLevel = inten;
      }
      renderCauses();
      appendSuiteLog(`Đã áp dụng thời gian=${dur}s${inten ? `, mức độ=${inten}` : ''} cho tất cả 25 ca kiểm thử.`);
    });

    $('#btn-run-group-causes').addEventListener('click', () => runScenarioBatch(state.selectedGroup));
    $('#btn-run-all-causes').addEventListener('click', () => runScenarioBatch('all'));

    // Actions filters & global controls
    $$('#actions-section-filters .filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#actions-section-filters .filter-pill').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.selectedSection = btn.dataset.section;
        renderActions();
      });
    });

    $('#btn-apply-actions-global').addEventListener('click', () => {
      const dur = parseInt($('#actions-global-dur').value, 10);
      const inten = $('#actions-global-int').value;
      for (const act of state.catalog?.actionsCatalog || []) {
        if (!state.actionConfigs[act.id]) state.actionConfigs[act.id] = {};
        if (dur >= 2 && dur <= 120) state.actionConfigs[act.id].durationSeconds = dur;
        if (inten) state.actionConfigs[act.id].intensityLevel = inten;
      }
      renderActions();
      appendSuiteLog(`Đã áp dụng thời gian=${dur}s${inten ? `, mức độ=${inten}` : ''} cho tất cả 22 Actions.`);
    });

    $('#btn-run-section-actions').addEventListener('click', () => runActionBatch(state.selectedSection));
    $('#btn-run-all-actions').addEventListener('click', () => runActionBatch('all'));

    // Delegated clicks & inputs inside Causes and Actions containers
    $('#causes-container').addEventListener('click', (e) => {
      const pill = e.target.closest('.sc-int-pill');
      if (pill) {
        state.scenarioConfigs[pill.dataset.id].intensityLevel = pill.dataset.level;
        renderCauses();
        return;
      }
      const runBtn = e.target.closest('.btn-run-scenario');
      if (runBtn) executeScenario(runBtn.dataset.id);
    });

    $('#causes-container').addEventListener('change', (e) => {
      if (e.target.classList.contains('sc-dur-input')) {
        const val = Math.min(Math.max(parseInt(e.target.value, 10) || 15, 3), 180);
        e.target.value = val;
        state.scenarioConfigs[e.target.dataset.id].durationSeconds = val;
      }
    });

    $('#actions-container').addEventListener('click', (e) => {
      const pill = e.target.closest('.act-int-pill');
      if (pill) {
        state.actionConfigs[pill.dataset.id].intensityLevel = pill.dataset.level;
        renderActions();
        return;
      }
      const runBtn = e.target.closest('.btn-run-action');
      if (runBtn) executeAction(runBtn.dataset.id);
    });

    $('#actions-container').addEventListener('change', (e) => {
      if (e.target.classList.contains('act-dur-input')) {
        const val = Math.min(Math.max(parseInt(e.target.value, 10) || 10, 2), 120);
        e.target.value = val;
        state.actionConfigs[e.target.dataset.id].durationSeconds = val;
      }
    });

    $('#btn-clear-terminal').addEventListener('click', () => {
      state.suiteLogs = [];
      renderSuiteTerminal();
    });
  }

  // Boot
  (async function init() {
    bindEvents();
    renderSuiteTerminal();
    try {
      await loadCatalog();
    } catch (err) {
      appendSuiteLog(`Lỗi tải catalog từ backend: ${err.message}`, 'err');
    }
    await Promise.all([pollAttackStatus(), refreshK8sStatus(), pingTarget()]);
    setInterval(pollAttackStatus, 1000);
    setInterval(() => {
      if ($('#k8s-auto-refresh')?.checked) {
        refreshK8sStatus();
      }
    }, 5000);
  })();
})();
