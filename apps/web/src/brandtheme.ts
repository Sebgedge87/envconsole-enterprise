/**
 * Fluent UI themes built from the branding colour, so buttons, selected pills, links, focus and
 * charts all follow the organisation's (or the person's) colour in light and dark mode.
 */
import { createDarkTheme, createLightTheme, type BrandVariants, type Theme } from "@fluentui/react-components";
import { brandRamp, darkTextStep } from "../../../platform/branding/colour.js";

export { accentFor } from "../../../platform/branding/colour.js";

const fontFamilyBase = '"Segoe UI Variable", "Segoe UI", Inter, system-ui, sans-serif';
const corners = { borderRadiusSmall: "5px", borderRadiusMedium: "9px", borderRadiusLarge: "12px", borderRadiusXLarge: "16px" };
const cache = new Map<string, { light: Theme; dark: Theme }>();

/** Light and dark Fluent themes for a brand colour. In dark mode brand text uses a lighter step that reads on the dark panel. */
export function brandThemes(hex: string): { light: Theme; dark: Theme } {
  const key = hex.toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const ramp = brandRamp(hex) as unknown as BrandVariants;
  const text = ramp[darkTextStep(hex)];
  const lighter = ramp[Math.min(160, darkTextStep(hex) + 10) as keyof BrandVariants];
  const light: Theme = { ...createLightTheme(ramp), ...corners, fontFamilyBase };
  const dark: Theme = {
    ...createDarkTheme(ramp), ...corners, fontFamilyBase,
    colorBrandForeground1: text, colorBrandForeground2: lighter,
    colorBrandForegroundLink: text, colorBrandForegroundLinkHover: lighter, colorBrandForegroundLinkPressed: text, colorBrandForegroundLinkSelected: text,
    colorCompoundBrandForeground1: text, colorCompoundBrandStroke: text, colorBrandStroke1: text
  };
  const out = { light, dark };
  cache.set(key, out);
  return out;
}
