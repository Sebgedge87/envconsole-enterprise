import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pcxRoot } from "./clients.js";

/** "light" is shown on light backgrounds (and in reports); "dark" on the dark theme. */
export type LogoVariant = "light" | "dark";
/** The two logo versions: for light pages and for dark pages. */
export const LOGO_VARIANTS: LogoVariant[] = ["light", "dark"];
/** The largest logo that can be uploaded (1 MB). */
export const MAX_LOGO_BYTES = 1024 * 1024;

const DEFAULT_FILE: Record<LogoVariant, string> = { light: "formuspro-logo-blue.png", dark: "formuspro-logo-white.png" };

export interface Logo {
  data: Buffer;
  widthPx: number;
  heightPx: number;
  custom: boolean;
}

/** The folder for uploaded logos. Shared by every client, unlike most settings. */
export function brandDir(): string {
  // Shared by every client (see clients.ts).
  return join(pcxRoot(), "brand");
}
const customFile = (v: LogoVariant) => join(brandDir(), `logo-${v}.png`);

/** Width and height from a PNG's header, or an error if it isn't a PNG. */
export function pngSize(data: Buffer): { widthPx: number; heightPx: number } {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (data.length < 24 || !data.subarray(0, 8).equals(sig) || data.toString("ascii", 12, 16) !== "IHDR") throw new Error("The logo must be a PNG image.");
  const widthPx = data.readUInt32BE(16);
  const heightPx = data.readUInt32BE(20);
  if (!widthPx || !heightPx || widthPx > 4000 || heightPx > 4000) throw new Error("The logo must be at most 4000 × 4000 pixels.");
  return { widthPx, heightPx };
}

/**
 * The logo for a variant: yours if you've set one, otherwise FormusPro's.
 * With only a light logo set, the dark theme uses it too rather than another company's logo.
 */
export function getLogo(v: LogoVariant): Logo | undefined {
  for (const f of v === "dark" ? [customFile("dark"), customFile("light")] : [customFile("light")]) {
    if (existsSync(f)) {
      try {
        const data = readFileSync(f);
        return { data, ...pngSize(data), custom: true };
      } catch {
        /* a damaged file falls back to the standard logo */
      }
    }
  }
  try {
    const file = fileURLToPath(new URL(`../../../../legacy/public/brand/${DEFAULT_FILE[v]}`, import.meta.url));
    if (!existsSync(file)) return undefined;
    const data = readFileSync(file);
    return { data, ...pngSize(data), custom: false };
  } catch {
    return undefined;
  }
}

/** Saves an uploaded PNG as the logo for light or dark pages, and returns its size in pixels. Used in reports and the menu. */
export function setLogo(v: LogoVariant, data: Buffer): { widthPx: number; heightPx: number } {
  if (data.length > MAX_LOGO_BYTES) throw new Error("The logo must be 1 MB or smaller.");
  const size = pngSize(data);
  mkdirSync(brandDir(), { recursive: true, mode: 0o700 });
  writeFileSync(customFile(v), data);
  return size;
}

/** Removes an uploaded logo, so the FormusPro logo is used again. */
export function resetLogo(v: LogoVariant): void {
  rmSync(customFile(v), { force: true });
}

/** Which logo versions have been replaced with an uploaded one. */
export function customLogos(): Record<LogoVariant, boolean> {
  return { light: existsSync(customFile("light")), dark: existsSync(customFile("dark")) };
}
