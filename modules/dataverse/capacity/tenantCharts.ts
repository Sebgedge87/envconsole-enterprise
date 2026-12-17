/**
 * SVG charts (for Word PNG rendering and HTML) and a self-contained offline interactive HTML
 * BI report for Tenant capacity. Zero external dependencies or network requests.
 */
import type { Snapshot } from "./tenant.js";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const trunc = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + "…" : s);
const fmtGb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`);

/** Stacked horizontal bar chart SVG showing Database, File and Log storage for the top environments. */
export function envStorageSvg(d: Snapshot): string {
  const rows = [...d.environments]
    .filter((e) => (e.total ?? 0) > 0)
    .sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
    .slice(0, 12);
  const w = 720;
  const labelW = 190;
  const valW = 90;
  const barW = w - labelW - valW - 24;
  const rowH = 28;
  const top = 52;
  const h = Math.max(150, top + rows.length * rowH + 44);
  const maxVal = Math.max(1, ...rows.map((r) => r.total ?? 0));

  const bars = rows.map((r, i) => {
    const y = top + i * rowH;
    const db = Math.max(0, r.database ?? 0);
    const file = Math.max(0, r.file ?? 0);
    const log = Math.max(0, r.log ?? 0);
    const dbW = (db / maxVal) * barW;
    const fileW = (file / maxVal) * barW;
    const logW = (log / maxVal) * barW;
    return [
      `<text x="${labelW - 10}" y="${y + 16}" text-anchor="end" font-size="11" fill="#242424">${esc(trunc(r.name, 26))}</text>`,
      `<rect x="${labelW}" y="${y + 4}" width="${barW}" height="16" rx="3" fill="#f0f2f5"/>`,
      dbW > 0 ? `<rect x="${labelW}" y="${y + 4}" width="${dbW.toFixed(1)}" height="16" rx="2" fill="#0f6cbd"/>` : "",
      fileW > 0 ? `<rect x="${(labelW + dbW).toFixed(1)}" y="${y + 4}" width="${fileW.toFixed(1)}" height="16" fill="#2b88d8"/>` : "",
      logW > 0 ? `<rect x="${(labelW + dbW + fileW).toFixed(1)}" y="${y + 4}" width="${logW.toFixed(1)}" height="16" rx="2" fill="#e8862b"/>` : "",
      `<text x="${labelW + barW + 8}" y="${y + 16}" font-size="11" font-weight="600" fill="#242424">${esc(fmtGb(r.total ?? 0))}</text>`
    ].join("");
  }).join("");

  const legendY = h - 18;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Segoe UI, Arial, sans-serif">
  <rect width="${w}" height="${h}" fill="#ffffff" rx="6"/>
  <text x="16" y="26" font-size="14" font-weight="700" fill="#0a4873">Storage by environment (top ${rows.length || 0})</text>
  <text x="16" y="42" font-size="11" fill="#616161">Reported Database, File and Log consumption</text>
  ${rows.length ? bars : `<text x="16" y="84" font-size="12" fill="#616161">No reported environment storage values available.</text>`}
  <rect x="${labelW}" y="${legendY - 10}" width="12" height="10" rx="2" fill="#0f6cbd"/><text x="${labelW + 17}" y="${legendY - 1}" font-size="11" fill="#424242">Database</text>
  <rect x="${labelW + 90}" y="${legendY - 10}" width="12" height="10" rx="2" fill="#2b88d8"/><text x="${labelW + 107}" y="${legendY - 1}" font-size="11" fill="#424242">File</text>
  <rect x="${labelW + 150}" y="${legendY - 10}" width="12" height="10" rx="2" fill="#e8862b"/><text x="${labelW + 167}" y="${legendY - 1}" font-size="11" fill="#424242">Log</text>
</svg>`;
}

/** Bar chart SVG comparing tenant Database, File and Log usage against allowance (or storage split when allowance is unavailable). */
export function allowanceSvg(d: Snapshot): string {
  const meters: { label: string; used: number; cap: number | null; color: string }[] = [
    { label: "Database", used: d.allowance?.database.used ?? d.totals.database ?? 0, cap: d.allowance?.database.total ?? null, color: "#0f6cbd" },
    { label: "File", used: d.allowance?.file.used ?? d.totals.file ?? 0, cap: d.allowance?.file.total ?? null, color: "#2b88d8" },
    { label: "Log", used: d.allowance?.log.used ?? d.totals.log ?? 0, cap: d.allowance?.log.total ?? null, color: "#e8862b" }
  ];
  const hasCap = meters.some((m) => m.cap !== null);
  const w = 720;
  const labelW = 90;
  const valW = 210;
  const barW = w - labelW - valW - 24;
  const rowH = 42;
  const top = 54;
  const h = top + meters.length * rowH + 34;
  const maxVal = Math.max(1, ...meters.flatMap((m) => [m.used, m.cap ?? 0]));

  const rows = meters.map((m, i) => {
    const y = top + i * rowH;
    const over = m.cap !== null && m.used > m.cap;
    const usedW = (m.used / maxVal) * barW;
    const capW = m.cap !== null ? (m.cap / maxVal) * barW : 0;
    const fill = over ? "#c50f1f" : m.color;
    let status;
    if (m.cap !== null) {
      if (over) status = `${fmtGb(m.used)} / ${fmtGb(m.cap)} (Over ${fmtGb(m.used - m.cap)})`;
      else status = `${fmtGb(m.used)} / ${fmtGb(m.cap)} (${fmtGb(m.cap - m.used)} left)`;
    }
    else status = fmtGb(m.used);
    return [
      `<text x="${labelW - 10}" y="${y + 18}" text-anchor="end" font-size="12" font-weight="600" fill="#242424">${m.label}</text>`,
      `<rect x="${labelW}" y="${y + 4}" width="${barW}" height="20" rx="4" fill="#f0f2f5"/>`,
      capW > 0 ? `<rect x="${labelW}" y="${y + 4}" width="${capW.toFixed(1)}" height="20" rx="4" fill="#dfe6ee"/>` : "",
      usedW > 0 ? `<rect x="${labelW}" y="${y + 7}" width="${usedW.toFixed(1)}" height="14" rx="3" fill="${fill}"/>` : "",
      capW > 0 ? `<line x1="${(labelW + capW).toFixed(1)}" y1="${y + 2}" x2="${(labelW + capW).toFixed(1)}" y2="${y + 26}" stroke="#0a4873" stroke-width="2"/>` : "",
      `<text x="${labelW + barW + 10}" y="${y + 18}" font-size="11" font-weight="${over ? "700" : "600"}" fill="${over ? "#c50f1f" : "#242424"}">${esc(status)}</text>`
    ].join("");
  }).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Segoe UI, Arial, sans-serif">
  <rect width="${w}" height="${h}" fill="#ffffff" rx="6"/>
  <text x="16" y="26" font-size="14" font-weight="700" fill="#0a4873">${hasCap ? "Tenant storage vs allowance" : "Tenant storage breakdown"}</text>
  <text x="16" y="42" font-size="11" fill="#616161">${hasCap ? "Vertical marker shows tenant allowance; red bars indicate overage" : "Total reported Database, File and Log storage across environments"}</text>
  ${rows}
</svg>`;
}

/** Self-contained offline interactive HTML BI report mirroring the Power BI Capacity project.
 *  Pre-renders the full dashboard statically (so it still displays if opened in a script-restricted viewer),
 *  and enhances with live MB/GB switching, tabs, search, sorting and drill-down in any browser. */
export function capacityHtml(d: Snapshot): string {
  const safeJson = JSON.stringify(d)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  const fmtInit = (n: number | null | undefined) =>
    n === null || n === undefined ? "—" : (n / 1024).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  const cntInit = (n: number | null | undefined) =>
    n === null || n === undefined ? "—" : Number(n).toLocaleString("en-GB", { maximumFractionDigits: 0 });

  const a = d.allowance;
  const tileItems = [
    ["Reported GB", d.totals.total, false, a?.total],
    ["Database GB", d.totals.database, false, a?.database],
    ["File GB", d.totals.file, false, a?.file],
    ["Log GB", d.totals.log, false, a?.log],
    ["Records", d.totals.records, true, undefined]
  ] as const;

  const staticTiles = tileItems.map(([label, v, isCount, meter]) => {
    const hasCap = !isCount && meter && meter.total !== null;
    let val;
    if (isCount) val = cntInit(v);
    else if (hasCap) val = `${fmtInit(meter.used ?? v)} of ${fmtInit(meter.total)}`;
    else val = fmtInit(v);
    let badge;
    if (hasCap && meter.remaining !== null) {
      if (meter.remaining < 0) badge = `<span class="chip bad">Over by ${esc(fmtInit(Math.abs(meter.remaining)))} GB</span>`;
      else badge = `<span class="chip ok">${esc(fmtInit(meter.remaining))} GB remaining</span>`;
    }
    else badge = "";
    return `<div class="card" style="margin:0"><div class="muted">${esc(label)}</div><div class="tile-val">${esc(val)}</div><div>${badge}</div></div>`;
  }).join("");

  const staticWarnings = (d.warnings ?? []).map((w) => `<div class="banner">${esc(w)}</div>`).join("");

  const staticEnvRows = d.environments.map((e) => {
    const stale = e.signInSource && e.signInSource !== "unavailable" && (e.kind || "").toLowerCase() !== "production" && (e.lastSignIn === null || (e.inactiveDays ?? 0) >= 180);
    let si;
    if (!e.signInSource || e.signInSource === "unavailable") si = "—";
    else si = `${esc(e.lastSignIn ? e.lastSignIn.slice(0, 10) : "None recorded")}${stale ? ' <span class="chip warn">Inactive &gt; 6m</span>' : ""}`;
    return `<tr><td><button type="button" class="link-btn" data-env="${esc(e.id)}">${esc(e.name)}</button></td><td>${esc(e.kind || "")}</td><td class="num">${esc(fmtInit(e.total))}</td><td class="num">${esc(fmtInit(e.database))}</td><td class="num">${esc(fmtInit(e.file))}</td><td class="num">${esc(fmtInit(e.log))}</td><td class="num">${esc(cntInit(e.records))}</td><td>${si}</td><td>${esc(e.coverage || "")}</td></tr>`;
  }).join("");

  const recs = d.recommendations ?? [];
  const staticRecRows = recs.length
    ? recs.map((r) => {
      const textPart = () => {
        if (r.priority === "high") return "bad";
        if (r.priority === "medium") return "warn";
        return "";
      };
      return `<tr><td><span class="chip ${textPart()}">${esc(r.priority)}</span></td><td>${esc(r.category)}</td><td>${esc(r.environment)}</td><td class="num">${esc(fmtInit(r.reclaimableMb))}</td><td><strong>${esc(r.title)}</strong><div class="muted">${esc(r.detail)}</div></td><td>${esc(r.action)}</td></tr>`;
    }).join("")
    : '<tr><td colspan="6" class="muted">No storage reduction recommendations.</td></tr>';

  const staticTableRows = d.tables.slice(0, 100).map((t) =>
    `<tr><td>${esc(t.environment)}</td><td>${esc(t.name)}</td><td class="mono">${esc(t.table)}</td><td class="num">${esc(fmtInit(t.database))}</td><td class="num">${esc(fmtInit(t.file))}</td><td class="num">${esc(fmtInit(t.log))}</td><td class="num">${esc(cntInit(t.records))}</td><td>${esc(t.measured || "—")}</td></tr>`
  ).join("");

  const envOptions = '<option value="">All environments</option>' +
    d.environments.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join("");

  const scriptLines = [
    `const D = ${safeJson};`,
    `let unit = "GB", tab = "overview", recFilter = "all";`,
    `const $ = (id) => document.getElementById(id);`,
    `const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));`,
    `const fmt = (n) => n === null || n === undefined ? "—" : (unit === "GB" ? n / 1024 : n).toLocaleString("en-GB", unit === "GB" ? { minimumFractionDigits: 2, maximumFractionDigits: 3 } : { maximumFractionDigits: 2 });`,
    `const cnt = (n) => n === null || n === undefined ? "—" : Number(n).toLocaleString("en-GB", { maximumFractionDigits: 0 });`,
    `function setUnit(u) {`,
    `  unit = u;`,
    `  $("uMB").className = u === "MB" ? "on" : "";`,
    `  $("uGB").className = u === "GB" ? "on" : "";`,
    `  renderAll();`,
    `}`,
    `function setTab(t) {`,
    `  tab = t;`,
    `  ["overview", "tables", "recs"].forEach((k) => {`,
    `    const cap = k[0].toUpperCase() + k.slice(1);`,
    `    $("p" + cap).className = k === t ? "" : "hide";`,
    `    $("t" + cap).className = k === t ? "on" : "";`,
    `  });`,
    `}`,
    `function pickEnv(id) {`,
    `  $("tblEnv").value = id;`,
    `  setTab("tables");`,
    `  renderTables();`,
    `}`,
    `function renderTiles() {`,
    `  const a = D.allowance;`,
    `  const items = [`,
    `    ["Reported " + unit, D.totals.total, false, a && a.total],`,
    `    ["Database " + unit, D.totals.database, false, a && a.database],`,
    `    ["File " + unit, D.totals.file, false, a && a.file],`,
    `    ["Log " + unit, D.totals.log, false, a && a.log],`,
    `    ["Records", D.totals.records, true, null]`,
    `  ];`,
    `  $("tiles").innerHTML = items.map(([l, v, isC, m]) => {`,
    `    const cap = !isC && m && m.total !== null;`,
    `    const val = isC ? cnt(v) : cap ? fmt(m.used ?? v) + " of " + fmt(m.total) : fmt(v);`,
    `    const badge = cap && m.remaining !== null`,
    `      ? (m.remaining < 0 ? '<span class="chip bad">Over by ' + fmt(Math.abs(m.remaining)) + " " + unit + "</span>" : '<span class="chip ok">' + fmt(m.remaining) + " " + unit + " remaining</span>")`,
    `      : "";`,
    `    return '<div class="card" style="margin:0"><div class="muted">' + esc(l) + '</div><div class="tile-val">' + esc(val) + "</div><div>" + badge + "</div></div>";`,
    `  }).join("");`,
    `}`,
    `function renderCharts() {`,
    `  const envs = [...D.environments].filter((e) => (e.total || 0) > 0).sort((x, y) => (y.total || 0) - (x.total || 0)).slice(0, 12);`,
    `  const maxE = Math.max(1, ...envs.map((e) => e.total || 0));`,
    `  $("envChart").innerHTML = envs.length ? envs.map((e) => {`,
    `    const db = (Math.max(0, e.database || 0) / maxE * 100).toFixed(2);`,
    `    const fi = (Math.max(0, e.file || 0) / maxE * 100).toFixed(2);`,
    `    const lo = (Math.max(0, e.log || 0) / maxE * 100).toFixed(2);`,
    `    return '<div class="bar-row"><button type="button" class="link-btn bar-lbl" data-env="' + esc(e.id) + '" title="' + esc(e.name) + '">' + esc(e.name) + '</button><div class="bar-track"><div class="bar-db" style="width:' + db + '%"></div><div class="bar-file" style="width:' + fi + '%"></div><div class="bar-log" style="width:' + lo + '%"></div></div><div style="text-align:right;font-weight:600">' + fmt(e.total) + " " + unit + "</div></div>";`,
    `  }).join("") : '<div class="muted">No reported storage values.</div>';`,
    `  const a = D.allowance;`,
    `  $("capTitle").textContent = a ? "Tenant storage vs allowance" : "Tenant storage breakdown";`,
    `  const ms = [`,
    `    ["Database", a ? a.database.used : D.totals.database, a ? a.database.total : null, "bar-db"],`,
    `    ["File", a ? a.file.used : D.totals.file, a ? a.file.total : null, "bar-file"],`,
    `    ["Log", a ? a.log.used : D.totals.log, a ? a.log.total : null, "bar-log"]`,
    `  ];`,
    `  const maxM = Math.max(1, ...ms.flatMap((m) => [m[1] || 0, m[2] || 0]));`,
    `  $("capChart").innerHTML = ms.map(([lbl, u, c, cls]) => {`,
    `    const over = c !== null && (u || 0) > c;`,
    `    const pct = (Math.max(0, u || 0) / maxM * 100).toFixed(2);`,
    `    const note = c !== null ? (over ? fmt(u) + " / " + fmt(c) + " " + unit + " (Over " + fmt(u - c) + ")" : fmt(u) + " / " + fmt(c) + " " + unit) : fmt(u) + " " + unit;`,
    `    return '<div class="bar-row" style="grid-template-columns:80px 1fr 165px"><div><strong>' + lbl + '</strong></div><div class="bar-track"><div class="' + (over ? "bar-bad" : cls) + '" style="width:' + pct + '%"></div></div><div style="text-align:right;font-size:12px;' + (over ? "color:var(--bad);font-weight:700" : "") + '">' + esc(note) + "</div></div>";`,
    `  }).join("");`,
    `}`,
    `function renderEnvs() {`,
    `  const q = ($("envSearch").value || "").toLowerCase();`,
    `  const rows = D.environments.filter((e) => !q || e.name.toLowerCase().includes(q) || (e.kind || "").toLowerCase().includes(q));`,
    `  $("envTable").innerHTML = '<thead><tr><th>Environment</th><th>Type</th><th class="num">Reported ' + unit + '</th><th class="num">Database ' + unit + '</th><th class="num">File ' + unit + '</th><th class="num">Log ' + unit + '</th><th class="num">Records</th><th>Last sign-in</th><th>Coverage</th></tr></thead><tbody>' + rows.map((e) => {`,
    `    const stale = e.signInSource && e.signInSource !== "unavailable" && (e.kind || "").toLowerCase() !== "production" && (e.lastSignIn === null || (e.inactiveDays || 0) >= 180);`,
    `    const si = !e.signInSource || e.signInSource === "unavailable" ? "—" : (e.lastSignIn ? e.lastSignIn.slice(0, 10) : "None recorded") + (stale ? ' <span class="chip warn">Inactive &gt; 6m</span>' : "");`,
    `    return '<tr><td><button type="button" class="link-btn" data-env="' + esc(e.id) + '">' + esc(e.name) + "</button></td><td>" + esc(e.kind || "") + '</td><td class="num">' + fmt(e.total) + '</td><td class="num">' + fmt(e.database) + '</td><td class="num">' + fmt(e.file) + '</td><td class="num">' + fmt(e.log) + '</td><td class="num">' + cnt(e.records) + "</td><td>" + si + "</td><td>" + esc(e.coverage || "") + "</td></tr>";`,
    `  }).join("") + "</tbody>";`,
    `}`,
    `function renderTables() {`,
    `  const env = $("tblEnv").value, q = ($("tblSearch").value || "").toLowerCase();`,
    `  const rows = D.tables.filter((t) => (!env || t.id === env) && (!q || t.table.toLowerCase().includes(q) || t.name.toLowerCase().includes(q))).slice(0, 500);`,
    `  $("tblTable").innerHTML = '<thead><tr><th>Environment</th><th>Table</th><th>Logical name</th><th class="num">Database ' + unit + '</th><th class="num">File ' + unit + '</th><th class="num">Log ' + unit + '</th><th class="num">Records</th><th>Measured</th></tr></thead><tbody>' + rows.map((t) => "<tr><td>" + esc(t.environment) + "</td><td>" + esc(t.name) + '</td><td class="mono">' + esc(t.table) + '</td><td class="num">' + fmt(t.database) + '</td><td class="num">' + fmt(t.file) + '</td><td class="num">' + fmt(t.log) + '</td><td class="num">' + cnt(t.records) + "</td><td>" + esc(t.measured || "—") + "</td></tr>").join("") + "</tbody>";`,
    `}`,
    `function renderRecs() {`,
    `  const all = D.recommendations || [];`,
    `  $("tRecs").textContent = "Recommendations (" + all.length + ")";`,
    `  $("recPills").innerHTML = ["all", "high", "medium", "low"].map((p) => '<button type="button" data-rec="' + p + '" class="' + (recFilter === p ? "on" : "") + '">' + p[0].toUpperCase() + p.slice(1) + "</button>").join("");`,
    `  const rows = recFilter === "all" ? all : all.filter((r) => r.priority === recFilter);`,
    `  $("recTable").innerHTML = rows.length ? '<thead><tr><th>Priority</th><th>Area</th><th>Environment</th><th class="num">Potential ' + unit + '</th><th>Finding</th><th>Recommended action</th></tr></thead><tbody>' + rows.map((r) => '<tr><td><span class="chip ' + (r.priority === "high" ? "bad" : r.priority === "medium" ? "warn" : "") + '">' + esc(r.priority) + "</span></td><td>" + esc(r.category) + "</td><td>" + esc(r.environment) + '</td><td class="num">' + fmt(r.reclaimableMb) + "</td><td><strong>" + esc(r.title) + '</strong><div class="muted">' + esc(r.detail) + "</div></td><td>" + esc(r.action) + "</td></tr>").join("") + "</tbody>" : '<tbody><tr><td class="muted">No storage reduction recommendations.</td></tr></tbody>';`,
    `}`,
    `function renderAll() { renderTiles(); renderCharts(); renderEnvs(); renderTables(); renderRecs(); }`,
    `document.addEventListener("click", (ev) => {`,
    `  const btn = ev.target && ev.target.closest ? ev.target.closest("button") : null;`,
    `  if (!btn) return;`,
    `  if (btn.dataset.env) { pickEnv(btn.dataset.env); return; }`,
    `  if (btn.dataset.rec) { recFilter = btn.dataset.rec; renderRecs(); return; }`,
    `  if (btn.dataset.unit) { setUnit(btn.dataset.unit); return; }`,
    `  if (btn.dataset.tab) { setTab(btn.dataset.tab); return; }`,
    `  if (btn.id === "btnPrint") { window.print(); }`,
    `});`,
    `$("envSearch").addEventListener("input", renderEnvs);`,
    `$("tblEnv").addEventListener("change", renderTables);`,
    `$("tblSearch").addEventListener("input", renderTables);`,
    `renderAll();`
  ].join("\n");

  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Tenant Capacity BI Report · ${esc(d.client)}</title>
<style>
:root{color-scheme:light dark;--bg:#f5f6f8;--card:#fff;--line:#e4e6eb;--text:#242424;--muted:#616161;--brand:#0f6cbd;--db:#0f6cbd;--file:#2b88d8;--log:#e8862b;--ok:#107c10;--bad:#c50f1f;--warn:#c46a10;--chip:#f0f2f5}
@media(prefers-color-scheme:dark){:root{--bg:#141414;--card:#212121;--line:#333;--text:#f5f5f5;--muted:#b3b3b3;--brand:#479ef5;--chip:#2d2d2d;--ok:#6ccb5f;--bad:#f47067;--warn:#f0a04b}}
*{box-sizing:border-box}body{margin:0;font-family:"Segoe UI",system-ui,sans-serif;background:var(--bg);color:var(--text);line-height:1.45}
.wrap{max-width:1280px;margin:0 auto;padding:20px}
header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:16px}
h1{margin:0;font-size:22px}h2{margin:0 0 8px;font-size:16px}.muted{color:var(--muted);font-size:13px}
.pills{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
button{font:inherit;font-size:13px;padding:6px 12px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--text);cursor:pointer}
button.on{background:var(--brand);color:#fff;border-color:var(--brand)}
button.link-btn{background:transparent;border:none;padding:0;color:var(--brand);font-weight:600;text-align:left}
button.link-btn:hover{text-decoration:underline}
.bar-lbl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:160px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;margin-bottom:16px}
.tile-val{font-size:22px;font-weight:700;margin:4px 0}
.chip{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;background:var(--chip)}
.chip.ok{color:var(--ok)}.chip.bad{color:var(--bad)}.chip.warn{color:var(--warn)}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:16px}
.bar-row{display:grid;grid-template-columns:160px 1fr 90px;gap:8px;align-items:center;margin:6px 0;font-size:12px}
.bar-track{height:16px;background:var(--chip);border-radius:4px;overflow:hidden;display:flex}
.bar-db{background:var(--db)}.bar-file{background:var(--file)}.bar-log{background:var(--log)}.bar-bad{background:var(--bad)}
.toolbar{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px;align-items:center}
input,select{font:inherit;font-size:13px;padding:6px 10px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--text)}
.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{font-weight:600;white-space:nowrap}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
.mono{font-family:ui-monospace,Consolas,monospace;font-size:12px}
.banner{padding:8px 12px;border-radius:8px;background:var(--chip);margin-bottom:10px;font-size:13px}
.hide{display:none}
svg{max-width:100%;height:auto}
@media print{button,.toolbar{display:none}.hide{display:block !important}.card{break-inside:avoid}}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Tenant capacity report · ${esc(d.client)}</h1>
      <div class="muted">${esc(d.environments.length + " environments · " + new Date(d.at).toLocaleString("en-GB"))} · Offline interactive BI snapshot</div>
    </div>
    <div class="pills">
      <button type="button" id="uMB" data-unit="MB">MB</button>
      <button type="button" id="uGB" data-unit="GB" class="on">GB</button>
      <button type="button" id="btnPrint">Print / PDF</button>
    </div>
  </header>
  <div id="warnings">${staticWarnings}</div>
  <div class="tiles" id="tiles">${staticTiles}</div>
  <div class="pills" style="margin-bottom:14px">
    <button type="button" id="tOverview" data-tab="overview" class="on">Overview</button>
    <button type="button" id="tTables" data-tab="tables">Tables (${d.tables.length})</button>
    <button type="button" id="tRecs" data-tab="recs">Recommendations (${recs.length})</button>
  </div>

  <div id="pOverview">
    <div class="grid2">
      <div class="card"><h2>Storage by environment (top 12)</h2><div id="envChart">${envStorageSvg(d)}</div>
        <div class="muted" style="margin-top:8px"><span class="chip" style="color:var(--db)">■ Database</span> <span class="chip" style="color:var(--file)">■ File</span> <span class="chip" style="color:var(--log)">■ Log</span></div>
      </div>
      <div class="card"><h2 id="capTitle">${a ? "Tenant storage vs allowance" : "Tenant storage breakdown"}</h2><div id="capChart">${allowanceSvg(d)}</div></div>
    </div>
    <div class="card">
      <h2>Environments</h2>
      <div class="toolbar"><input id="envSearch" placeholder="Filter environments…"/></div>
      <div class="scroll"><table id="envTable"><thead><tr><th>Environment</th><th>Type</th><th class="num">Reported GB</th><th class="num">Database GB</th><th class="num">File GB</th><th class="num">Log GB</th><th class="num">Records</th><th>Last sign-in</th><th>Coverage</th></tr></thead><tbody>${staticEnvRows}</tbody></table></div>
    </div>
  </div>

  <div id="pTables" class="hide">
    <div class="card">
      <h2>Tables</h2>
      <div class="toolbar">
        <select id="tblEnv">${envOptions}</select>
        <input id="tblSearch" placeholder="Search table or logical name…"/>
      </div>
      <div class="scroll"><table id="tblTable"><thead><tr><th>Environment</th><th>Table</th><th>Logical name</th><th class="num">Database GB</th><th class="num">File GB</th><th class="num">Log GB</th><th class="num">Records</th><th>Measured</th></tr></thead><tbody>${staticTableRows}</tbody></table></div>
    </div>
  </div>

  <div id="pRecs" class="hide">
    <div class="card">
      <h2>Suggested storage reductions</h2>
      <div class="pills" style="margin-bottom:10px" id="recPills"></div>
      <div class="scroll"><table id="recTable"><thead><tr><th>Priority</th><th>Area</th><th>Environment</th><th class="num">Potential GB</th><th>Finding</th><th>Recommended action</th></tr></thead><tbody>${staticRecRows}</tbody></table></div>
    </div>
  </div>
</div>
<script>
${scriptLines}
</script>
</body>
</html>`;
}
