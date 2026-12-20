// FRP tunnel — the plugin's own page and dashboard.
// Talks only to its own /api/frptunnel/* endpoints and /api/plugins/builtin.
magpie.plugin("frptunnel", (ctx) => {
  let current = null, dash = null, range = "24h", timer = 0, es = null;
  let allCalls = [], callQ = "", callStatus = "", callSort = "new", lastLogs = "";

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
    if (!box || !dash) return;
    box.textContent = "";
    const lg = $id("frtChartLegend");
    if (lg) {
      const sum = (k) => (dash.series || []).reduce((a, p) => a + (+p[k] || 0), 0);
      const sc = dash.statusCounts || {};
      lg.textContent = "请求 " + sum("requests").toLocaleString() + " · Token " + sum("tokens").toLocaleString() +
        " · 2xx " + (sc["2xx"] || 0) + " / 4xx " + (sc["4xx"] || 0) + " / 5xx " + (sc["5xx"] || 0);
    }
    if (window.frptunnelChart) box.append(window.frptunnelChart.area(dash.series, { width: 880, height: 180 }));
    const mc = $id("frtModelChart");
    if (mc && window.frptunnelChart && window.frptunnelChart.stacked) {
      mc.textContent = "";
      mc.append(window.frptunnelChart.stacked(dash.series, (dash.byModel || []).slice(0, 4).map((x) => x.model)));
    }
  }

  function paintDash() {
    if (!dash) return;
    const D = window.frptunnelDashboard;
    D.renderKpis(dash.kpi, dash.series, dash.prev);
    D.renderTunnels(dash);
    D.renderModels(dash.byModel);
    D.renderErrors(dash.errorTop || []);
    let alerts = dash.alerts || [];
    if (dash.invalidAuth) alerts = [{ level: "warn", message: "已拦截无效 Key 请求 " + dash.invalidAuth + " 次" }].concat(alerts);
    D.renderAlerts(alerts);
    drawChart();
    const up = $id("frtUpdated");
    if (up) up.textContent = "更新于 " + new Date(dash.updatedAt || Date.now()).toLocaleTimeString() + " · SSE 实时（2s）";
    paintConnect();
  }

  function paintConnect() {
    const box = $id("frtConnect");
    if (!box || !dash) return;
    const t = (dash.tunnels || [])[0] || {};
    const base = "http://" + (dash.serverAddr || "SERVER") + ":" + (t.remotePort || "REMOTE_PORT") + "/v1";
    box.textContent = "export OPENAI_BASE_URL=" + base + "\nexport OPENAI_API_KEY=sk-frp-...\n\n" +
      "curl " + base + "/chat/completions \\\n  -H \"Authorization: Bearer sk-frp-...\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\"model\":\"auto/deepseek-v4.1-flash\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}'";
  }

  async function loadDashboard() {
    try { dash = await j("/api/frptunnel/dashboard?range=" + encodeURIComponent(range)); paintDash(); } catch {}
  }

  async function loadKeys() {
    try { const r = await j("/api/frptunnel/keys"); window.frptunnelDashboard.renderKeys(r.keys || []); } catch {}
  }

  function paintCalls() {
    let rows = allCalls.slice();
    if (callQ) { const q = callQ.toLowerCase(); rows = rows.filter((c) => JSON.stringify([c.model, c.path, c.keyName, c.keyId]).toLowerCase().includes(q)); }
    if (callStatus === "ok") rows = rows.filter((c) => c.status < 400);
    else if (callStatus === "4xx") rows = rows.filter((c) => c.status >= 400 && c.status < 500);
    else if (callStatus === "5xx") rows = rows.filter((c) => c.status >= 500);
    if (callSort === "slow") rows.sort((a, b) => (b.latencyMs || 0) - (a.latencyMs || 0));
    if (callSort === "cost") rows.sort((a, b) => (b.costUSD || 0) - (a.costUSD || 0));
    window.frptunnelDashboard.renderCalls(rows);
  }

  async function loadCalls() {
    try { const r = await j("/api/frptunnel/calls?limit=50"); allCalls = r.calls || []; paintCalls(); } catch {}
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
    try { const s = await j("/api/state"); const el = $id("frtMainPill"); if (el && s && s.gateway) el.textContent = "主网关 " + s.gateway + " ●"; } catch {}
  }

  async function loadHistory() {
    try {
      const h = await j("/api/frptunnel/history");
      const box = $id("frtHistory"); if (!box) return;
      box.textContent = "";
      for (const x of (h || []).slice(-20).reverse()) box.append(Object.assign(document.createElement("div"), { className: "frt-check-item", textContent: x.time + "  " + x.event }));
    } catch {}
  }

  function paintLogs() {
    const q = ($id("frtLogQ") || {}).value || "";
    const l = $id("frtLogs"); if (l) l.textContent = q ? lastLogs.split("\n").filter((x) => x.toLowerCase().includes(q.toLowerCase())).join("\n") : lastLogs;
  }

  function exportCSV() {
    const head = ["time", "key", "model", "status", "latencyMs", "promptTokens", "completionTokens", "costUSD", "path"];
    const q = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
    const lines = [head.join(",")].concat(allCalls.map((c) => [c.time, c.keyName, c.model, c.status, c.latencyMs, c.promptTokens, c.completionTokens, c.costUSD, c.path].map(q).join(",")));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv" }));
    a.download = "frptunnel-calls.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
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

  function connectES() {
    if (!window.EventSource) return false;
    if (es) es.close();
    es = new EventSource("/api/frptunnel/events?range=" + encodeURIComponent(range));
    es.onmessage = (e) => { try { dash = JSON.parse(e.data); paintDash(); } catch {} };
    es.onerror = () => { if (es) { es.close(); es = null; } if (!timer) timer = setInterval(refreshAll, 5000); };
    return true;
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
  <div id="frtAlerts"></div>
  <section id="frtKpis" class="frt-kpis"></section>
  <section class="frt-card">
    <div class="frt-card-head"><h3>流量</h3><div class="frt-chart-tabs"><button data-frt-range="1h">1h</button><button data-frt-range="24h">24h</button><button data-frt-range="7d">7d</button></div></div>
    <div id="frtChartLegend" class="frt-legend"></div>
    <div id="frtChart"></div>
    <div id="frtModelChart"></div>
  </section>
  <section class="frt-card"><div class="frt-card-head"><h3>错误 · Errors</h3></div><div id="frtErrors"></div></section>
  <div class="frt-grid2">
    <section class="frt-card"><div class="frt-card-head"><h3>隧道 · Tunnels</h3></div><div id="frtTunnels"></div><div id="frtModels"></div></section>
    <section class="frt-card"><div class="frt-card-head"><h3>API Keys</h3><button id="frtNewKey" class="frt-btn">+ 新建 Key</button></div><div id="frtKeys"></div></section>
  </div>
  <section class="frt-card"><div class="frt-card-head"><h3>最近请求 · Recent calls</h3><button id="frtReloadCalls" class="frt-btn">刷新</button></div>
    <div class="frt-callbar"><input id="frtCallQ" placeholder="搜索 model / key / path"><select id="frtCallStatus"><option value="">全部状态</option><option value="ok">2xx</option><option value="4xx">4xx</option><option value="5xx">5xx</option></select><select id="frtCallSort"><option value="new">最新优先</option><option value="slow">最慢优先</option><option value="cost">费用最高</option></select><button id="frtCallExport" class="frt-btn">导出 CSV</button></div>
    <div id="frtCalls"></div></section>
  <section class="frt-card"><div class="frt-card-head"><h3>自我检测</h3><button id="frtSelfCheck" class="frt-btn">重新检测</button></div><div id="frtCheck"></div></section>
  <details class="frt-details"><summary>设置</summary><div id="frtSettings"></div></details>
  <details class="frt-details"><summary>接入指引</summary><pre id="frtConnect"></pre><button class="frt-btn" id="frtCopyConnect">复制</button></details>
  <details class="frt-details"><summary>配置历史</summary><div id="frtHistory"></div></details>
  <details class="frt-details"><summary>导入 frpc 配置 / 回滚</summary>
    <div class="frt-file"><input type="file" id="frtFile" accept=".toml,.ini,.json,.conf"><button class="frt-btn" id="frtPreviewBtn">预览</button></div>
    <pre id="frtPreview"></pre>
    <p><button class="frt-btn" id="frtApply" disabled>应用配置</button> <button class="frt-btn" id="frtRollback">回滚上一版</button> <button class="frt-btn" id="frtStop">停用</button></p>
    <div class="frt-callbar"><input id="frtLogQ" placeholder="搜索日志"><button class="frt-btn" id="frtLogDL">下载日志</button></div>
    <pre id="frtLogs"></pre>
  </details>
  <div id="frtUpdated" class="frt-updated"></div>
</div>`,
    mount() {
      const repaint = () => { document.querySelectorAll("[data-frt-range]").forEach((b) => b.classList.toggle("on", b.dataset.frtRange === range)); };
      document.querySelectorAll("[data-frt-range]").forEach((b) => { b.onclick = async () => { range = b.dataset.frtRange; repaint(); await loadDashboard(); if (es) connectES(); }; });
      repaint();
      $id("frtRefreshBtn").onclick = refreshAll;
      $id("frtReloadCalls").onclick = loadCalls;
      $id("frtCallQ").oninput = () => { callQ = $id("frtCallQ").value; paintCalls(); };
      $id("frtCallStatus").onchange = () => { callStatus = $id("frtCallStatus").value; paintCalls(); };
      $id("frtCallSort").onchange = () => { callSort = $id("frtCallSort").value; paintCalls(); };
      $id("frtCallExport").onclick = exportCSV;
      $id("frtCopyConnect").onclick = () => { navigator.clipboard && navigator.clipboard.writeText($id("frtConnect").textContent); $id("frtCopyConnect").textContent = "已复制"; setTimeout(() => ($id("frtCopyConnect").textContent = "复制"), 1000); };
      $id("frtLogQ").oninput = paintLogs;
      $id("frtLogDL").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([lastLogs], { type: "text/plain" })); a.download = "frptunnel-frpc.log"; a.click(); };
      document.addEventListener("frtkeyschange", loadKeys);
      $id("frtPreviewBtn").onclick = async () => { const f = $id("frtFile").files[0]; if (f) await preview(await f.text(), f.name); };
      $id("frtApply").onclick = async () => { const text = (current && current._text) || ""; if (!text) return; const r = await post("/api/frptunnel/apply", { name: "frpc.toml", text }); alert(JSON.stringify(r)); await refreshAll(); };
      $id("frtRollback").onclick = async () => { alert(JSON.stringify(await post("/api/frptunnel/rollback"))); await refreshAll(); };
      $id("frtSelfCheck").onclick = async () => window.frptunnelDashboard.renderCheck(await post("/api/frptunnel/selfcheck"));
      $id("frtStop").onclick = async () => { await post("/api/frptunnel/stop"); await loadState(); };
      $id("frtNewKey").onclick = async () => {
        const name = prompt("API key name") || "key";
        const models = (prompt("允许的 models（逗号分隔，* 为全部）", "*") || "*").split(",").map((x) => x.trim()).filter(Boolean);
        const maxc = Number(prompt("maxConcurrency", "4") || 4);
        const maxr = Number(prompt("每日 maxRequests", "1000") || 1000);
        const r = await post("/api/frptunnel/keys", { name, models, maxConcurrency: maxc, limit: { window: "day", maxRequests: maxr } });
        if (r.secret) alert("这个 key 只显示一次，复制保存：\n" + r.secret);
        await loadKeys();
      };
      $id("frtLogs").textContent = "";
      loadSettings(); loadHistory(); refreshAll();
      j("/api/frptunnel/logs?tail=200").then((r) => { lastLogs = r.log || ""; paintLogs(); }).catch(() => {});
    },
    open() {
      if (!connectES() && !timer) timer = setInterval(refreshAll, 5000);
      refreshAll();
    },
    leave() { if (timer) { clearInterval(timer); timer = 0; } if (es) { es.close(); es = null; } },
  });
});
