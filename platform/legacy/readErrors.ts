/** Bridge: recognises the original console's Business Central and SharePoint read errors. */
import { BcReadError } from "../../legacy/src/core/bcread.js";
import { SpReadError } from "../../legacy/src/core/spread.js";

/** The service, HTTP status and message of a Business Central or SharePoint/Graph read failure, or undefined. */
export function legacyReadFailure(e: unknown): { service: string; status: number; message: string } | undefined {
  if (e instanceof BcReadError) return { service: "Business Central", status: e.status, message: e.message };
  if (e instanceof SpReadError) return { service: /graph/i.test(e.message) ? "Microsoft Graph" : "SharePoint", status: e.status, message: e.message };
  return undefined;
}
