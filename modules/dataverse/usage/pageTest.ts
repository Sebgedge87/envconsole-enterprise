import { createHash } from "node:crypto";
import { join } from "node:path";
import { edgeBrowser, keptTests, pageOpenTest, pageTargets, saveTest, type TestBrowser } from "../../../legacy/src/core/pagetest.js";
import { legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import { can } from "../../../platform/identity/permissions.js";

export function pageTestHandlers(root?: string, launch: (dir:string)=>Promise<TestBrowser> = dir=>edgeBrowser({dir})): Record<string,RouteHandler> {
  let busy = false;
  async function scope(c:RouteCall) {
    if (!root || !c.selfApprove || !c.ctx.clientId) throw new HttpError(403,"Page tests require the local console.");
    const env=await c.environment(c.query.get("environment"));
    if (env.kind!=="dataverse") throw new HttpError(400,"Choose a Dataverse environment.");
    const key=createHash("sha256").update(JSON.stringify([c.ctx.orgId,c.ctx.clientId])).digest("hex");
    return {env:legacyEnv(env), store:legacyStore(c.store,c.ctx), dir:join(root,"edge-profiles",key)};
  }
  return {
    "GET /api/usage/tests": async c=>{
      const {env,store}=await scope(c);
      return {tests:await keptTests(store,env.url),canRun:can(c.ctx,c.access,"usage.run")};
    },
    "POST /api/usage/test": async c=>{
      const {env,store,dir}=await scope(c);
      const b=(c.body??{}) as Record<string,unknown>;
      const runs=Number(b.runs??3);
      if (!Number.isInteger(runs)||runs<1||runs>10) throw new HttpError(400,"Choose 1 to 10 opens.");
      if (b.record && !b.table) throw new HttpError(400,"Enter a table for the record.");
      const urls=b.urls??[];
      if (!Array.isArray(urls)||urls.length>10) throw new HttpError(400,"Choose up to ten pages.");
      for (const raw of urls) {
        const u=typeof raw==="string" && URL.canParse(raw) ? new URL(raw) : null;
        if (!u || u.username || u.password) throw new HttpError(400,"Enter a web address without credentials.");
      }
      let targets;
      try {
        targets=pageTargets(env,{table:String(b.table??""),record:String(b.record??""),app:String(b.app??""),urls});
      } catch(e) { throw new HttpError(400,(e as Error).message); }
      if (busy) throw new HttpError(409,"Wait for the current test to finish.");
      busy=true;
      try {
        const browser=await launch(dir).catch(()=>{throw new HttpError(503,"Could not open Microsoft Edge. Check it is installed and the test profile is available.");});
        const test=await pageOpenTest(env,targets,browser,{runs});
        // Keep timings without record IDs, URL parameters or browser diagnostics.
        for (const r of test.results) {
          r.target.url=new URL(r.target.url).origin;
          if (r.target.kind==="url") r.target.name=new URL(r.target.url).host;
          const failed="Page did not open. Check access and sign-in.";
          if (r.errors.length) r.errors=[failed];
          for (const run of r.runs) if (run.error) run.error=failed;
        }
        await saveTest(store,test);
        return test;
      } finally { busy=false; }
    }
  };
}
