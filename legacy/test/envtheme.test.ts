import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { headerBackground, readEnvTheme } from "../src/core/envtheme.js";
import { DEV, fakeFetch, fakeTokens } from "./helpers.js";

const read = (handler: Parameters<typeof fakeFetch>[0]) => readEnvTheme(new DataverseClient(DEV, fakeTokens, { fetchImpl: fakeFetch(handler).fn }));
const DEF = "dddddddd-0000-0000-0000-000000000001";
const defs = (c: { url: string }) => (decodeURIComponent(c.url).includes("settingdefinitions?") ? { body: { value: [{ settingdefinitionid: DEF, uniquename: "AppHeaderColors" }] } } : undefined);

test("the app header colour set on the environment's apps wins (the newer look)", async () => {
  const t = await read((c) => defs(c) ?? (c.url.includes("/appsettings?") ? { body: { value: [
    { value: '{"background":"#1b8c38","foreground":"#FFFFFF"}', "_parentappmoduleid_value@OData.Community.Display.V1.FormattedValue": "Sales Workspace" },
    { value: '{"background":"#1B8C38"}', "_parentappmoduleid_value@OData.Community.Display.V1.FormattedValue": "Membership" },
    { value: '{"background":"#7B134D"}', "_parentappmoduleid_value@OData.Community.Display.V1.FormattedValue": "Admin" }
  ] } } : c.url.includes("/themes?") ? { body: { value: [{ name: "Old", navbarbackgroundcolor: "#000000", type: false }] } } : undefined));
  assert.equal(t.color, "#1B8C38", "the colour most apps use");
  assert.match(t.source!, /Sales Workspace/);
});

test("then the environment-wide header colour, then a classic theme that isn't the standard black", async () => {
  assert.equal((await read((c) => defs(c) ?? (c.url.includes("/appsettings?") ? { body: { value: [] } } : c.url.includes("/organizationsettings?") ? { body: { value: [{ value: '{"background":"#3B79B7"}' }] } } : undefined))).color, "#3B79B7");
  const theme = (row: Record<string, unknown>) => read((c) => (c.url.includes("/themes?") ? { body: { value: [row] } } : undefined));
  assert.deepEqual(await theme({ name: "Cultivate", navbarbackgroundcolor: "#7B134D", type: false }), { color: "#7B134D", source: 'classic theme "Cultivate"', themeName: "Cultivate" });
  assert.equal((await theme({ name: "Copy of default", navbarbackgroundcolor: "#000000", maincolor: "#3B79B7", type: false })).color, "#3B79B7", "black bar: use the main colour");
  assert.equal((await theme({ name: "Copy of default", navbarbackgroundcolor: "#000000", type: false })).color, null, "black alone: keep the stage colour");
  assert.equal((await theme({ name: "CRM Default Theme", navbarbackgroundcolor: "#2E7D32", type: true })).color, null, "Microsoft's own theme");
  assert.equal(headerBackground("red; background:url(x)"), null, "only plain #RRGGBB colours are used");
  assert.equal(headerBackground("#2e7d32"), "#2E7D32");
});
