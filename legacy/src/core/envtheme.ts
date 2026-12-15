import type { DataverseClient } from "./dataverse.js";

/**
 * An environment's own theme colour (from its app theme), so each environment can show in its own
 * colour in the console.
 */

export interface EnvTheme {
  /** The environment's main colour (#RRGGBB), or null when none was found (Microsoft's standard look). */
  color: string | null;
  /** Where the colour came from, in words, e.g. "app header colour (Sales Workspace)". */
  source?: string;
  themeName?: string;
}

const HEX = /^#?([0-9a-f]{6})$/i;
const hex = (v: unknown): string | null => {
  const m = HEX.exec(String(v ?? "").trim());
  return m ? `#${m[1]!.toUpperCase()}` : null;
};

/**
 * The background colour from an app header setting value: either a JSON object
 * ({"background":"#1B8C38","foreground":"#FFFFFF",…}, the newer AppHeaderColors setting) or a plain colour.
 */
export function headerBackground(value: unknown): string | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (text.startsWith("{")) {
    try {
      const o = JSON.parse(text) as Record<string, unknown>;
      return hex(o.background ?? o.Background ?? o.backgroundColor);
    } catch {
      return null;
    }
  }
  return hex(text);
}

/** Black and the classic navy are what the standard look uses; they say nothing about the environment. */
const STANDARD = new Set(["#000000", "#002050"]);

/**
 * The colour across the top of this environment's apps, in the order Dynamics uses it:
 * 1. the app header colour set on its apps (the colour most of its apps use),
 * 2. the app header colour set for the whole environment,
 * 3. the published classic theme's navigation bar, unless that's Microsoft's own theme or the standard black.
 */
export async function readEnvTheme(client: DataverseClient): Promise<EnvTheme> {
  try {
    const defs = await client.get<{ value: { settingdefinitionid: string; uniquename: string; defaultvalue?: string }[] }>(
      "settingdefinitions?$select=settingdefinitionid,uniquename,defaultvalue&$filter=uniquename eq 'AppHeaderColors' or uniquename eq 'AppHeaderColor'"
    );
    // The newer JSON setting first.
    for (const def of [...defs.value].sort((a, b) => (a.uniquename === "AppHeaderColors" ? -1 : 0) - (b.uniquename === "AppHeaderColors" ? -1 : 0))) {
      const apps = await client
        .get<{ value: { value?: string; "_parentappmoduleid_value@OData.Community.Display.V1.FormattedValue"?: string }[] }>(
          `appsettings?$select=value,_parentappmoduleid_value&$filter=_settingdefinitionid_value eq ${def.settingdefinitionid}`
        )
        .catch(() => ({ value: [] }));
      const counts = new Map<string, { n: number; apps: string[] }>();
      for (const a of apps.value) {
        const c = headerBackground(a.value);
        if (!c) continue;
        const e = counts.get(c) ?? { n: 0, apps: [] };
        e.n++;
        const app = a["_parentappmoduleid_value@OData.Community.Display.V1.FormattedValue"];
        if (app) e.apps.push(app);
        counts.set(c, e);
      }
      const best = [...counts.entries()].sort((x, y) => y[1].n - x[1].n)[0];
      if (best) return { color: best[0], source: `app header colour (${best[1].apps.slice(0, 3).join(", ") || "an app"})` };
      const org = await client
        .get<{ value: { value?: string }[] }>(`organizationsettings?$select=value&$filter=_settingdefinitionid_value eq ${def.settingdefinitionid}`)
        .catch(() => ({ value: [] }));
      const c = headerBackground(org.value[0]?.value);
      if (c) return { color: c, source: "app header colour (whole environment)" };
    }
  } catch {
    /* settings not available in this environment */
  }
  const r = await client.get<{ value: { name?: string; navbarbackgroundcolor?: string; maincolor?: string; type?: boolean }[] }>(
    "themes?$select=name,navbarbackgroundcolor,maincolor,type&$filter=isdefaulttheme eq true"
  );
  const t = r.value[0];
  // type true is a system (Microsoft) theme: the environment hasn't been given its own colour.
  if (!t || t.type === true) return { color: null, themeName: t?.name };
  const color = [hex(t.navbarbackgroundcolor), hex(t.maincolor)].find((c) => c && !STANDARD.has(c)) ?? null;
  return color ? { color, source: `classic theme "${t.name}"`, themeName: t.name } : { color: null, themeName: t.name };
}
