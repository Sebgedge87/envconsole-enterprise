/**
 * Fluent UI themes built from the branding colour, so buttons, selected pills, links, focus and
 * charts all follow the organisation's (or the person's) colour in light and dark mode.
 */
import { createDarkTheme, createLightTheme, type BrandVariants, type Theme } from "@fluentui/react-components";
import { brandRamp, darkTextStep, textOnLight } from "../../../platform/branding/colour.js";

export { accentColours } from "../../../platform/branding/colour.js";

const fontFamilyBase = '"Segoe UI Variable", "Segoe UI", Inter, system-ui, sans-serif';
const corners = { borderRadiusSmall: "5px", borderRadiusMedium: "9px", borderRadiusLarge: "12px", borderRadiusXLarge: "16px" };
const cache = new Map<string, Record<"light" | "dark" | "sepia" | "slate", Theme>>();

/** Light and dark Fluent themes for a brand colour. In dark mode brand text uses a lighter step that reads on the dark panel. */
export function brandThemes(hex: string): Record<"light" | "dark" | "sepia" | "slate", Theme> {
  const key = hex.toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const ramp = brandRamp(hex) as unknown as BrandVariants;
  const text = ramp[darkTextStep(hex)];
  const lighter = ramp[Math.min(160, darkTextStep(hex) + 10) as keyof BrandVariants];
  // Light mode: buttons and links use the colour darkened as far as needed for white text (textOnLight).
  const light: Theme = { ...createLightTheme(brandRamp(textOnLight(hex)) as unknown as BrandVariants), ...corners, fontFamilyBase };
  const dark: Theme = {
    ...createDarkTheme(ramp), ...corners, fontFamilyBase,
    colorBrandForeground1: text, colorBrandForeground2: lighter,
    colorBrandForegroundLink: text, colorBrandForegroundLinkHover: lighter, colorBrandForegroundLinkPressed: text, colorBrandForegroundLinkSelected: text,
    colorCompoundBrandForeground1: text, colorCompoundBrandStroke: text, colorBrandStroke1: text
  };
  const slate = { ...dark, colorNeutralBackground1: "#445367", colorNeutralBackground2: "#39485b", colorNeutralBackground3: "#354356", colorNeutralBackground1Hover: "#536378", colorNeutralForeground2: "#edf4fe", colorNeutralForeground3: "#dae6f6", colorNeutralStroke1: "#8798ad", colorBrandForeground1: ramp[150], colorBrandForegroundLink: ramp[150] };
  const sepia = { ...light, colorNeutralBackground1: "#efe4d0", colorNeutralBackground2: "#e5d8c1", colorNeutralBackground3: "#ddd0b9", colorNeutralBackground1Hover: "#dacbb1", colorNeutralForeground1: "#382c20", colorNeutralForeground2: "#493b2b", colorNeutralForeground3: "#544633", colorNeutralStroke1: "#ab997c", colorBrandForeground1: ramp[60], colorBrandForegroundLink: ramp[60] };
  const out = { light, dark, slate, sepia };
  cache.set(key, out);
  return out;
}
