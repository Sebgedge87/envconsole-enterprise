import { Button, Field, Input, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle } from "@fluentui/react-components";
import { useState, type ReactNode } from "react";

/** A focused task with its own actions and a way back to the current page. */
export function ActionDialog({ title, children, actions, close, busy, finished }: Readonly<{
  title: string; children: ReactNode; actions?: ReactNode; close: () => void; busy?: boolean; finished?: boolean;
}>) {
  return (
    <Dialog open onOpenChange={(_, d) => { if (!busy && !d.open) close(); }}>
      <DialogSurface className="action-dialog">
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent><div className="stack-form">{children}</div></DialogContent>
          <DialogActions>
            {actions}
            <Button disabled={busy} onClick={close}>{finished ? "Close" : "Cancel"}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

interface Review {
  title: string;
  detail: ReactNode;
  action: string;
  field?: "Reason" | "Note";
  required?: boolean;
  submit: (text: string) => Promise<unknown>;
}

/** Collect confirmation and any reason before the supplied action can start. */
export function useReview() {
  const [task, setTask] = useState<Review>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = (next: Review) => { setText(""); setError(""); setTask(next); };
  const confirm = async () => {
    if (!task || busy) return;
    setBusy(true);
    try {
      await task.submit(text.trim());
      setTask(undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const dialog = task && (
    <ActionDialog title={task.title} close={() => setTask(undefined)} busy={busy}
      actions={<Button appearance="primary" disabled={busy || (task.required && !text.trim())} onClick={confirm}>{task.action}</Button>}>
      <div>{task.detail}</div>
      {task.field && <Field label={task.field} required={task.required} hint={task.required ? "Required for this change." : "Optional"}>
        <Input value={text} maxLength={500} disabled={busy} onChange={(_, d) => setText(d.value)} />
      </Field>}
      {error && <p role="alert">{error}</p>}
    </ActionDialog>
  );
  return { open, dialog };
}
