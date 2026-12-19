// FRP tunnel community page: its own options (magpie.options) and the
// pagebridge reads its package.json magpie.permissions declares (usage, providers).
(async () => {
  await magpie.ready;
  const $ = (id) => document.getElementById(id);
  const defs = { autoStart: true, checkEverySec: 60, frpcConfig: "" };
  let opts = { ...defs, ...((await magpie.options.get()) || {}) };
  $("autoStart").checked = !!opts.autoStart;
  $("checkEverySec").value = Number.isFinite(+opts.checkEverySec) ? +opts.checkEverySec : 60;
  $("frpcConfig").value = typeof opts.frpcConfig === "string" ? opts.frpcConfig : "";

  try {
    const s = await magpie.read("usage:summary", { period: "today" });
    $("uCalls").textContent = Number.isFinite(+s.calls) ? (+s.calls).toLocaleString() : "—";
    $("uTokens").textContent = Number.isFinite(+s.input) ? (+s.input + +s.output).toLocaleString() : "—";
    $("uCost").textContent = Number.isFinite(+s.cost) ? "$" + (+s.cost).toFixed(4) : "—";
  } catch {}
  try {
    const p = await magpie.read("providers:list");
    const n = Array.isArray(p) ? p.length : Array.isArray(p?.providers) ? p.providers.length : 0;
    $("pCount").textContent = n ? String(n) : "—";
  } catch {}

  $("frtForm").onsubmit = async (ev) => {
    ev.preventDefault();
    const next = {
      ...opts,
      autoStart: $("autoStart").checked,
      checkEverySec: Math.max(0, Math.min(3600, Math.trunc(Number($("checkEverySec").value) || 0))),
      frpcConfig: $("frpcConfig").value,
    };
    try {
      opts = { ...next, ...((await magpie.options.set(next)) || {}) };
      $("msg").textContent = "已保存";
      setTimeout(() => ($("msg").textContent = ""), 1500);
    } catch (e) {
      $("msg").textContent = String(e?.message || e);
    }
  };
})();
