// FRP tunnel — the plugin's own page (magpie.plugin page slot).
// Talks only to its own /api/frptunnel/* endpoints.
magpie.plugin("frptunnel", (ctx) => {
  let current = null;

  const $id = (id) => document.getElementById(id);
  const j = (u, opt) => fetch(u, opt).then((r) => r.json());

  async function loadState() {
    const s = await j("/api/frptunnel/state");
    current = s;
    const st = $id("frtStatus");
    if (st) st.textContent =
      "状态: " + s.status + " · 端口: " + ((s.listenPorts || []).join(", ") || "—") +
      " · 当前: " + (s.current ? s.current.slice(0, 12) : "未配置") +
      (s.lastErr ? " · " + s.lastErr : "");
    if (s.lastCheck) renderCheck(s.lastCheck);
  }

  function renderCheck(c) {
    const box = $id("frtCheck");
    if (!box) return;
    box.textContent = "";
    const head = document.createElement("div");
    head.textContent = "自检: " + c.level + " (" + JSON.stringify(c.counts) + ")";
    box.appendChild(head);
    for (const it of c.items || []) {
      const d = document.createElement("div");
      d.textContent = "[" + it.level + "] " + it.id + " — " + it.message + (it.hint ? " → " + it.hint : "");
      box.appendChild(d);
    }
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
      if (r.ok) await loadSettings();
    }));
  }

  async function preview(text, name) {
    const r = await j("/api/frptunnel/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name || "frpc.toml", text }) });
    current = current || {}; current._text = text;
    $id("frtPreview").textContent = JSON.stringify(r, null, 2);
    if (r.ok) $id("frtApply").disabled = false;
  }

  ctx.slots.add("page", {
    key: "frptunnel",
    title: "FRP tunnel",
    html: `
<div id="frtPage">
  <h2>FRP 隧道</h2>
  <h3>设置</h3><div id="frtSettings"></div>
  <div id="frtStatus">加载中…</div>
  <div id="frtCheck"></div>
  <p><input type="file" id="frtFile" accept=".toml,.ini,.json,.conf"><button id="frtPreviewBtn">预览</button></p>
  <pre id="frtPreview"></pre>
  <p><button id="frtApply" disabled>应用配置</button><button id="frtRollback">回滚上一版</button><button id="frtSelfCheck">自我检测</button><button id="frtStop">停用</button></p>
  <h3>API Key</h3><div id="frtKeys"></div>
  <p><button id="frtNewKey">新建 API Key</button></p>
  <h3>日志</h3><pre id="frtLogs"></pre>
</div>`,
    mount() {
      $id("frtPreviewBtn").onclick = async () => {
        const f = $id("frtFile").files[0];
        if (!f) return;
        await preview(await f.text(), f.name);
      };
      $id("frtApply").onclick = async () => {
        const text = (current && current._text) || "";
        if (!text) return;
        const r = await j("/api/frptunnel/apply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "frpc.toml", text }) });
        alert(JSON.stringify(r));
        await loadState();
      };
      $id("frtRollback").onclick = async () => { alert(JSON.stringify(await j("/api/frptunnel/rollback", { method: "POST" }))); await loadState(); };
      $id("frtSelfCheck").onclick = async () => renderCheck(await j("/api/frptunnel/selfcheck", { method: "POST" }));
      $id("frtStop").onclick = async () => { await j("/api/frptunnel/stop", { method: "POST" }); await loadState(); };
      $id("frtNewKey").onclick = async () => {
        const name = prompt("API key name") || "key";
        const r = await j("/api/frptunnel/keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, models: ["*"], maxConcurrency: 4, limit: { window: "day", maxRequests: 1000 } }) });
        if (r.secret) alert("这个 key 只显示一次，复制保存：\n" + r.secret);
        await loadKeys();
      };
      $id("frtLogs").textContent = (await j("/api/frptunnel/logs?tail=50")).log || "";
      loadSettings(); loadState(); loadKeys();
    },
    open() { loadSettings(); loadState(); },
  });

  async function loadKeys() {
    const r = await j("/api/frptunnel/keys");
    const box = $id("frtKeys");
    if (!box) return;
    box.textContent = JSON.stringify(r.keys || [], null, 1);
  }
});
