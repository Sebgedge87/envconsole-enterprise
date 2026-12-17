/**
 * Branding colour maths: the ramp Fluent builds its theme from, and accent colours that stay
 * readable in light and dark mode for every built-in palette and a few custom colours.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accentColours, brandRamp, contrast, DARK_PANEL, luminance, onBrand, STEPS, textOnLight } from "../platform/branding/colour.js";
import { PALETTES } from "../platform/directory/directory.js";

const COLOURS = [...Object.values(PALETTES), "#0f6cbd", "#7b134d", "#b35900", "#000000", "#3b3a39"];

describe("branding colours", () => {
  it("builds a 16-step ramp around the colour, lighter at each step", () => {
    for (const c of COLOURS) {
      const r = brandRamp(c);
      assert.equal(Object.keys(r).length, 16);
      assert.equal(r[80], c.toLowerCase());
      for (let i = 1; i < STEPS.length; i++) assert.ok(luminance(r[STEPS[i]!]) >= luminance(r[STEPS[i - 1]!]), `${c} step ${STEPS[i]}`);
    }
    assert.equal(brandRamp("not a colour")[80], "#1b3a5c");
  });

  it("gives accents with at least 4.5:1 contrast in light and dark mode", () => {
    for (const c of COLOURS) {
      assert.ok(contrast(accentColours(c).light, "#ffffff") >= 4.5, `${c} light`);
      assert.ok(contrast(accentColours(c).dark, DARK_PANEL) >= 4.5, `${c} dark: ${accentColours(c).dark}`);
    }
    assert.equal(accentColours("#8a1538").light, "#8a1538");
    assert.notEqual(accentColours("#8a1538").dark, "#8a1538");
  });

  it("darkens a light brand colour only as far as needed, and puts dark text on it", () => {
    for (const c of ["#3399ff", "#f2c94c", "#ffffff", "#00ff00"]) assert.ok(contrast(textOnLight(c), "#ffffff") >= 4.5, c);
    assert.equal(textOnLight("#1b3a5c"), "#1b3a5c");
    assert.equal(onBrand("#3399ff"), "#1b1b1b");
    assert.equal(onBrand("#1b3a5c"), "#ffffff");
  });
});
