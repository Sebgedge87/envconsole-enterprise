import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, MessageBar, MessageBarActions, MessageBarBody, ProgressBar } from "@fluentui/react-components";
import { useEffect, useState, useSyncExternalStore } from "react";

type Task = { id?: string; title: string; detail?: string; done?: number; total?: number; started: number; hidden?: boolean };
type Notice = { id: string; intent: "success" | "error"; text: string; url?: string; filename?: string };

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
  const next: Task = { id, title, detail, started: started ?? existing?.started ?? Date.now(), hidden: existing?.hidden ?? false };
  update(existing ? pending.map((t) => (t.id === id ? next : t)) : [...pending, next]);
}

/** Update live step progress for a tracked background task. */
export function updateTrackedTask(id: string, patch: { detail?: string; done?: number; total?: number }) {
  if (!pending.some((t) => t.id === id)) return;
  update(pending.map((t) => (t.id === id ? { ...t, ...patch } : t)));
}

/** Remove a completed or failed tracked background task. */
export function finishTrackedTask(id: string) {
  if (!pending.some((t) => t.id === id)) return;
  update(pending.filter((t) => t.id !== id));
}

/** Show a cross-page banner when a background download completes, with a button to save it again. */
export function notifyDownloadReady(label: string, filename: string, url: string) {
  const id = String(Date.now()) + "-" + Math.random().toString(36).slice(2, 6);
  notices = [...notices, { id, intent: "success", text: `${label} is ready and has started downloading.`, filename, url }];
  emit();
}

/** Show a cross-page error banner if a background download fails. */
export function notifyDownloadError(label: string, message: string) {
  const id = String(Date.now()) + "-" + Math.random().toString(36).slice(2, 6);
  notices = [...notices, { id, intent: "error", text: `${label}: ${message}` }];
  emit();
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
export function ProgressDialog({ title, detail, started, done, total, hide }: {
  title: string; detail: string; started: number; done?: number; total?: number; hide: () => void;
}) {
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
  const detail = first.detail
    ? (first.total ? `${first.done ?? 0} of ${first.total} environments checked · ${first.detail}` : first.detail)
    : visible.map((t) => t.title).join(" · ");
  return <ProgressDialog
    title={first.id ? first.title : "Work in progress"}
    started={first.started}
    done={first.done}
    total={first.total}
    detail={detail}
    hide={() => update(pending.map((t) => (t.id ? { ...t, hidden: true } : t)).filter((t) => t.id))}
  />;
}

/** Cross-page banners for hidden background jobs and completed report downloads. */
export function ReadyDownloads() {
  const tasks = useSyncExternalStore(subscribe, () => pending);
  const items = useSyncExternalStore(subscribe, () => notices);
  const hidden = tasks.filter((t) => t.id && t.hidden);
  if (!hidden.length && !items.length) return null;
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
    {items.map((n) => (
      <MessageBar key={n.id} intent={n.intent}>
        <MessageBarBody>{n.text}</MessageBarBody>
        <MessageBarActions>
          {n.url && n.filename && <Button size="small" appearance="primary" onClick={() => triggerSave(n.url!, n.filename!)}>Download again</Button>}
          <Button size="small" appearance="subtle" onClick={() => dismissNotice(n.id)}>Dismiss</Button>
        </MessageBarActions>
      </MessageBar>
    ))}
  </>;
}
