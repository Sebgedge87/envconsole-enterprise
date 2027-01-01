/**
 * The installable app: registers the service worker (apps/web/sw.js) and keeps the browser's install
 * offer (Edge and Chrome send it once, soon after the page loads) until Your settings asks for it.
 */
import { useEffect, useState } from "react";

interface InstallOffer extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> }

/** How the app stands: already running installed, installable now, or to be installed from the browser menu. */
export type InstallState = "installed" | "offered" | "menu";

let offer: InstallOffer | undefined;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

/** Whether the console is running as the installed app (its own window). */
const standalone = () => typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches;

/** The current install state. */
export function installState(): InstallState {
  if (standalone()) return "installed";
  return offer ? "offered" : "menu";
}

/** Shows the browser's install dialog, when it has offered one. Resolves true when the person installs. */
export async function promptInstall(): Promise<boolean> {
  const o = offer;
  if (!o) return false;
  await o.prompt();
  const { outcome } = await o.userChoice;
  offer = undefined;
  changed();
  return outcome === "accepted";
}

/** The install state, kept up to date. */
export function useInstallState(): InstallState {
  const [state, setState] = useState(installState);
  useEffect(() => {
    const f = () => setState(installState());
    listeners.add(f);
    return () => { listeners.delete(f); };
  }, []);
  return state;
}

/** Starts listening for the install offer and registers the worker. Only on https or this computer (127.0.0.1, localhost). */
export function startInstallable(): void {
  addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); offer = e as InstallOffer; changed(); });
  addEventListener("appinstalled", () => { offer = undefined; changed(); });
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  if (!("serviceWorker" in navigator) || (location.protocol !== "https:" && !local)) return;
  addEventListener("load", () => { navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => { /* The console works without it. */ }); });
}
