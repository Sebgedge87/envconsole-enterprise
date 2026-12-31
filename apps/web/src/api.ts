/** Talks to the console's API: JSON in and out, the chosen client in the x-client header. */

/** A page in the menu, from the modules' manifests. */
export interface MenuPage {
  route: string;
  title: string;
  group?: string;
  module: string;
}

/** How the shell looks. */
export interface Branding {
  productName: string;
  colour: string;
  level: "tinted" | "header" | "neutral";
  supportUrl?: string;
  logo?: string;
}

/** What /api/me returns. */
export interface Me {
  hosted?: boolean;
  canProbe?:boolean;
  principal: { id: string; name?: string; account?: string; kind: string };
  orgId: string;
  clients: { id: string; name: string; isTest: boolean; tenantId?: string }[];
  client: string | null;
  menu: MenuPage[];
  branding: Branding;
  plan: { plan: "essentials" | "professional"; trialEndsAt?: string };
  /** Every module, with the menu group its pages sit in and what it brings. */
  modules: { id: string; name: string; group?: string; pages?: string[]; jobs?: number; reports?: number }[];
  /** A local install: you approve your own changes. */
  selfApprove?: boolean;
  isAdmin?: boolean;
}

let currentClient: string | null = null;

/** Sets the client sent with every request. Call it before the pages for that client render. */
export function setClient(id: string | null): void {
  currentClient = id;
}

/** The client sent with requests now (pages read their data again when it changes). */
export function currentClientId(): string | null {
  return currentClient;
}

/** An error the API answered with, carrying its plain message. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const pageOf = () => (typeof location === "undefined" ? "" : (location.hash || "#/").split("?")[0]!);
let lastRead: { page: string; at: string } | undefined;
const readListeners = new Set<() => void>();

/** Records that the page read from Microsoft at `at` (the server says so on each answer that did). */
export function noteRead(at: string): void {
  const page = pageOf();
  if (lastRead?.page === page && lastRead.at >= at) return;
  lastRead = { page, at };
  for (const f of readListeners) f();
}

/** When this page last read from Microsoft, or undefined when it hasn't. */
export function readAtForPage(): string | undefined {
  return lastRead?.page === pageOf() ? lastRead.at : undefined;
}

/** Calls `f` whenever the page reads from Microsoft; returns the way to stop. */
export function onRead(f: () => void): () => void {
  readListeners.add(f);
  return () => { readListeners.delete(f); };
}

/** Asks every reader on the page to read again (the Refresh beside "Read 10:42 today"). */
export function refreshPage(): void {
  window.dispatchEvent(new Event("console:refresh"));
}

/** Calls the API and returns its JSON answer. `client` sends the call for another client than the chosen one. */
export async function api<T>(path: string, init: { method?: string; body?: unknown; client?: string } = {}): Promise<T> {
  // A file (an Excel workbook to import) is sent as it is; anything else as JSON.
  const file = typeof Blob !== "undefined" && init.body instanceof Blob;
  const type = file ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/json";
  const r = await fetch(path, {
    method: init.method ?? "GET",
    headers: { ...((init.client ?? currentClient) ? { "x-client": (init.client ?? currentClient)! } : {}), ...(init.body !== undefined ? { "content-type": type } : {}) },
    ...(init.body !== undefined ? { body: file ? (init.body as Blob) : JSON.stringify(init.body) } : {})
  });
  const readAt = r.ok && (init.method ?? "GET") === "GET" ? r.headers.get("x-read-from-microsoft") : null;
  if (readAt) noteRead(readAt);
  const text = await r.text();
  let data: unknown = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  if (!r.ok) {
    const d = data as { error?: string; fix?: string } | undefined;
    throw new ApiError(r.status, (d?.error ?? `The console answered ${r.status}.`) + (d?.fix ? ` ${d.fix}` : ""));
  }
  return data as T;
}

/** Downloads a file from the API, triggers the browser save, and returns the blob URL and filename so the caller can offer a re-download button. */
export async function downloadFile(path: string, fallbackName: string, post?: unknown, client?: string): Promise<{ url: string; filename: string }> {
  const c = client ?? currentClient;
  const headers: Record<string, string> = c ? { "x-client": c } : {};
  const r = await fetch(path, post === undefined ? { headers } : { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(post) });
  if (!r.ok) { const d = (await r.json().catch(() => ({}))) as { error?: string; fix?: string }; throw new ApiError(r.status, (d.error ?? "The download failed.") + (d.fix ? ` ${d.fix}` : "")); }
  const filename = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  // A report made earlier today: say so, and offer to read Microsoft again.
  const copyAt = r.headers.get("x-report-copy");
  if (copyAt && post === undefined) {
    const time = new Date(copyAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    window.dispatchEvent(new CustomEvent("pcx-report-copy", { detail: { text: `${filename} is today's copy, made at ${time}.`, refresh: () => void downloadFile(path + (path.includes("?") ? "&" : "?") + "refresh=1", fallbackName, undefined, client) } }));
  }
  return { url, filename };
}

/** Saves a table's rows, as shown, as an Excel workbook (built by the console; sent as a file so large tables fit). */
export async function exportTable(title: string, columns: string[], rows: (string | number | null)[][]): Promise<void> {
  const headers: Record<string, string> = { "content-type": "application/octet-stream", ...(currentClient ? { "x-client": currentClient } : {}) };
  const r = await fetch("/api/export/xlsx", { method: "POST", headers, body: JSON.stringify({ title, columns, rows }) });
  if (!r.ok) { const d = (await r.json().catch(() => ({}))) as { error?: string }; throw new ApiError(r.status, d.error ?? "The download failed."); }
  const filename = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "table.xlsx";
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Downloads a file from the API (sent with the client header) and saves it; with `post`, it is asked for by POST with that JSON body. */
export async function download(path: string, fallbackName: string, post?: unknown): Promise<void> {
  const { url } = await downloadFile(path, fallbackName, post);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** White-text contrast for a hex colour (the same sum the server uses). */
export function contrastWithWhite(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0;
  const n = Number.parseInt(m[1] as string, 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return 1.05 / (L + 0.05);
}

/** Reads a value kept in this browser (never throws). */
export function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Keeps a value in this browser (never throws). */
export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private windows can refuse; the shell works without it.
  }
}

/** Forgets the Microsoft sign-in on this PC, then opens Microsoft's sign-out page in a new tab so the Microsoft session ends too. */
export async function signOutOfMicrosoft(): Promise<void> {
  const r = await api<{ microsoftSignOut?: string }>("/api/signin/sign-out", { method: "POST", body: {} });
  if (r.microsoftSignOut?.startsWith("https://login.microsoftonline.com/")) {
    const a = document.createElement("a");
    a.href = r.microsoftSignOut;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.click();
  }
}
