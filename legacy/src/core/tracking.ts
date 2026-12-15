import { AsyncLocalStorage } from "node:async_hooks";
import type { EnvTracker } from "./environments.js";

/**
 * The progress tracker for the request being handled, if the page asked for one. Kept with the request
 * (not on the connection), so connections and what's remembered against them stay the same.
 */
export const trackingStore = new AsyncLocalStorage<EnvTracker>();
