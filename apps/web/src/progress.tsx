import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, MessageBar, MessageBarActions, MessageBarBody, ProgressBar } from "@fluentui/react-components";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Dismiss16Regular } from "@fluentui/react-icons";

type Task = { id?: string; title: string; detail?: string; done?: number; total?: number; started: number; hidden?: boolean; route?: string };
type Notice = { id: string; intent: "success" | "error" | "info"; text: string; url?: string; filename?: string; route?: string; action?: { label: string; confirm?: string; run: () => void } };

let pending: Task[] = [];
let notices: Notice[] = [];
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; };
function emit() {
  for (const notify of listeners) notify();
}
function update(tasks: Task[]) {
  pending = tasks;
  emit();
}

/** Delay short reads and actions. Each effect removes only its own task. */
export function useProgress(active: boolean, title: string) {
  useEffect(() => {
    if (!active || !title) return;
    const task: Task = { title, started: Date.now() };
    const timer = setTimeout(() => update([...pending, task]), 1200);
    return () => {
      clearTimeout(timer);
      if (pending.includes(task)) update(pending.filter((t) => t !== task));
    };
  }, [active, title]);
}

/** Start or update a named background task that stays visible across page navigation. */
export function startTrackedTask(id: string, title: string, detail?: string, started?: number) {
  const existing = pending.find((t) => t.id === id);
  const next: Task = { id, title, detail, started: started ?? existing?.started ?? Date.now(), hidden: existing?.hidden ?? false, route: existing?.route ?? (typeof location === "undefined" ? undefined : location.hash || "#/") };
  update(existing ? pending.map((t) => (t.id === id ? next : t)) : [...pending, next]);
}

/** Update live step progress for a tracked background task. */
export function updateTrackedTask(id: string, patch: { detail?: string; done?: number; total?: number }) {
  if (!pending.some((t) => t.id === id)) return;
  update(pending.map((t) => (t.id === id ? { ...t, ...patch } : t)));
}

/**
 * Remove a completed or failed tracked background task, and say so in a toast with a link back to the
 * page it started on. `silent` when another notice (such as a download) already covers it.
 */
export function finishTrackedTask(id: string, outcome: { error?: string; silent?: boolean } = {}) {
  const task = pending.find((t) => t.id === id);
  if (!task) return;
  update(pending.filter((t) => t.id !== id));
  if (outcome.silent) return;
  const name = task.title.replace(/: running$/, "");
  notify(outcome.error ? `${name} failed: ${outcome.error}` : `${name} finished.`, outcome.error ? "error" : "success", task.route);
}

const watching = new Set<string>();
/**
 * Keeps checking server-side work after you leave its page, then shows a toast with an Open button.
 * `poll` says whether it is done and what to say. One watcher per id.
 */
export function watchUntilDone(id: string, route: string, poll: () => Promise<{ done: boolean; text?: string; error?: boolean }>, every = 3000) {
  if (watching.has(id)) return;
  watching.add(id);
  const tick = async () => {
    let r: { done: boolean; text?: string; error?: boolean };
    try { r = await poll(); } catch { r = { done: false }; }
    if (!r.done) { setTimeout(() => void tick(), every); return; }
    watching.delete(id);
    if (r.text) notify(r.text, r.error ? "error" : "success", route);
  };
  setTimeout(() => void tick(), every);
}

/** Show a toast in the corner of every page, optionally with an Open button to a page. */
export function notify(text: string, intent: Notice["intent"] = "success", route?: string) {
  const id = String(Date.now()) + "-" + crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36).slice(0, 4);
  notices = [...notices, { id, intent, text, ...(route ? { route } : {}) }].slice(-5);
  emit();
}

/** Show a cross-page banner when a background download completes, with a button to save it again. */
export function notifyDownloadReady(label: string, filename: string, url: string) {
  const id = String(Date.now()) + "-" + crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36).slice(0, 4);
  notices = [...notices, { id, intent: "success" as const, text: `${label} is ready and has started downloading.`, filename, url }].slice(-5);
  emit();
}

/** Show a cross-page error banner if a background download fails. */
export function notifyDownloadError(label: string, message: string) {
  const id = String(Date.now()) + "-" + crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36).slice(0, 4);
  notices = [...notices, { id, intent: "error" as const, text: `${label}: ${message}` }].slice(-5);
  emit();
}

/** Says a download was today's kept copy, with a Refresh that asks first and then reads Microsoft again. */
export function notifyCopy(text: string, refresh: () => void) {
  const id = String(Date.now()) + "-" + crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36).slice(0, 4);
  notices = [...notices, { id, intent: "info" as const, text, action: { label: "Refresh", confirm: "Read Microsoft again and replace today's copy?", run: refresh } }].slice(-5);
  emit();
}

/** The first press of a notice's button asks; the second carries it out. */
function pressAction(id: string) {
  const n = notices.find((x) => x.id === id);
  if (!n?.action) return;
  if (n.action.confirm) {
    notices = notices.map((x) => (x.id === id ? { ...x, text: n.action!.confirm!, action: { label: "Yes, read again", run: n.action!.run } } : x));
    emit();
    return;
  }
  n.action.run();
  dismissNotice(id);
}

function dismissNotice(id: string) {
  const target = notices.find((n) => n.id === id);
  if (target?.url) URL.revokeObjectURL(target.url);
  notices = notices.filter((n) => n.id !== id);
  emit();
}

function triggerSave(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
}

/** Modal progress dialog with live elapsed time and optional determinate bar. */
export function ProgressDialog({ title, detail, started, done, total, hide }: Readonly<{
  title: string; detail: string; started: number; done?: number; total?: number; hide: () => void;
}>) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  return <Dialog open onOpenChange={(_, d) => { if (!d.open) hide(); }}>
    <DialogSurface className="action-dialog"><DialogBody>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <p role="status">{detail}</p>
        <ProgressBar aria-label={title} value={total && done != null ? Math.min(1, done / total) : undefined} />
        <p className="muted">Elapsed {Math.floor(seconds / 60)}m {seconds % 60}s · Hiding this dialog keeps the task running.</p>
      </DialogContent>
      <DialogActions><Button onClick={hide}>Hide progress</Button></DialogActions>
    </DialogBody></DialogSurface>
  </Dialog>;
}

/** Shell-level progress modal for active long-running reads and background downloads. */
export function PendingWork() {
  const tasks = useSyncExternalStore(subscribe, () => pending);
  const visible = tasks.filter((t) => !t.hidden);
  const first = visible[0];
  if (!first) return null;
  let detail;
  if (first.detail) {
    if (first.total) detail = `${first.done ?? 0} of ${first.total} environments checked · ${first.detail}`;
    else detail = first.detail;
  }
  else detail = visible.map((t) => t.title).join(" · ");
  return <ProgressDialog
    title={first.id ? first.title : "Work in progress"}
    started={first.started}
    done={first.done}
    total={first.total}
    detail={detail}
    hide={() => update(pending.map((t) => (t.id ? { ...t, hidden: true } : t)).filter((t) => t.id))}
  />;
}

/** Cross-page banners for hidden background jobs that are still running. */
export function ReadyDownloads() {
  const tasks = useSyncExternalStore(subscribe, () => pending);
  const hidden = tasks.filter((t) => t.id && t.hidden);
  if (!hidden.length) return null;
  return <>
    {hidden.map((t) => (
      <MessageBar key={t.id} intent="info">
        <MessageBarBody>
          {t.title}: {t.total ? `${t.done ?? 0} of ${t.total} environments checked` : "Running"}{t.detail ? ` · ${t.detail}` : ""}
        </MessageBarBody>
        <MessageBarActions>
          <Button size="small" onClick={() => update(pending.map((x) => (x.id === t.id ? { ...x, hidden: false } : x)))}>Show progress</Button>
        </MessageBarActions>
      </MessageBar>
    ))}
  </>;
}

/** Toasts in the bottom corner of every page: finished runs, reports and downloads, with Open and Dismiss. */
export function Toasts() {
  const items = useSyncExternalStore(subscribe, () => notices);
  useEffect(() => {
    const on = (e: Event) => { const d = (e as CustomEvent<{ text: string; refresh: () => void }>).detail; notifyCopy(d.text, d.refresh); };
    window.addEventListener("pcx-report-copy", on);
    return () => window.removeEventListener("pcx-report-copy", on);
  }, []);
  useEffect(() => {
    const timers = items.filter((n) => n.intent !== "error" && !n.url && !n.action).map((n) => setTimeout(() => dismissNotice(n.id), 15000));
    return () => timers.forEach(clearTimeout);
  }, [items]);
  if (!items.length) return null;
  return <div className="toasts" role="region" aria-label="Notifications">
    {items.map((n) => (
      <MessageBar key={n.id} intent={n.intent} className="toast" layout="multiline">
        <MessageBarBody>{n.text}</MessageBarBody>
        <MessageBarActions containerAction={<Button size="small" appearance="transparent" aria-label="Dismiss" icon={<Dismiss16Regular />} onClick={() => dismissNotice(n.id)} />}>
          {n.route && n.route !== location.hash && <Button size="small" appearance="primary" onClick={() => { location.hash = n.route!; dismissNotice(n.id); }}>Open</Button>}
          {n.url && n.filename && <Button size="small" appearance="primary" onClick={() => triggerSave(n.url!, n.filename!)}>Download again</Button>}
          {n.action && <Button size="small" appearance="primary" onClick={() => pressAction(n.id)}>{n.action.label}</Button>}
        </MessageBarActions>
      </MessageBar>
    ))}
  </div>;
}
