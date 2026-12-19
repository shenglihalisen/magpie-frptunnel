// FRP tunnel — the plugin's own page and dashboard.
// Talks only to its own /api/frptunnel/* endpoints and /api/plugins/builtin.
magpie.plugin("frptunnel", (ctx) => {
  let current = null, dash = null, range = "24h", timer = 0;

  const $id = (id) => document.getElementById(id);
  const j = (u, opt) => fetch(u, opt).then((r) => r.json());
  const post = (u, body) => j(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

  function paintHeader() {
    const st = $id("frtStatusPill");
    if (st && current) {
      const ok = current.status === "running";
      st.textContent = ok ? "● 运行中" : current.status === "failed" ? "✕ 异常" : "○ 已停止";
      st.className = "frt-status-pill " + (ok ? "frt-ok" : current.status === "failed" ? "frt-bad" : "");
    }
    const sub = $id("frtSub");
    if (sub && current) {
      const ports = (current.listenPorts || []).join(", ") || "—";
      sub.textContent = "listen 127.0.0.1:" + ports + " · frpc v" + (current.frpcVersion || "?") +
        (current.since ? " · since " + current.since.slice(11, 19) : "") + (current.lastErr ? " · " + current.lastErr : "");
    }
  }

  async function loadState() {
    try { current = await j("/api/frptunnel/state"); paintHeader(); if (current.lastCheck) window.frptunnelDashboard.renderCheck(current.lastCheck); } catch {}
  }

  function drawChart() {
    const box = $id("frtChart");
    if (!box) return;
    box.textContent = "";
    const lg = $id("frtChartLegend");
    if (lg && dash) {
      const sum = (k) => (dash.series || []).reduce((a, p) => a + (+p[k] || 0), 0);
      const sc = dash.statusCounts || {};
      lg.textContent = "请求 " + sum("requests").toLocaleString() + " · Token " + sum("tokens").toLocaleString() +
        " · 2xx " + (sc["2xx"] || 0) + " / 4xx " + (sc["4xx"] || 0) + " / 5xx " + (sc["5xx"] || 0);
    }
    if (dash && window.frptunnelChart) box.append(window.frptunnelChart.area(dash.series, { width: 880, height: 180 }));
  }

  async function loadDashboard() {
    try {
      dash = await j("/api/frptunnel/dashboard?range=" + encodeURIComponent(range));
      const D = window.frptunnelDashboard;
      D.renderKpis(dash.kpi, dash.series);
      D.renderTunnels(dash);
      D.renderModels(dash.byModel);
      drawChart();
      const up = $id("frtUpdated");
      if (up) up.textContent = "更新于 " + new Date(dash.updatedAt || Date.now()).toLocaleTimeString() + " · 每 5s 刷新";
    } catch {}
  }

  async function loadKeys() {
    try { const r = await j("/api/frptunnel/keys"); window.frptunnelDashboard.renderKeys(r.keys || []); } catch {}
  }

  async function loadCalls() {
    try { const r = await j("/api/frptunnel/calls?limit=50"); window.frptunnelDashboard.renderCalls(r.calls || []); } catch {}
  }

  async function loadSettings() {
    const box = $id("frtSettings");
    if (!box) return;
    let list;
    try { list = await j("/api/plugins/builtin"); } catch { return; }
    const me = Array.isArray(list) ? list.find((x) => x.id === "frptunnel") : null;
    if (!me || !me.schema) return;
    box.textContent = "";
    box.append(...magpie.ui.form(me.schema, me.config || {}, async (change) => {
      const r = await fetch("/api/plugins/builtin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "frptunnel", config: change }) });
      if (r.ok) { await post("/api/frptunnel/reload-settings"); await loadSettings(); }
    }));
  }

  async function loadMainGateway() {
    try {
      const s = await j("/api/state");
      const el = $id("frtMainPill");
      if (el && s && s.gateway) el.textContent = "主网关 " + s.gateway + " ●";
    } catch {}
  }

  async function refreshAll() {
    await Promise.all([loadState(), loadDashboard(), loadKeys(), loadCalls(), loadMainGateway()]);
  }

  async function preview(text, name) {
    const r = await post("/api/frptunnel/preview", { name: name || "frpc.toml", text });
    current = current || {}; current._text = text;
    $id("frtPreview").textContent = JSON.stringify(r, null, 2);
    if (r.ok) $id("frtApply").disabled = false;
  }

  ctx.slots.add("page", {
    key: "frptunnel",
    title: "FRP tunnel",
    html: `
<div id="frtPage" class="frt-dash">
  <header class="frt-top">
    <h1>FRP Tunnel</h1>
    <span id="frtStatusPill" class="frt-status-pill">…</span>
    <span id="frtSub" class="frt-sub"></span>
    <span id="frtMainPill" class="frt-sub"></span>
    <div class="frt-actions"><button class="frt-btn" id="frtRefreshBtn">刷新</button></div>
  </header>
  <section id="frtKpis" class="frt-kpis"></section>
  <section class="frt-card">
    <div class="frt-card-head"><h3>流量</h3><div class="frt-chart-tabs"><button data-frt-range="24h">24h</button><button data-frt-range="7d">7d</button></div></div>
    <div id="frtChartLegend" class="frt-legend"></div>
    <div id="frtChart"></div>
  </section>
  <div class="frt-grid2">
    <section class="frt-card"><div class="frt-card-head"><h3>隧道 · Tunnels</h3></div><div id="frtTunnels"></div><div id="frtModels"></div></section>
    <section class="frt-card"><div class="frt-card-head"><h3>API Keys</h3><button id="frtNewKey" class="frt-btn">+ 新建 Key</button></div><div id="frtKeys"></div></section>
  </div>
  <section class="frt-card"><div class="frt-card-head"><h3>最近请求 · Recent calls</h3><button id="frtReloadCalls" class="frt-btn">刷新</button></div><div id="frtCalls"></div></section>
  <section class="frt-card"><div class="frt-card-head"><h3>自我检测</h3><button id="frtSelfCheck" class="frt-btn">重新检测</button></div><div id="frtCheck"></div></section>
  <details class="frt-details"><summary>设置</summary><div id="frtSettings"></div></details>
  <details class="frt-details"><summary>导入 frpc 配置 / 回滚</summary>
    <div class="frt-file"><input type="file" id="frtFile" accept=".toml,.ini,.json,.conf"><button class="frt-btn" id="frtPreviewBtn">预览</button></div>
    <pre id="frtPreview"></pre>
    <p><button class="frt-btn" id="frtApply" disabled>应用配置</button> <button class="frt-btn" id="frtRollback">回滚上一版</button> <button class="frt-btn" id="frtStop">停用</button></p>
    <pre id="frtLogs"></pre>
  </details>
  <div id="frtUpdated" class="frt-updated"></div>
</div>`,
    mount() {
      const repaint = () => { document.querySelectorAll("[data-frt-range]").forEach((b) => b.classList.toggle("on", b.dataset.frtRange === range)); };
      document.querySelectorAll("[data-frt-range]").forEach((b) => { b.onclick = async () => { range = b.dataset.frtRange; repaint(); await loadDashboard(); }; });
      repaint();
      $id("frtRefreshBtn").onclick = refreshAll;
      $id("frtReloadCalls").onclick = loadCalls;
      $id("frtPreviewBtn").onclick = async () => {
        const f = $id("frtFile").files[0];
        if (f) await preview(await f.text(), f.name);
      };
      $id("frtApply").onclick = async () => {
        const text = (current && current._text) || "";
        if (!text) return;
        const r = await post("/api/frptunnel/apply", { name: "frpc.toml", text });
        alert(JSON.stringify(r)); await refreshAll();
      };
      $id("frtRollback").onclick = async () => { alert(JSON.stringify(await post("/api/frptunnel/rollback"))); await refreshAll(); };
      $id("frtSelfCheck").onclick = async () => window.frptunnelDashboard.renderCheck(await post("/api/frptunnel/selfcheck"));
      $id("frtStop").onclick = async () => { await post("/api/frptunnel/stop"); await loadState(); };
      $id("frtNewKey").onclick = async () => {
        const name = prompt("API key name") || "key";
        const r = await post("/api/frptunnel/keys", { name, models: ["*"], maxConcurrency: 4, limit: { window: "day", maxRequests: 1000 } });
        if (r.secret) alert("这个 key 只显示一次，复制保存：\n" + r.secret);
        await loadKeys();
      };
      $id("frtLogs").textContent = "";
      loadSettings(); refreshAll();
      j("/api/frptunnel/logs?tail=50").then((r) => { const l = $id("frtLogs"); if (l) l.textContent = r.log || ""; }).catch(() => {});
    },
    open() { if (!timer) timer = setInterval(refreshAll, 5000); refreshAll(); },
    leave() { if (timer) { clearInterval(timer); timer = 0; } },
  });
});
