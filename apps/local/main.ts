import { pageTestHandlers } from "../../modules/dataverse/usage/pageTest.js";
/**
 * Local mode: the console on one PC, for one organisation ("local"), with a file store. The person
 * at the PC is the organisation admin. It listens on 127.0.0.1 only and refuses other Host names,
 * so a web page can't reach it through a DNS trick.
 */
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { ADMIN_HANDLERS, ADMIN_MANIFEST } from "../../platform/admin/admin.js";
import { CORE_MODULES, jobsOf, tilesOf, runnersOf, type LoadedModule } from "../modules.js";
import { startScheduleTimer } from "../../platform/jobs/schedules.js";
import { httpSelfFetch, setSelfFetch } from "../../platform/jobs/selffetch.js";
import { Directory } from "../../platform/directory/directory.js";
import { EventBus } from "../../platform/kernel/events.js";
import { ModuleRegistry } from "../../platform/kernel/registry.js";
import { createApiServer, type ServerOptions } from "../../platform/http/server.js";
import { FileBackend } from "../../platform/storage/filebackend.js";
import { OrgStore, type Backend } from "../../platform/storage/store.js";
import { systemContext, type Principal } from "../../platform/tenancy/context.js";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { accountStatus, aesProtector } from "../../platform/connect/delegated.js";
import type { FetchLike } from "../../platform/connect/contract.js";
import { localKey, localSignIn } from "./signin.js";

/** The organisation id used in local mode. */
export const LOCAL_ORG = "local";
/** The person at the PC. */
export const LOCAL_PRINCIPAL: Principal = { id: "local-user", kind: "staff", name: "Local user" };

/** What local mode needs. */
export interface LocalOptions {
  /** Folder for the data; a FileBackend is made there unless `backend` is given. */
  dataDir?: string;
  backend?: Backend;
  port?: number;
  staticDir?: string;
  /** The modules to load besides admin (default: the core functions). */
  modules?: LoadedModule[];
  /** Run scheduled jobs while the console is running (default true). */
  schedules?: boolean;
  /** How client systems are reached. Default: the person's own sign-in to each client (see signin.ts). */
  connect?: ServerOptions["connect"];
  /** The key that encrypts saved sign-ins (default: a key file in the data folder; a passed-in backend without a data folder gets a key for this run only). */
  signInKey?: Buffer;
  /** Stand-in for Microsoft's sign-in and reads (tests). */
  signInFetch?: Parameters<typeof localSignIn>[0]["fetch"];
  log?: (ref: string, error: unknown) => void;
}

/**
 * The person at the PC, named after the Microsoft account they signed in with (one small read per
 * request, so a sign-in or sign-out shows straight away). "You" before anyone has signed in.
 */
export function localPerson(backend: Backend): () => Promise<Principal> {
  const store = new OrgStore(backend, systemContext(LOCAL_ORG, undefined, "local-person"));
  return async () => {
    const s = await accountStatus(store, LOCAL_PRINCIPAL.id).catch(() => undefined);
    const name = s?.name ?? s?.account;
    return { ...LOCAL_PRINCIPAL, ...(name ? { name } : {}), ...(s?.account ? { account: s.account } : {}) };
  };
}

/** Only this PC's own names for the console are answered (stops DNS-rebinding pages). */
function localHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

/**
 * Makes sure the local person is organisation admin (once), so a fresh install can be used straight
 * away, and that local mode has every page: the plan is Professional unless someone chose otherwise.
 */
export async function ensureLocalAdmin(backend: Backend): Promise<void> {
  const ctx = systemContext(LOCAL_ORG, undefined, "local-setup");
  const store = new OrgStore(backend, ctx);
  const dir = new Directory(store, ctx);
  if (!(await store.getState("plan"))) await dir.setPlan({ plan: "professional" });
  const model = await dir.accessModel();
  if (!model.assignments.some((a) => a.principal === LOCAL_PRINCIPAL.id && a.roleId === "org-admin" && !a.clientId)) await dir.assign({ principal: LOCAL_PRINCIPAL.id, roleId: "org-admin" });
}

/** Starts local mode and resolves once it's listening. */
export async function startLocal(o: LocalOptions): Promise<{ server: Server; url: string; events: EventBus }> {
  const backend = o.backend ?? new FileBackend(o.dataDir ?? ".data");
  // The built web shell is in dist/web (from dist/apps/local/main.js: up to dist, then web).
  const staticDir = o.staticDir ?? resolve(fileURLToPath(import.meta.url), "../../../web");
  await ensureLocalAdmin(backend);
  let port = o.port ?? 4850;
  const signIn = localSignIn({ backend, orgId: LOCAL_ORG, principal: LOCAL_PRINCIPAL, protector: aesProtector(o.signInKey ?? (o.backend && !o.dataDir ? randomBytes(32) : await localKey(o.dataDir ?? ".data"))), port: () => port, ...(o.signInFetch ? { fetch: o.signInFetch, readFetch: o.signInFetch as unknown as FetchLike } : {}) });
  const modules: LoadedModule[] = [{ manifest: ADMIN_MANIFEST, handlers: ADMIN_HANDLERS }, signIn.module, ...(o.modules ?? CORE_MODULES)];
  const registry = new ModuleRegistry(modules.map((m) => m.manifest));
  const person = localPerson(backend);
  const events = new EventBus((e) => console.error("Event handler failed:", e));
  const server = createApiServer({
    backend,
    registry,
    handlers: Object.assign({}, ...modules.map((m) => m.handlers), pageTestHandlers(o.dataDir ?? ".data")),
    runners: runnersOf(modules),
    events,
    staticDir,
    // One person at this PC: they approve their own changes, with a reason where needed, and the audit log says so.
    selfApprove: true,
    jobs: jobsOf(modules),
    tiles: tilesOf(modules),
    ...(o.log ? { log: o.log } : {}),
    connect: o.connect ?? signIn.connect,
    outside: async (req, res, url) => {
      if (!localHost(req.headers.host, port)) return false;
      return signIn.outside(req, res, url);
    },
    authenticate: async (req) => {
      if (!localHost(req.headers.host, port)) return undefined;
      return { orgId: LOCAL_ORG, principal: await person() };
    }
  });
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  // Scheduled jobs (Settings › Schedules) run while the console is running, checked every five minutes.
  if (o.schedules !== false) {
    const stop = startScheduleTimer({ registry, works: jobsOf(modules), connect: o.connect ?? signIn.connect, log: (e) => console.error("A scheduled job failed:", e) }, backend, LOCAL_ORG);
    server.on("close", stop);
  }
  port = (server.address() as AddressInfo).port;
  // Scheduled report delivery fetches reports from this console, exactly as the Reports page does.
  setSelfFetch(httpSelfFetch(`http://127.0.0.1:${port}`));
  server.on("close", () => setSelfFetch(undefined));
  // Windows may send http://localhost (Microsoft's sign-in comes back there) to ::1, so listen there too when it's free.
  const v6 = createServer((req, res) => server.emit("request", req, res));
  v6.on("error", () => v6.close());
  v6.listen(port, "::1", () => v6.unref());
  server.on("close", () => v6.close());
  return { server, url: `http://127.0.0.1:${port}`, events };
}

// Run directly: node dist/apps/local/main.js [port]
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? 4850);
  startLocal({ port, dataDir: process.env.PCX_DATA ?? ".data" }).then(({ url }) => console.log(`Admin Console (local) on ${url}`));
}
