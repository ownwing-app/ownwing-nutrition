import { describe, expect, it } from "vitest";
import { editSteps, kitchen, parseSteps, scaleText, sharedHeat, stepMinutes, store, weave, type Batch, type Step } from "../src/prep.js";
import { IDEAS, ideaOf } from "../src/ideas.js";

const step = (minutes: number, hands: boolean, uses: Step["uses"] = null, temp: number | null = null): Step => ({ text: "x", minutes, hands, uses, temp });
const batch = (id: string, steps: Step[], factor = 1): Batch => ({ id, name: id, factor, steps });

describe("a cooking session", () => {
  it("does one dish's work while another cooks", () => {
    const s = weave([batch("a", [step(10, true), step(30, false, "stove")]), batch("b", [step(20, true)])]);
    expect(s).toMatchObject({ minutes: 40, hands: 30, oneByOne: 60 });
  });

  it("never asks for two pairs of hands, more trays than the oven holds, or a dish's steps out of order", () => {
    const all = IDEAS.map((i) => batch(i.slug, i.steps, 1.6));
    const s = weave(all);
    expect(s.doing.filter((d) => d.recipe)).toHaveLength(all.reduce((a, b) => a + b.steps.length, 0));
    const during = (t: number) => s.doing.filter((d) => d.recipe && d.at <= t && t < d.at + d.minutes);
    for (let t = 0; t < s.minutes; t++) {
      expect(during(t).filter((d) => d.hands).length).toBeLessThanOrEqual(1);
      const oven = during(t).filter((d) => d.uses === "oven");
      expect(oven.length).toBeLessThanOrEqual(3);
      expect(Math.max(0, ...oven.map((d) => d.temp ?? 0)) - Math.min(999, ...oven.map((d) => d.temp ?? 999))).toBeLessThanOrEqual(25);
      expect(during(t).filter((d) => d.uses === "stove").length).toBeLessThanOrEqual(4);
    }
    for (const b of all) {
      const own = s.doing.filter((d) => d.key.startsWith(`${b.id}/`)).sort((x, y) => Number(x.key.split("/")[1]) - Number(y.key.split("/")[1]));
      own.slice(1).forEach((d, i) => expect(d.at).toBeGreaterThanOrEqual(own[i].at + own[i].minutes));
    }
    expect(s.minutes).toBeLessThan(s.oneByOne);
  });

  it("shares the oven between dishes close in heat, and nothing goes in before it is hot", () => {
    const a = batch("a", [step(20, false, "oven", 200)]), b = batch("b", [step(20, false, "oven", 220)]);
    expect(sharedHeat([a, b])).toBe(210);
    expect(weave([a, b])).toMatchObject({ minutes: 30 });
    expect(sharedHeat([a, batch("c", [step(20, false, "oven", 160)])])).toBeNull();
    expect(weave([a, batch("c", [step(20, false, "oven", 160)])]).minutes).toBe(50);
  });

  it("scales amounts in braces and time by the work", () => {
    expect(scaleText("Add {900 g} of beef and {1} egg", 2)).toBe("Add 1800\u00a0g of beef and 2 egg");
    expect([1237, 137, 13.4, 2.4, 0.1].map(kitchen)).toEqual([1240, 135, 13, 2.5, 0.25]);
    expect(stepMinutes(step(10, true), 2)).toBe(15);
    expect(stepMinutes(step(20, false, "oven"), 2)).toBe(22);
  });

  it("reads steps typed as text, and keeps what it knew of a line that didn't change", () => {
    const { steps, tips } = parseSteps("Makes 5 boxes.\n1. Chop the onions\n2. Roast 18-22 min at 220 °C\n3. Simmer 20 min\nFridge 4 days.");
    expect(steps.map((s) => [s.minutes, s.hands, s.uses, s.temp])).toEqual([[5, true, null, null], [22, false, "oven", 220], [20, false, "stove", null]]);
    expect(tips).toBe("Makes 5 boxes.\nFridge 4 days.");
    expect(editSteps("Chop the onions\nServe", [{ ...steps[0], minutes: 9 }]).map((s) => [s.text, s.minutes])).toEqual([["Chop the onions", 9], ["Serve", 5]]);
  });

  it("keeps in the fridge what it can, freezes the rest, and leaves what can do neither for another day", () => {
    const days = [0, 1, 2, 3, 4].map((offset) => ({ offset, portions: 1 }));
    expect(store(days, -1, 3, 60)).toMatchObject({ fridge: 3, freezer: 2, frozen: [3, 4], later: [] });
    expect(store(days, -1, 3, 0)).toMatchObject({ fridge: 3, freezer: 0, later: [{ offset: 3 }, { offset: 4 }] });
  });
});

describe("the built-in recipes", () => {
  it("have steps with known amounts, and name each once", () => {
    expect(new Set(IDEAS.map((i) => i.slug)).size).toBe(IDEAS.length);
    for (const i of IDEAS) {
      expect(ideaOf(i.slug)).toBe(i);
      // an amount a step names is an ingredient's, or water and pieces
      const weights = i.ingredients.map((x) => x.grams ?? 0);
      for (const m of i.steps.flatMap((s) => [...s.text.matchAll(/\{(\d+) g\}/g)])) expect(Math.max(...weights), `${i.slug}: ${m[0]}`).toBeGreaterThanOrEqual(Number(m[1]));
    }
  });
});
