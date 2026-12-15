/**
 * The person button at the top right: your initials (and first name on wide screens), opening a menu
 * with who you're signed in as, light or dark, Your settings, Help, sign out and the version running.
 */
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Menu, MenuDivider, MenuGroup, MenuGroupHeader, MenuItem, MenuItemLink, MenuItemRadio, MenuList, MenuPopover, MenuTrigger, Tooltip } from "@fluentui/react-components";
import { Settings20Regular, QuestionCircle20Regular, Person20Regular, SignOut20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api, type Me } from "./api.js";
import { THEME_OPTIONS, setPref, usePrefs, type ThemeChoice } from "./prefs.js";

declare const __VERSION__: string | undefined;
/** The version and commit of this build, e.g. "0.1.0 · 528f888". */
export const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "development";

/** Up to two initials from a name ("Sam Example" → "SE"); an email uses the part before the @. */
export function initials(name: string): string {
  const words = name.split("@")[0]!.split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0]![0]! + words[words.length - 1]![0]! : (words[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}

/** Only authorised administration pages, shared by the cog and profile. */
export function SettingsMenu({ me, profile = false }: { me: Me; profile?: boolean }) {
  const pages = me.menu.filter(p => p.group === "Admin" && p.route !== "#/admin/approvals");
  if (!me.isAdmin || !pages.length) return null;
  return <Menu>
    <MenuTrigger disableButtonEnhancement={!profile}>
      {profile ? <MenuItem icon={<Settings20Regular />}>Administration</MenuItem> :
        <Button aria-label="Settings" appearance="subtle" icon={<Settings20Regular />} />}
    </MenuTrigger>
    <MenuPopover className="settings-popover"><MenuList>
      <MenuGroupHeader>Administration</MenuGroupHeader>
      {pages.map(p => <MenuItemLink key={p.route} href={p.route}>{p.title}</MenuItemLink>)}
    </MenuList></MenuPopover>
  </Menu>;
}

/** The button and its menu. */
export function PersonMenu({ me, on, narrow, canSignOut }: { me: Me; on: boolean; narrow: boolean; canSignOut: boolean }) {
  const prefs = usePrefs();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const name = me.principal.name ?? me.principal.id;
  const first = name.includes("@") ? name.split("@")[0] : name.split(/\s+/)[0];
  const signedIn = !!me.principal.account;
  const signOut = async () => {
    setBusy(true);
    setError("");
    try {
      await api("/api/signin/sign-out", { method: "POST", body: {} });
      location.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <>
      <Menu
        checkedValues={{ theme: [prefs.theme] }}
        onCheckedValueChange={(_, d) => d.name === "theme" && d.checkedItems[0] && setPref("theme", d.checkedItems[0] as ThemeChoice)}
      >
        <MenuTrigger disableButtonEnhancement>
          <Tooltip content={signedIn ? `Signed in as ${me.principal.account}` : `Signed in as ${name}`} relationship="description">
            <button type="button" className={`personbtn${on ? " on" : ""}`} aria-label={`${name}: your menu`}>
              <span className="person" aria-hidden="true">{initials(name)}</span>
              {!narrow && <span className="person-name">{first}</span>}
            </button>
          </Tooltip>
        </MenuTrigger>
        <MenuPopover>
          <div className="person-head">
            <strong>{name}</strong>
            {me.principal.account && me.principal.account !== name && <span>{me.principal.account}</span>}
            {!signedIn && <span>Not signed in to Microsoft</span>}
          </div>
          <MenuList>
            <MenuDivider />
            <MenuGroup>
              <MenuGroupHeader>Theme</MenuGroupHeader>
              {THEME_OPTIONS.map((o) => (
                <MenuItemRadio key={o.value} name="theme" value={o.value}>{o.label}</MenuItemRadio>
              ))}
            </MenuGroup>
            <MenuDivider />
            <MenuItemLink href="#/me" icon={<Person20Regular />}>Your settings</MenuItemLink>
            <SettingsMenu me={me} profile />
            <MenuItemLink href="#/help" icon={<QuestionCircle20Regular />}>Help</MenuItemLink>
            {signedIn && canSignOut && <MenuItem icon={<SignOut20Regular />} onClick={() => setConfirm(true)}>Sign out of Microsoft…</MenuItem>}
            <MenuDivider />
            <MenuItem disabled>Version {VERSION}</MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
      <Dialog open={confirm} onOpenChange={(_, d) => setConfirm(d.open)}>
        <DialogSurface className="action-dialog">
          <DialogBody>
            <DialogTitle>Sign out of Microsoft</DialogTitle>
            <DialogContent>
              Forget your Microsoft sign-in on this PC? The console can't read your clients' systems until you sign in again.
              {error && <p className="error">{error}</p>}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setConfirm(false)} disabled={busy}>Cancel</Button>
              <Button appearance="primary" onClick={signOut} disabled={busy}>Sign out</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}
