/** Microsoft read and sign-in failures come back in plain words with what to do, not a bare reference. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readableFailure } from "../platform/http/server.js";
import { SignInError } from "../platform/connect/tokens.js";
import { BcReadError } from "../legacy/src/core/bcread.js";
import { SpReadError } from "../legacy/src/core/spread.js";

describe("readable failures", () => {
  it("explains Business Central, SharePoint, sign-in and network failures", () => {
    const bc = readableFailure(new BcReadError("Business Central (403): Insufficient privileges", 403))!;
    assert.match(bc.error, /Business Central refused the read/);
    assert.match(bc.error, /Insufficient privileges/);
    assert.match(bc.fix!, /administrator/);
    assert.match(readableFailure(new SpReadError("SharePoint (401): token expired", 401))!.error, /SharePoint didn't accept the sign-in/);
    assert.equal(readableFailure(new BcReadError("Business Central (429): slow down", 429))!.status, 429);
    assert.match(readableFailure(new SignInError("Sign in to this tenant first."))!.fix!, /Microsoft account/);
    assert.match(readableFailure(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }))!.error, /ENOTFOUND/);
    assert.equal(readableFailure(new Error("boom")), undefined);
  });
});
