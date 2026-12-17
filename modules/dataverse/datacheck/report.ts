/**
 * Data check reports: an interactive, self-contained HTML page (filter by rule, severity and data
 * set; search; sort) and an Excel workbook, for a run and for a before-and-after comparison. Pure.
 */
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import type { CompareResult, RunResult } from "./index.js";
import type { Check } from "./rules.js";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const when = (iso: string) => iso.slice(0, 16).replace("T", " ");
const n = (x: number) => x.toLocaleString("en-GB");

const STYLE = `:root{--ink:#1b1f24;--muted:#5b6470;--line:#d9dee4;--head:#f3f5f7;--bg:#fff;--err:#b42318;--errbg:#fde8e7;--warn:#8a5a00;--warnbg:#fff4d6;--ok:#13703a;--okbg:#e3f4ea;--bar:#1d4ed8}
@media (prefers-color-scheme:dark){:root{--ink:#e8eaed;--muted:#a2a9b3;--line:#3a4048;--head:#23272d;--bg:#16191d;--err:#ff8a80;--errbg:#3b1d1b;--warn:#f5c451;--warnbg:#3a2f12;--ok:#7bd99b;--okbg:#173322;--bar:#7aa2ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 "Segoe UI",system-ui,sans-serif;padding:32px max(4vw,16px)}
h1{font-size:30px;margin:0 0 4px}h2{font-size:20px;margin:32px 0 8px}.muted{color:var(--muted);font-size:13px}.mono{font-family:Consolas,monospace;font-size:12px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:20px 0}.tile{border:1px solid var(--line);border-radius:8px;padding:12px 14px}.tile b{display:block;font-size:28px;line-height:1.1}
.tile.err b{color:var(--err)}.tile.warn b{color:var(--warn)}.tile.ok b{color:var(--ok)}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
thead th{background:var(--head);font-size:13px;white-space:nowrap;cursor:pointer;user-select:none}thead th[data-sort]::after{content:" ↕";color:var(--muted)}
.sev{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px}.sev.error{background:var(--errbg);color:var(--err)}.sev.warning{background:var(--warnbg);color:var(--warn)}
.bars{display:grid;grid-template-columns:minmax(120px,280px) 1fr auto;gap:6px 12px;align-items:center;margin:8px 0 0}.bars .b{height:14px;border-radius:3px;background:var(--bar);min-width:2px}.bars .b.warning{background:var(--warn)}.bars .b.zero{background:var(--line)}
.bars button{all:unset;cursor:pointer;color:inherit;text-decoration:underline dotted}.bars button:focus-visible{outline:2px solid var(--bar)}
.filters{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;margin:12px 0}.filters select,.filters input{font:inherit;padding:5px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--ink);min-width:0}
.filters input{flex:1 1 220px}tr[hidden]{display:none}
@media print{.filters{display:none}body{padding:0}}`;

/** Inline script: filter the exceptions table by rule, severity, data set and text, and sort any table. */
const SCRIPT = `(function(){var t=document.getElementById('ex');if(t){var rows=[].slice.call(t.tBodies[0].rows),f={r:document.getElementById('fr'),s:document.getElementById('fs'),d:document.getElementById('fd'),q:document.getElementById('fq')},c=document.getElementById('count');
function go(){var r=f.r.value,s=f.s.value,d=f.d.value,q=f.q.value.trim().toLowerCase(),k=0;rows.forEach(function(x){var ok=(!r||x.dataset.rule===r)&&(!s||x.dataset.sev===s)&&(!d||x.dataset.set===d)&&(!q||x.textContent.toLowerCase().indexOf(q)>=0);x.hidden=!ok;if(ok)k++});c.textContent=k.toLocaleString()+' shown'}
[f.r,f.s,f.d].forEach(function(e){e.addEventListener('change',go)});f.q.addEventListener('input',go);
[].slice.call(document.querySelectorAll('[data-rulepick]')).forEach(function(b){b.addEventListener('click',function(){f.r.value=b.dataset.rulepick;go();t.scrollIntoView()})});go()}
[].slice.call(document.querySelectorAll('table.sortable')).forEach(function(tb){[].slice.call(tb.tHead.rows[0].cells).forEach(function(th,i){th.dataset.sort='';th.addEventListener('click',function(){var dir=th.dataset.dir==='a'?'d':'a';th.dataset.dir=dir;var b=tb.tBodies[0];[].slice.call(b.rows).sort(function(x,y){var p=x.cells[i].textContent,q=y.cells[i].textContent,a=Number.parseFloat(p.replace(/,/g,'')),bb=Number.parseFloat(q.replace(/,/g,''));var r=!Number.isNaN(a)&&!Number.isNaN(bb)?a-bb:p.localeCompare(q);return dir==='a'?r:-r}).forEach(function(r){b.appendChild(r)})})})})})();`;

const page = (title: string, body: string) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head><body>${body}<script>${SCRIPT}</script></body></html>`;

/** A run as an interactive HTML report. Pure. */
export function runHtml(r: RunResult, client?: string): string {
  const max = Math.max(1, ...r.rules.map((x) => x.count));
  const bars = r.rules.map((x) => `<button type="button" data-rulepick="${esc(x.id)}" title="${esc(x.describe)}">${esc(x.name)}</button><div><div class="b ${x.count ? x.severity : "zero"}" style="width:${Math.round((x.count / max) * 100)}%"></div></div><span>${n(x.count)}</span>`).join("");
  const sets = r.sets.map((s) => `<tr><td>${esc(s.label)}</td><td>${esc(s.display)}</td><td>${n(s.total)}${s.capped ? " (first 5,000)" : ""}</td><td>${n(s.passed)}</td><td>${n(s.withWarnings)}</td><td>${n(s.withErrors)}</td></tr>`).join("");
  const setName = new Map(r.sets.map((s) => [s.id, s.label]));
  const ex = r.exceptions.map((x) => `<tr data-rule="${esc(x.rule)}" data-sev="${x.severity}" data-set="${esc(x.set)}"><td><span class="sev ${x.severity}">${x.severity === "error" ? "Error" : "Warning"}</span></td><td>${esc(x.ruleName)}</td><td>${esc(x.name)}<div class="mono muted">${esc(x.id)}</div></td><td>${esc(x.column ?? "")}</td><td>${esc(x.value)}</td><td>${esc(x.detail)}</td>${r.sets.length > 1 ? ("<td>" + esc(setName.get(x.set)) + "</td>") : ""}</tr>`).join("");
  const opt = (v: string, l: string) => `<option value="${esc(v)}">${esc(l)}</option>`;
  const outputs = r.derivedNames.length ? r.sets.map((s) => s.outputs.length ? `<h2>Expected output · ${esc(s.label)}</h2><p class="muted">The first ${n(s.outputs.length)} records, with what the run should produce.</p><div class="scroll"><table class="sortable"><thead><tr><th>Record</th>${r.derivedNames.map((d) => "<th>" + esc(d) + "</th>").join("")}</tr></thead><tbody>${s.outputs.map((o) => "<tr><td>" + esc(o.name) + "<div class=\"mono muted\">" + esc(o.id) + "</div></td>" + r.derivedNames.map((d) => "<td>" + esc(o.values[d] ?? "") + "</td>").join("") + "</tr>").join("")}</tbody></table></div>` : "").join("") : "";
  const hist = r.history.length > 1 ? `<h2>Earlier runs</h2><div class="scroll"><table class="sortable"><thead><tr><th>When</th><th>Environment</th><th>Records</th><th>Passed</th><th>Warnings</th><th>Errors</th></tr></thead><tbody>${r.history.map((h) => "<tr><td>" + esc(when(h.at)) + "</td><td>" + esc(h.environment) + "</td><td>" + n(h.records) + "</td><td>" + n(h.passed) + "</td><td>" + n(h.withWarnings) + "</td><td>" + n(h.withErrors) + "</td></tr>").join("")}</tbody></table></div>` : "";
  return page(`Data check · ${r.check.name}`, `
<h1>${esc(r.check.name)}${client ? (" · " + esc(client)) : ""}</h1>
<p class="muted">Data check in ${esc(r.environment)} · ${esc(when(r.at))} UTC · by ${esc(r.by)}${r.check.description ? (" · " + esc(r.check.description)) : ""}</p>
<div class="tiles"><div class="tile"><b>${n(r.totals.records)}</b>records checked</div><div class="tile ok"><b>${n(r.totals.passed)}</b>passed</div><div class="tile warn"><b>${n(r.totals.withWarnings)}</b>with warnings only</div><div class="tile err"><b>${n(r.totals.withErrors)}</b>with errors</div><div class="tile"><b>${n(r.totals.exceptions)}</b>exceptions</div></div>
<h2>Exceptions by rule</h2><p class="muted">Choose a rule to filter the exceptions below.</p><div class="bars">${bars || "<span>No rules.</span>"}</div>
<h2>Data sets</h2><div class="scroll"><table class="sortable"><thead><tr><th>Data set</th><th>Table</th><th>Records</th><th>Passed</th><th>Warnings</th><th>Errors</th></tr></thead><tbody>${sets}</tbody></table></div>
<h2>Exceptions</h2>${r.truncated ? ("<p class=\"muted\">Showing the first " + n(r.exceptions.length) + " of " + n(r.totals.exceptions) + "; the Excel file and the counts above cover them all up to that limit.</p>") : ""}
<div class="filters"><select id="fr" aria-label="Rule">${opt("", "Every rule")}${r.rules.map((x) => opt(x.id, x.name)).join("")}</select><select id="fs" aria-label="Severity">${opt("", "Errors and warnings")}${opt("error", "Errors")}${opt("warning", "Warnings")}</select><select id="fd" aria-label="Data set"${r.sets.length > 1 ? "" : " hidden"}>${opt("", "Every data set")}${r.sets.map((s) => opt(s.id, s.label)).join("")}</select><input id="fq" type="search" placeholder="Search records, values and details" aria-label="Search"><span id="count" class="muted"></span></div>
<div class="scroll"><table id="ex" class="sortable"><thead><tr><th>Severity</th><th>Rule</th><th>Record</th><th>Column</th><th>Value</th><th>Detail</th>${r.sets.length > 1 ? "<th>Data set</th>" : ""}</tr></thead><tbody>${ex}</tbody></table></div>
${outputs}${hist}
<h2>Rules</h2><ul>${r.rules.map((x) => "<li><b>" + esc(x.name) + "</b> (" + x.severity + "): " + esc(x.describe) + "</li>").join("")}</ul>`);
}

/** A run as a workbook. Pure. */
export function runWorkbook(r: RunResult, check: Check): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const setName = new Map(r.sets.map((s) => [s.id, s.label]));
  const exRows = r.exceptions.map((x): XCell[] => [{ v: x.severity === "error" ? "Error" : "Warning", s: x.severity === "error" ? "red" : "amber" }, x.ruleName, x.name, x.id, x.column ?? "", x.value, { v: x.detail, s: "wrap" }, setName.get(x.set) ?? ""]);
  const outRows = r.sets.flatMap((s) => s.outputs.map((o): XCell[] => [s.label, o.name, o.id, ...r.derivedNames.map((d) => o.values[d] ?? "")]));
  return buildXlsx([
    {
      name: "Summary",
      rows: [
        [{ v: `Data check: ${r.check.name}`, s: "title" }],
        [{ v: `${r.environment}, ${when(r.at)} UTC, by ${r.by}.`, s: "muted" }],
        [],
        ["Records checked", "Passed", "With warnings only", "With errors", "Exceptions"].map(H),
        [{ v: r.totals.records, s: "num" }, { v: r.totals.passed, s: "num" }, { v: r.totals.withWarnings, s: "num" }, { v: r.totals.withErrors, s: "num" }, { v: r.totals.exceptions, s: "num" }],
        [],
        ["Rule", "Severity", "Exceptions", "What it checks"].map(H),
        ...r.rules.map((x): XCell[] => {
          const sValue = () => {
            if (x.count) {
              if (x.severity === "error") return "red";
              return "amber";
            }
            return "green";
          };
          return [x.name, x.severity === "error" ? "Error" : "Warning", { v: x.count, s: sValue() }, { v: x.describe, s: "wrap" }];
        }),
        [],
        ["Data set", "Table", "Records", "Passed", "Warnings", "Errors", "Capped at 5,000"].map(H),
        ...r.sets.map((s): XCell[] => [s.label, s.display, { v: s.total, s: "num" }, { v: s.passed, s: "num" }, { v: s.withWarnings, s: "num" }, { v: s.withErrors, s: "num" }, s.capped ? "Yes" : "No"])
      ],
      widths: [40, 14, 18, 60, 12, 12, 14]
    },
    { name: "Exceptions", rows: [["Severity", "Rule", "Record", "Record id", "Column", "Value", "Detail", "Data set"].map(H), ...exRows], widths: [10, 30, 30, 38, 22, 28, 70, 30], freezeRow: 2, ...(exRows.length ? { filter: `A1:H${exRows.length + 1}` } : {}) },
    ...(r.derivedNames.length ? [{ name: "Expected output", rows: [["Data set", "Record", "Record id", ...r.derivedNames].map(H), ...outRows], widths: [30, 30, 38, ...r.derivedNames.map(() => 20)], freezeRow: 2 }] : []),
    ...(r.history.length ? [{ name: "Earlier runs", rows: [["When (UTC)", "Environment", "By", "Records", "Passed", "Warnings", "Errors"].map(H), ...r.history.map((h): XCell[] => [when(h.at), h.environment, h.by, { v: h.records, s: "num" }, { v: h.passed, s: "num" }, { v: h.withWarnings, s: "num" }, { v: h.withErrors, s: "num" }])], widths: [18, 14, 24, 10, 10, 10, 10] }] : []),
    {
      name: "Check",
      rows: [
        ["Part", "Detail"].map(H),
        ...check.sets.map((s): XCell[] => {
          const textPart2 = () => {
            if (s.fetchXml) return " · FetchXML " + s.fetchXml;
            if (s.odataFilter) return " · filter " + s.odataFilter;
            return " · every record";
          };
          const textPart4 = () => {
            if (s.process) return String(s.process.kind) + " " + s.process.name + (s.process.step ? (" (" + s.process.step + ")") : "") + ": ";
            return "";
          };
          return ["Data set", { v: `${textPart4()}${s.table}${textPart2()}`, s: "wrap" }];
        }),
        ...check.relations.map((x): XCell[] => {
          const textPart3 = () => {
            if (x.kind === "parent") return String(x.lookup) + " → " + x.table;
            return String(x.table) + " through " + x.lookup + (x.filter ? (" where " + x.filter) : "");
          };
          return ["Related record", `${x.name}: ${textPart3()}`];
        }),
        ...check.derived.map((d): XCell[] => ["Expected output", { v: `${d.name} = ${d.formula}${d.check ? ("; check " + d.check) : ""}${d.expectIn ? ("; after the run " + d.expectIn + " should equal it") : ""}`, s: "wrap" }])
      ],
      widths: [18, 120]
    }
  ], { title: `Data check ${r.check.name}` });
}

/** A before-and-after comparison as HTML. Pure. */
export function compareHtml(r: CompareResult): string {
  const rows = r.rows.map((x) => {
    const textPart = () => {
      if (x.status === "changed") return "Changed";
      if (x.status === "unchanged") return "Not changed";
      return "Gone";
    };
    return `<tr data-rule="${x.status}" data-sev="${x.missed.length ? "error" : ""}" data-set=""><td>${esc(x.name)}<div class="mono muted">${esc(x.id)}</div></td><td>${textPart()}</td><td>${esc(x.missed.join("; "))}</td></tr>`;
  }).join("");
  return page(`Before and after · ${r.check.name}`, `
<h1>${esc(r.check.name)}: before and after</h1>
<p class="muted">${esc(r.environment)} · before ${esc(when(r.before))} UTC · after ${esc(when(r.at))} UTC</p>
<div class="tiles"><div class="tile"><b>${n(r.records)}</b>records before</div><div class="tile ok"><b>${n(r.changed)}</b>changed</div><div class="tile warn"><b>${n(r.unchanged)}</b>not changed</div><div class="tile err"><b>${n(r.gone)}</b>gone</div><div class="tile"><b>${n(r.stillMatched)}</b>still picked up by the query</div></div>
${r.expected.length ? ("<h2>Expected outputs</h2><div class=\"scroll\"><table class=\"sortable\"><thead><tr><th>Expected</th><th>Column</th><th>As expected</th><th>Not as expected</th></tr></thead><tbody>" + r.expected.map((e) => "<tr><td>" + esc(e.name) + "</td><td>" + esc(e.column) + "</td><td>" + n(e.met) + "</td><td>" + n(e.missed) + "</td></tr>").join("") + "</tbody></table></div>") : ""}
<h2>Records</h2><div class="filters"><select id="fr" aria-label="Status"><option value="">Every record</option><option value="changed">Changed</option><option value="unchanged">Not changed</option><option value="gone">Gone</option></select><select id="fs" aria-label="Expected"><option value="">With or without misses</option><option value="error">Expected output missed</option></select><select id="fd" hidden><option value=""></option></select><input id="fq" type="search" placeholder="Search" aria-label="Search"><span id="count" class="muted"></span></div>
<div class="scroll"><table id="ex" class="sortable"><thead><tr><th>Record</th><th>Status</th><th>Not as expected</th></tr></thead><tbody>${rows}</tbody></table></div>`);
}

/** A before-and-after comparison as a workbook. Pure. */
export function compareWorkbook(r: CompareResult): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  return buildXlsx([
    {
      name: "Summary",
      rows: [
        [{ v: `${r.check.name}: before and after`, s: "title" }],
        [{ v: `${r.environment}. Before ${when(r.before)} UTC, after ${when(r.at)} UTC.`, s: "muted" }],
        [],
        ["Records before", "Changed", "Not changed", "Gone", "Still picked up by the query"].map(H),
        [r.records, r.changed, r.unchanged, r.gone, r.stillMatched].map((v): XCell => ({ v, s: "num" })),
        [],
        ["Expected output", "Column", "As expected", "Not as expected"].map(H),
        ...r.expected.map((e): XCell[] => [e.name, e.column, { v: e.met, s: "num" }, { v: e.missed, s: e.missed ? "red" : "green" }])
      ],
      widths: [24, 18, 14, 16, 26]
    },
    { name: "Records", rows: [["Record", "Record id", "Status", "Not as expected"].map(H), ...r.rows.map((x): XCell[] => {
      const valueFor = () => {
        if (x.status === "changed") return "Changed";
        if (x.status === "unchanged") return "Not changed";
        return "Gone";
      };
      return [x.name, x.id, valueFor(), { v: x.missed.join("; "), s: x.missed.length ? "red" : "text" }];
    })], widths: [30, 38, 14, 60], freezeRow: 2, ...(r.rows.length ? { filter: `A1:D${r.rows.length + 1}` } : {}) }
  ], { title: `Data check ${r.check.name} before and after` });
}
