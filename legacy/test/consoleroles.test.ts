import { test } from "node:test";
import assert from "node:assert/strict";
import { requiredRole, roleFromClaims } from "../src/core/consoleroles.js";

test("which console role each kind of request needs", () => {
  assert.equal(requiredRole("GET", "/api/runs/all"), "viewer");
  assert.equal(requiredRole("POST", "/api/usersettings/preview"), "viewer", "a preview only reads");
  assert.equal(requiredRole("POST", "/api/components/state"), "operator");
  assert.equal(requiredRole("POST", "/api/config/envvar"), "operator");
  assert.equal(requiredRole("GET", "/api/access/log"), "admin");
  assert.equal(requiredRole("POST", "/api/branding"), "admin");
  assert.equal(requiredRole("GET", "/api/branding"), "viewer");
  assert.equal(requiredRole("POST", "/api/account/projects"), "admin");
});

test("the highest EnvConsole role in the token wins; none gives the default", () => {
  assert.equal(roleFromClaims(["EnvConsole.Viewer", "envconsole.operator"], "viewer"), "operator");
  assert.equal(roleFromClaims(["Something.Else"], "viewer"), "viewer");
  assert.equal(roleFromClaims([], "none"), undefined);
});

test("everyone can see their own Dataverse access; only admins see the access log", () => {
  assert.equal(requiredRole("GET", "/api/access/all"), "viewer");
  assert.equal(requiredRole("GET", "/api/access/log.xlsx"), "admin");
});
