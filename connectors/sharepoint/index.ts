/** SharePoint (add-on): a site's own REST API, read only. Sites and drives through Graph use the Graph connector. */
import { trimChar } from "../../platform/kernel/text.js";
import { createReader, type ConnectorManifest, type Reader, type ReaderOptions } from "../../platform/connect/contract.js";

/** The connector's manifest. */
export const SHAREPOINT: ConnectorManifest = {
  id: "sharepoint",
  name: "SharePoint",
  hosts: [/^[a-z0-9-]+\.sharepoint\.(com|us|cn|de)$/i, /^[a-z0-9-]+-admin\.sharepoint\.(com|us|cn|de)$/i],
  tenantPermissions: ["SharePoint: Sites.Read.All (application, with a certificate)", "Graph: Sites.Read.All, Reports.Read.All"],
  addOn: "sharepoint",
  resource: (base) => new URL(base).origin
};

/** A reader for one site's REST API (`_api/`). */
export function siteReader(siteUrl: string, o: Omit<ReaderOptions, "base">): Reader {
  const u = new URL(siteUrl);
  const path = trimChar(u.pathname, "/", "end");
  if (!/^(\/(sites|teams)\/[A-Za-z0-9._-]+)?$/.test(path)) throw new Error("That isn't a SharePoint site address.");
  return createReader(SHAREPOINT, { ...o, base: `${u.origin}${path}/_api/`, headers: { accept: "application/json;odata=nometadata", ...o.headers } });
}
