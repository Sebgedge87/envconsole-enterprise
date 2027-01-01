/** Your settings: install the console as an app in its own window (Edge, Chrome). */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular, Checkmark20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { Section } from "./kit.js";
import { promptInstall, useInstallState } from "./install.js";

/** The "Install as an app" section. */
export function InstallApp() {
  const state = useInstallState();
  const [busy, setBusy] = useState(false);
  const note = "It's the same console in a window of its own, with its own icon. It keeps only its own page files on this computer, never client data, and needs the console running to show anything.";
  let body;
  if (state === "installed") body = <p><Checkmark20Regular aria-hidden="true" /> Installed: you're using the app now. To remove it, use the … menu at the top of its window, then <strong>Uninstall</strong>.</p>;
  else if (state === "offered") body = <Button appearance="primary" icon={<ArrowDownload20Regular />} disabled={busy} onClick={() => { setBusy(true); void promptInstall().finally(() => setBusy(false)); }}>Install</Button>;
  else body = <p>In Edge, open the … menu, then <strong>Apps</strong> › <strong>Install this site as an app</strong>. In Chrome, use the install icon at the end of the address bar. Other browsers may not offer it.</p>;
  return (
    <Section title="Install as an app" sub={note}>
      {body}
    </Section>
  );
}
