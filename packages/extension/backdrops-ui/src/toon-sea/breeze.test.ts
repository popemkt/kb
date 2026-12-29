import { describe, expect, it } from "vitest";
import { seededRng } from "../scene/rng";
import { breeze, lightContact, moonPhase } from "./breeze";
import { cumulus } from "./cumulus";
import { HORIZON } from "./toon-sea-shader";

function profile(seed: number) {
  const cloud = cumulus(seededRng(seed));
  cloud.shape(1);
  const bank = cloud.model;
  const samples = [];
  const data = bank.image.data;
  if (!data) throw new Error("Missing cumulus volume");
  for (let i = 0; i < data.length; i += 2054) samples.push(data[i], data[i + 1]);
  bank.dispose();
  return samples;
}

describe("clouds and light", () => {
  const point = { x: 0.25, y: (HORIZON + 1) / 2 };
  it("clears the entire stroke, then closes it and stops uploading the field", () => {
    const gust = breeze(seededRng(7), () => false);
    gust.size(1);
    const { width, height, data } = gust.field.image;
    if (!data) throw new Error("Missing pressure field");
    const centre = Math.floor(height / 2) * width + Math.floor(width / 2);
    expect(gust.update(0, point, 1)).toBe(false);
    gust.update(1 / 60, point, 1);
    gust.update(1 / 60, { ...point, x: 0.75 }, 1);
    expect(data[centre]).toBeGreaterThan(150);
    expect(data[centre + Math.floor(width * 0.45)]).toBe(0);
    for (let n = 0; n < 169; n++) gust.update(1 / 60, null, 1);
    expect(data[centre]).toBeLessThan(40);
    for (let n = 0; n < 240; n++) gust.update(1 / 60, null, 1);
    expect(data[centre]).toBe(0);
    expect(gust.update(1 / 60, null, 1)).toBe(false);
    gust.dispose();
  });

  it("a brief touch can clear vapour and a resize cannot join two visits", () => {
    const gust = breeze(seededRng(7), () => false);
    gust.size(1);
    gust.update(1 / 144, point, 1, 0.16);
    expect(gust.field.image.data?.some((v) => v > 180)).toBe(true);
    gust.size(2);
    gust.update(1 / 60, { ...point, x: 1.75 }, 1);
    const { width, height, data } = gust.field.image;
    if (!data) throw new Error("Missing pressure field");
    expect(data[Math.floor(height / 2) * width + Math.floor(width / 2)]).toBe(0);
    gust.dispose();
  });

  it("lights the disc once per crossing and allows another deliberate press", () => {
    const touch = lightContact();
    expect(touch(0, 0, 1, true).age).toBe(3);
    expect(touch(0.02, 0.4, 1, false, 0.34).age).toBe(0);
    expect(touch(0.25, 0, 1, true)).toEqual({ age: 0, strength: 0.34 });
    expect(touch(0.24, 0, 1, false).strength).toBe(1);
    expect(touch(0.36, 1.1, 1, false).age).toBeCloseTo(0.6);
    const fading = touch(0.1, 0.5, 1, false);
    expect(fading.age).toBeCloseTo(0.7);
    const strength = fading.strength;
    const renewed = touch(0.001, 0, 1, true);
    expect(renewed.age).toBe(0);
    expect(renewed.strength).toBeCloseTo(strength);
    expect(touch(0.24, 0, 1, false).strength).toBe(1);
    touch(1, Infinity, 1, false);
    expect(touch(0.02, 0.5, 1, false).age).toBe(0);
  });

  it("grows back under a resting hand and admits the next brush", () => {
    const gust = breeze(seededRng(7), () => false);
    gust.size(1);
    expect(gust.update(1 / 60, point, 1)).toBe(true);
    for (let n = 0; n < 240; n++) gust.update(1 / 60, point, 1);
    expect(gust.update(1 / 60, point, 1)).toBe(false);
    expect(gust.field.image.data?.some((v) => v !== 0)).toBe(false);
    expect(gust.update(1 / 60, { ...point, x: 0.53 }, 1)).toBe(true);
    gust.dispose();
  });

  it("wanes to black and waxes to full on alternate taps, holding the opposite crescent", () => {
    const phase = moonPhase();
    const initial = phase.advance(0);
    expect(Math.sin(initial)).toBeGreaterThan(0);
    for (const side of [-1, 1, -1, 1]) {
      phase.tap();
      const pole = phase.advance(0.76);
      expect(Math.cos(pole)).toBeCloseTo(side);
      expect(phase.advance(0)).toBe(pole);
      const rest = phase.advance(0.9);
      expect(Math.sin(rest)).toBeCloseTo(Math.sin(initial) * side);
      expect(Math.cos(rest)).toBeCloseTo(Math.cos(initial));
      expect(phase.advance(35)).toBe(rest);
    }
  });

  it("carries a second tap through the whole light cycle without skipping a phase", () => {
    const phase = moonPhase();
    let angle = phase.advance(0);
    let travel = 0;
    for (let frame = 0; frame < 140; frame++) {
      if (frame === 0 || frame === 23) phase.tap();
      const next = phase.advance(1 / 60);
      const delta = Math.atan2(Math.sin(next - angle), Math.cos(next - angle));
      expect(delta).toBeGreaterThanOrEqual(-1e-12);
      expect(delta).toBeLessThan(0.2);
      travel += delta;
      angle = next;
    }
    expect(travel).toBeCloseTo(2 * Math.PI);
  });

  it("scales the opening with the brush and only lifts tufts from existing clouds", () => {
    function part(brush: number, cloudy: boolean) {
      const gust = breeze(seededRng(7), () => cloudy);
      gust.size(2);
      gust.update(0.12, { ...point, x: 1 }, 1, 0.16, brush);
      const area = gust.field.image.data?.filter((v) => v > 80).length;
      const lifted = gust.tufts.image.data?.some((v) => v > 0);
      gust.dispose();
      return { area, lifted };
    }
    expect(part(0, true)).toEqual({ area: 0, lifted: false });
    const wide = part(1.5, true);
    expect(wide.area).toBeGreaterThan(5 * (part(0.5, true).area ?? 0));
    expect(wide.lifted).toBe(true);
    expect(part(1.5, false).lifted).toBe(false);
  });

  it("lets tufts drift after release, then clears the texture and sleeps", () => {
    const gust = breeze(seededRng(7), () => true);
    gust.size(1);
    gust.update(0.14, point, 1, 0.16);
    const data = gust.tufts.image.data;
    if (!data) throw new Error("Missing tufts");
    const lifted = data.slice();
    expect(lifted.some((v) => v > 0)).toBe(true);
    gust.update(0, null, 1);
    expect(data.every((v, i) => v === lifted[i])).toBe(true);
    gust.update(0.52, null, 1);
    expect(data.some((v, i) => v !== lifted[i] && v > 0)).toBe(true);
    gust.update(4, null, 1);
    expect(data.some((v) => v !== 0)).toBe(false);
    expect(gust.update(1 / 60, null, 1)).toBe(false);
    gust.dispose();
  });

  it("reshapes the same seeded billows only when the height changes", () => {
    const cloud = cumulus(seededRng(7));
    cloud.shape(1);
    const { model } = cloud;
    const version = model.version;
    const data = model.image.data;
    if (!data) throw new Error("Missing cumulus volume");
    const initial = data.slice();
    cloud.shape(1);
    expect(model.version).toBe(version);
    cloud.shape(0.5);
    expect(data.some((v, i) => v !== initial[i])).toBe(true);
    cloud.shape(1);
    expect(data.every((v, i) => v === initial[i])).toBe(true);
    model.dispose();
  });

  it("rebuilds the same cloud and its internal shadows from a saved seed", () => {
    const bank = profile(3);
    expect(bank).toEqual(profile(3));
    expect(bank).not.toEqual(profile(7));
    expect(bank.some((value, i) => i % 2 === 1 && value !== 255)).toBe(true);
  });
});
