// FRP tunnel page settings: read the plugin's own options through the
// page bridge and save them back (magpie.options.get / set).
(async () => {
  await magpie.ready;
  const $ = (id) => document.getElementById(id);
  const defs = { autoStart: true, checkEverySec: 60, frpcConfig: "" };
  let opts = { ...defs, ...((await magpie.options.get()) || {}) };
  $("autoStart").checked = !!opts.autoStart;
  $("checkEverySec").value = Number.isFinite(+opts.checkEverySec) ? +opts.checkEverySec : 60;
  $("frpcConfig").value = typeof opts.frpcConfig === "string" ? opts.frpcConfig : "";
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
