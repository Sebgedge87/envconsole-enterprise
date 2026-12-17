import { useState } from "react";
import { Button, Field, Input } from "@fluentui/react-components";
import { ActionDialog } from "./dialog.js";
import { download, type Me } from "./api.js";
import { useAction } from "./pages.js";

const formats: Record<string, string> = { docx: "Word", xlsx: "Excel", html: "HTML", zip: "report pack" };

/** Names are printed on this export only. The authenticated client and saved run stay unchanged. */
export function HealthDownload({ me, path, format, close }: Readonly<{ me: Me; path: string; format: string; close: () => void }>) {
  const [client, name] = useState(me.clients.find(c => c.id === me.client)?.name.slice(0,100) ?? "");
  const [preparedBy, author] = useState(me.principal.name?.slice(0,100) ?? "");
  const task = useAction();
  const save = async () => {
    if (await task.run(() => download(path, "health." + format, { client: client.trim(), preparedBy: preparedBy.trim() }))) close();
  };
  return <ActionDialog title="Health report details" close={close} busy={task.busy}
    actions={<Button appearance="primary" disabled={task.busy || !client.trim() || !preparedBy.trim()} onClick={save}>
      {task.busy ? "Preparing…" : "Download " + formats[format]}</Button>}>
    <p>These names apply to this download only.</p>
    <Field required label="Client name"><Input required maxLength={100} value={client} onChange={(_,d) => name(d.value)} /></Field>
    <Field required label="Prepared by"><Input required maxLength={100} value={preparedBy} onChange={(_,d) => author(d.value)} /></Field>
    {format === "zip" && <p>Includes Word, the supporting Excel workbook and an offline HTML report. Live personal data exports are separate.</p>}
    {task.note}
  </ActionDialog>;
}
