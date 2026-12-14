/**
 * A stand-in for the Azure Table service, enough for AzureTableBackend: tables, insert (409 when
 * present), replace with If-Match (412 when changed), read, delete, and filtered queries with paging.
 * Each response is a real Response, so headers and statuses match what the service sends.
 */

interface Row {
  props: Record<string, unknown>;
  etag: string;
}

/** Makes a fake Table service; returns its fetch and the requests it saw. */
export function fakeTableService(pageSize = 3): { fetch: typeof fetch; seen: { method: string; url: string; headers: Record<string, string> }[] } {
  const tables = new Map<string, Map<string, Row>>();
  const seen: { method: string; url: string; headers: Record<string, string> }[] = [];
  let version = 0;
  const etag = () => `W/"datetime'${++version}'"`;
  const json = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const unq = (s: string) => decodeURIComponent(s).slice(1, -1).replace(/''/g, "'");

  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    seen.push({ method, url: url.toString(), headers });
    if (!headers.authorization || /^Bearer\s*$/.test(headers.authorization)) return json(403, { odata: { error: { code: "AuthenticationFailed" } } });
    const path = decodeURIComponent(url.pathname).split("/").pop() ?? "";
    if (path === "Tables" && method === "POST") {
      const name = (JSON.parse(String(init?.body)) as { TableName: string }).TableName;
      if (tables.has(name)) return json(409, { "odata.error": { code: "TableAlreadyExists" } });
      tables.set(name, new Map());
      return json(204);
    }
    const ent = /^(\w+)\(PartitionKey=('(?:[^']|'')*'),RowKey=('(?:[^']|'')*')\)$/.exec(path);
    const tableName = ent?.[1] ?? /^(\w+)(\(\))?$/.exec(path)?.[1] ?? "";
    const t = tables.get(tableName);
    if (!t) return json(404, { "odata.error": { code: "TableNotFound" } });
    if (ent) {
      const k = `${unq(ent[2] as string)}\u0000${unq(ent[3] as string)}`;
      const cur = t.get(k);
      if (method === "GET") return cur ? json(200, cur.props, { etag: cur.etag }) : json(404, { "odata.error": { code: "ResourceNotFound" } });
      if (method === "DELETE") {
        if (!cur) return json(404, { "odata.error": { code: "ResourceNotFound" } });
        t.delete(k);
        return json(204);
      }
      if (method === "PUT") {
        const m = headers["if-match"];
        if (m && m !== "*" && (!cur || cur.etag !== m)) return json(cur ? 412 : 404, { "odata.error": { code: cur ? "UpdateConditionNotSatisfied" : "ResourceNotFound" } });
        const e = etag();
        t.set(k, { props: JSON.parse(String(init?.body)), etag: e });
        return json(204, undefined, { etag: e });
      }
    }
    if (method === "POST") {
      const props = JSON.parse(String(init?.body)) as { PartitionKey: string; RowKey: string };
      const k = `${props.PartitionKey}\u0000${props.RowKey}`;
      if (t.has(k)) return json(409, { "odata.error": { code: "EntityAlreadyExists" } });
      t.set(k, { props, etag: etag() });
      return json(204);
    }
    if (method === "GET") {
      const filter = url.searchParams.get("$filter") ?? "";
      const m = /PartitionKey eq '((?:[^']|'')*)' and RowKey ge '((?:[^']|'')*)' and RowKey lt '((?:[^']|'')*)'/.exec(filter);
      if (!m) return json(400, { "odata.error": { code: "InvalidInput" } });
      const [pk, lo, hi] = [m[1], m[2], m[3]].map((s) => (s as string).replace(/''/g, "'")) as [string, string, string];
      const after = url.searchParams.get("NextRowKey") ?? "";
      const rows = [...t.values()]
        .map((r) => r.props as { PartitionKey: string; RowKey: string })
        .filter((p) => p.PartitionKey === pk && p.RowKey >= lo && p.RowKey < hi && p.RowKey >= after)
        .sort((a, b) => (a.RowKey < b.RowKey ? -1 : 1));
      const page = rows.slice(0, pageSize);
      const more = rows[pageSize];
      return json(200, { value: page.map((p) => ({ RowKey: p.RowKey })) }, more ? { "x-ms-continuation-nextpartitionkey": pk, "x-ms-continuation-nextrowkey": more.RowKey } : {});
    }
    return json(400, {});
  };
  return { fetch: f as typeof fetch, seen };
}
