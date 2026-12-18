/**
 * What goes in an environment's Address for each kind, and how to read what people paste.
 * People often paste a browser link (an Azure portal page, a Dataverse app link); these keep the part the
 * console needs. Pure.
 */

const GUID = /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i;

/** The subscription ID in a bare ID or any link containing /subscriptions/<id>; undefined when there isn't one. */
export function azureSubscriptionId(text: string): string | undefined {
  const t = text.trim();
  const inPath = /\/subscriptions\/([a-f0-9-]{36})/i.exec(t)?.[1];
  const id = inPath ?? (GUID.exec(t)?.[0] === t ? t : undefined);
  return id && GUID.test(id) ? id.toLowerCase() : undefined;
}

/** The https origin of a link, or undefined. */
function httpsOrigin(text: string): string | undefined {
  const t = text.trim();
  if (!URL.canParse(t)) return undefined;
  const u = new URL(t);
  return u.protocol === "https:" ? u.origin : undefined;
}

/**
 * Turns what was typed or pasted into the Address the console keeps for that kind, or explains what's needed.
 * Dataverse: the environment's https origin. Azure: the subscription ID. SharePoint: the site's https link without a
 * trailing slash. Business Central: a link or note (the Name must be the exact environment name).
 */
export function normaliseAddress(kind: string, text: string): { address: string } | { problem: string } {
  const t = text.trim();
  if (!t) return { problem: "Give the address." };
  if (kind === "azure") {
    const id = azureSubscriptionId(t);
    return id ? { address: id } : { problem: "For an Azure subscription, give its subscription ID (or paste the subscription's page link from the Azure portal)." };
  }
  if (kind === "dataverse") {
    const origin = httpsOrigin(t);
    return origin ? { address: origin } : { problem: "For Dataverse, give the environment's address, such as https://example.crm11.dynamics.com." };
  }
  if (kind === "sharepoint") {
    if (!httpsOrigin(t)) return { problem: "For SharePoint, give the site's address, such as https://example.sharepoint.com/sites/Projects." };
    const u = new URL(t);
    // Keep the site itself: https://host or https://host/sites/<name>, not a page inside it.
    const site = /^\/(?:sites|teams)\/[^/]+/i.exec(u.pathname)?.[0] ?? "";
    return { address: u.origin + site };
  }
  return { address: t };
}
