/**
 * Colour maths for branding: the 16-step ramp Fluent UI builds a theme from, contrast between two
 * colours, and the accent (link) colour to use in light and dark mode so text stays readable.
 * Pure, with no Node or browser dependencies, so the web app and the tests share it.
 */

/** Fluent's brand steps, darkest to lightest. */
export const STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160] as const;
/** One of Fluent's brand steps. */
export type Step = (typeof STEPS)[number];
/** A colour for each brand step, as Fluent's BrandVariants. */
export type Ramp = Record<Step, string>;

/** The panel colour in dark mode, which dark accents must read against. */
export const DARK_PANEL = "#232323";

const HEX = /^#?([0-9a-f]{6})$/i;

/** A hex colour as red, green and blue (0–255); undefined if it isn't #rrggbb. */
export function rgb(hex: string): [number, number, number] | undefined {
  const m = HEX.exec(hex.trim());
  if (!m) return undefined;
  const n = parseInt(m[1] as string, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (c: [number, number, number]) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");

/** Mixes `hex` with `other` by `amount` (0 keeps `hex`, 1 gives `other`). */
export function mix(hex: string, other: string, amount: number): string {
  const a = rgb(hex), b = rgb(other);
  if (!a || !b) return hex;
  return toHex([0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * amount) as [number, number, number]);
}

/** Relative luminance (WCAG). */
export function luminance(hex: string): number {
  const c = rgb(hex);
  if (!c) return 0;
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
}

/** Contrast ratio between two colours (1 to 21). */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/**
 * The 16-step ramp for a colour: step 80 is the colour itself, lower steps mix towards black and
 * higher ones towards white. Each step is lighter than the one before.
 */
export function brandRamp(hex: string): Ramp {
  const base = rgb(hex) ? toHex(rgb(hex)!) : "#1b3a5c";
  const ramp = {} as Ramp;
  for (const s of STEPS) {
    ramp[s] = s === 80 ? base : s < 80 ? mix(base, "#000000", ((80 - s) / 70) * 0.82) : mix(base, "#ffffff", ((s - 80) / 80) * 0.9);
  }
  return ramp;
}

/**
 * The accent (link) colour: in light mode the colour itself (branding already needs 4.5:1 with
 * white); in dark mode the first ramp step from 100 up that reads at 4.5:1 on the dark panel.
 */
export function accentFor(hex: string, dark: boolean): string {
  const ramp = brandRamp(hex);
  return dark ? ramp[darkTextStep(hex)] : ramp[80];
}

/** The ramp step to use for brand text and links in dark mode (the same rule as accentFor). */
export function darkTextStep(hex: string): Step {
  const ramp = brandRamp(hex);
  for (const s of [100, 110, 120, 130, 140, 150, 160] as Step[]) if (contrast(ramp[s], DARK_PANEL) >= 4.5) return s;
  return 160;
}
