import { inflateRawSync } from "node:zlib";
import type { EnvConfig } from "../src/core/config.js";
import type { TokenSource } from "../src/core/auth.js";

export const DEV: EnvConfig = { name: "DEV", url: "https://org-dev.crm11.dynamics.com", managed: false };
export const PROD: EnvConfig = { name: "PROD", url: "https://org.crm11.dynamics.com", managed: true };

export const fakeTokens: TokenSource = { token: async () => "test-token" };

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

type Handler = (call: Call) => { status?: number; body?: unknown; headers?: Record<string, string> } | undefined;

export const ADMIN_USER = { fullname: "Test Admin", domainname: "admin@example.com", systemuserroles_association: [{ name: "System Administrator", _roletemplateid_value: "627090ff-40a3-4053-8790-584edc5be201" }] };

/** A fetch stand-in that records calls and answers from a handler. */
export function fakeFetch(handler: Handler) {
  const calls: Call[] = [];
  const fn = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const call = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(call);
    let r = handler(call);
    // Role checks: unless a test answers them itself, the signed-in user is a System Administrator.
    const roleLookup = url.includes("_roletemplateid_value") && /systemusers\(/.test(url);
    if (roleLookup && !(r?.body && typeof r.body === "object" && "systemuserroles_association" in (r.body as object))) r = { body: ADMIN_USER };
    if (!r && url.endsWith("/WhoAmI")) r = { body: { UserId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" } };
    r ??= { status: 404, body: { error: { message: "not mocked: " + url } } };
    const status = r.status ?? 200;
    const text = r.body === undefined ? "" : JSON.stringify(r.body);
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: (n: string) => r.headers?.[n] ?? null },
      text: async () => text
    };
  };
  return { fn, calls };
}


/** Reads one file out of a stored (uncompressed) zip. */
export function unzipEntry(zip: Buffer, name: string): string {
  let i = 0;
  while (i < zip.length - 30 && zip.readUInt32LE(i) === 0x04034b50) {
    const method = zip.readUInt16LE(i + 8), size = zip.readUInt32LE(i + 18), nlen = zip.readUInt16LE(i + 26), xlen = zip.readUInt16LE(i + 28);
    const fname = zip.subarray(i + 30, i + 30 + nlen).toString("utf8");
    const data = zip.subarray(i + 30 + nlen + xlen, i + 30 + nlen + xlen + size);
    if (fname === name) return (method === 8 ? inflateRawSync(data) : data).toString("utf8");
    i += 30 + nlen + xlen + size;
  }
  throw new Error(`${name} not in zip`);
}

