/**
 * The API call meter as an Excel workbook: a summary, one row per function, calls by endpoint,
 * by environment and by day. Counts only, as kept by meter.ts.
 */
import { buildXlsx, type XCell } from "../documents/xlsx.js";
import type { DayCalls } from "./meter.js";

/** A function as the Functions page lists it. */
export interface MeterFunction {
  module: string;
  name: string;
  pages: { title: string }[];
  routes: { changes?: boolean }[];
}

/**
 * The workbook for `days` (oldest first). With `host`, only calls to that host count.
 * `hostName` turns a host into an environment name where one is known. Pure.
 */
export function callsWorkbook(o: { client?: string; period: string; days: { date: string; functions: DayCalls }[]; functions: MeterFunction[]; hostName: (h: string) => string; host?: string; environment?: string }): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const share = (c: DayCalls[string]) => (o.host ? (c.hosts[o.host] ?? 0) : c.calls);
  type Row = { title: string; changes: boolean; runs: number; calls: number; max: number; hosts: Map<string, number> };
  const rows = new Map<string, Row>();
  const rowFor = (module: string): Row => {
    let r = rows.get(module);
    if (!r) {
      const f = o.functions.find((x) => x.module === module);
      const titleValue = () => {
        if (f) return f.pages.map((p) => p.title).join(" · ") || f.name;
        if (module === "changes") return "Approved changes";
        return module;
      };
      r = { title: titleValue(), changes: !!f?.routes.some((x) => x.changes), runs: 0, calls: 0, max: 0, hosts: new Map() };
      rows.set(module, r);
    }
    return r;
  };
  for (const f of o.functions) rowFor(f.module);
  const endpoints: XCell[][] = [];
  const byDay: XCell[][] = [];
  const byHost = new Map<string, number>();
  for (const d of o.days) {
    let dayTotal = 0;
    for (const c of Object.values(d.functions)) {
      const n = share(c);
      if (!n) continue;
      const r = rowFor(c.module);
      const part = n / c.calls;
      r.runs += c.runs;
      r.calls += n;
      r.max = Math.max(r.max, Math.round(c.max * part));
      dayTotal += n;
      for (const [h, k] of Object.entries(c.hosts)) if (!o.host || h === o.host) { r.hosts.set(h, (r.hosts.get(h) ?? 0) + k); byHost.set(h, (byHost.get(h) ?? 0) + k); }
      for (const [ep, k] of Object.entries(c.endpoints)) {
        const [method, ...rest] = ep.split(" ");
        endpoints.push([d.date, r.title, method ?? "GET", rest.join(" "), Math.round(k * part)]);
      }
    }
    if (dayTotal) byDay.push([d.date, dayTotal]);
  }
  const list = [...rows.values()].sort((a, b) => b.calls - a.calls || a.title.localeCompare(b.title));
  const total = list.reduce((a, r) => a + r.calls, 0);
  const scope = `${o.period}${o.environment ? (", " + o.environment + " only") : ""}`;
  return buildXlsx([
    {
      name: "Summary",
      rows: [
        [{ v: `API calls${o.client ? (" · " + o.client) : ""}`, s: "title" }],
        [{ v: `${scope}. Every request the console sent to Microsoft for this client: reads, changes and retries. Counts only.`, s: "muted" }],
        [],
        ["API calls", { v: total, s: "num" }],
        ["Functions that made calls", { v: list.filter((r) => r.calls).length, s: "num" }],
        ["Most in one run", { v: Math.max(0, ...list.map((r) => r.max)), s: "num" }],
        [],
        [{ v: "Microsoft's limits (about)", s: "head" }],
        [{ v: "Dataverse service protection: about 6,000 requests per user in any 5 minutes.", s: "wrap" }],
        [{ v: "Daily Power Platform requests: an allowance per licensed user per 24 hours (for example about 40,000 with Dynamics 365 Enterprise or Power Apps Premium).", s: "wrap" }]
      ],
      widths: [70, 14]
    },
    {
      name: "Functions",
      rows: [["Function", "Does", "Runs", "API calls", "Per run", "Most in one run", "Environments"].map(H),
        ...list.map((r): XCell[] => [r.title, r.changes ? "Reads and changes" : "Reads", { v: r.runs, s: "num" }, { v: r.calls, s: "num" }, { v: r.runs ? Math.round(r.calls / r.runs) : 0, s: "num" }, { v: r.max, s: "num" },
          [...r.hosts].sort((a, b) => b[1] - a[1]).map(([h, k]) => `${o.hostName(h)} ${k}`).join(", ")])],
      widths: [44, 18, 8, 10, 10, 14, 50], freezeRow: 2, filter: `A1:G${list.length + 1}`
    },
    {
      name: "By endpoint",
      rows: [["Date", "Function", "Method", "Endpoint", "Calls"].map(H), ...endpoints],
      widths: [12, 40, 8, 50, 10], freezeRow: 2, filter: `A1:E${endpoints.length + 1}`
    },
    {
      name: "By environment",
      rows: [["Environment", "Host", "API calls"].map(H), ...[...byHost].sort((a, b) => b[1] - a[1]).map(([h, k]): XCell[] => [o.hostName(h), h, { v: k, s: "num" }])],
      widths: [24, 44, 12], freezeRow: 2
    },
    {
      name: "By day",
      rows: [["Date", "API calls"].map(H), ...byDay.map(([d, n]): XCell[] => [d, { v: n as number, s: "num" }])],
      widths: [12, 12], freezeRow: 2
    }
  ], { title: "API calls" });
}
