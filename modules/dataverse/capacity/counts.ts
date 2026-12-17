import type { Reader } from "../../../platform/connect/contract.js";
/** An environment's Power Platform id, from Dataverse (RetrieveCurrentOrganization). Reads only. */
export async function powerPlatformId(dataverse: Reader): Promise<string | undefined> {
  const r = await dataverse.get<{ Detail?: { EnvironmentId?: string } }>("RetrieveCurrentOrganization(AccessType=@p)?@p=Microsoft.Dynamics.CRM.EndpointAccessType'Default'");
  const id = r?.Detail?.EnvironmentId;
  return id && /^[A-Za-z0-9-]{1,80}$/.test(id) ? id : undefined;
}

export async function tableCounts(dataverse: Reader) {
  const defs = await dataverse.all<{ LogicalName: string; DisplayName?: { UserLocalizedLabel?: { Label?: string } | null }; IsIntersect?: boolean; IsPrivate?: boolean }>(
    "EntityDefinitions?$select=LogicalName,DisplayName,IsIntersect,IsPrivate",
    100000
  );
  const tables = defs.filter((d) => !d.IsIntersect && !d.IsPrivate && /^[a-z0-9_]+$/.test(d.LogicalName));
  const counts = new Map<string,number>();
  for (let i = 0; i < tables.length; i += 50) {
    const batch = tables.slice(i, i + 50);
    const r = await dataverse
      .get<{ EntityRecordCountCollection?: { Keys?: string[]; Values?: number[] } }>(`RetrieveTotalRecordCount(EntityNames=@p)?@p=[${batch.map((t) => "'" + t.LogicalName + "'").join(",")}]`)
      .catch(() => ({}) as { EntityRecordCountCollection?: { Keys?: string[]; Values?: number[] } });
    const keys = r.EntityRecordCountCollection?.Keys ?? [];
    const values = r.EntityRecordCountCollection?.Values ?? [];
    keys.forEach((k, j) => {
      const n = values[j];
      if (batch.some(t=>t.LogicalName===k) && typeof n==="number" && Number.isSafeInteger(n) && n>=0) counts.set(k,n);
    });
  }
  return tables.map(t=>({table:t.LogicalName,name:t.DisplayName?.UserLocalizedLabel?.Label??t.LogicalName,
    records:counts.get(t.LogicalName)??null})).sort((a,b)=>(b.records??-1)-(a.records??-1));
}
