/**
 * Cooking for several days at once: a recipe's steps scaled to the portions wanted, and the recipes of a session
 * woven together so one person at one cooker is done as early as possible (what the oven and the pots do alone runs
 * while the hands do something else). Pure functions; the service (src/service.ts) feeds them.
 */

export type Step = {
  text: string;
  minutes: number;
  /** true: it needs the cook's hands; false: it goes on by itself (the oven, a simmer, a rest) */
  hands: boolean;
  uses: "oven" | "stove" | null;
  /** the oven's, in °C */
  temp: number | null;
};

const HEAT_UP = 10;
/** Trays an oven takes at once, pots on the stove at once, and how far apart two dishes' oven heat may be to share it. */
const TRAYS = 3;
const POTS = 4;
const SHARE = 25;

/** Steps written as text, a line each: minutes, the oven and what needs no hands are read from the words. */
export function parseSteps(text: string | null | undefined): { steps: Step[]; tips: string | null } {
  const lines = (text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const numbered = lines.filter((l) => /^\d+[.)]\s/.test(l));
  const own = numbered.length ? numbered : lines;
  const tips = numbered.length ? lines.filter((l) => !numbered.includes(l)) : [];
  return {
    steps: own.map((l) => {
      const s = l.replace(/^\d+[.)]\s*/, "");
      const m = /(\d+)(?:\s*[-–]\s*(\d+))?\s*min/i.exec(s);
      const oven = /\b(oven|roast|bake)/i.test(s);
      const simmer = /\b(simmer|boil)/i.test(s);
      const wait = /\b(marinate|rest|chill|soak|overnight)\b/i.test(s);
      const t = /(\d{3})\s*°/.exec(s);
      return { text: s, minutes: m ? Number(m[2] ?? m[1]) : 5, hands: !(oven || simmer || wait) || !m, uses: oven ? "oven" : simmer ? "stove" : null, temp: oven && t ? Number(t[1]) : null };
    }),
    tips: tips.join("\n") || null,
  };
}

/** The steps back as text to edit. */
export const stepsText = (steps: Step[]) => steps.map((s) => s.text).join("\n");

/** Edited text as steps: a line that didn't change keeps what was known of it. */
export function editSteps(text: string, before: Step[]): Step[] {
  const known = new Map(before.map((s) => [s.text, s]));
  return text.split("\n").map((l) => l.trim()).filter(Boolean).flatMap((l) => known.get(l.replace(/^\d+[.)]\s*/, "")) ?? parseSteps(l).steps);
}

/** An amount as a cook reads it: 1,237 g is 1,240 g, 2.4 eggs are 2.5. */
export function kitchen(n: number): number {
  if (n >= 1000) return Math.round(n / 10) * 10;
  if (n >= 100) return Math.round(n / 5) * 5;
  if (n >= 10) return Math.round(n);
  return n < 1 ? Math.round(n * 4) / 4 || 0.25 : Math.round(n * 2) / 2;
}

/** The amounts a step says, in braces ("{15 g} of oil"), for `factor` times the recipe. */
export const scaleText = (text: string, factor: number) => text.replace(/\{(\d+(?:\.\d+)?)([^}]*)\}/g, (_, n: string, unit: string) => `${kitchen(Number(n) * factor)}${unit.replace(/^ /, "\u00a0")}`);

/** How long a step takes for `factor` times the recipe: twice the cutting isn't twice the time, the oven hardly minds. */
export function stepMinutes(s: Step, factor: number): number {
  const by = s.hands ? (factor < 1 ? Math.max(0.6, factor) : 1 + 0.5 * (factor - 1)) : factor < 1 ? 1 : 1 + 0.1 * (factor - 1);
  return Math.max(1, Math.round(s.minutes * by));
}

export type Batch = { id: string; name: string; factor: number; steps: Step[] };
export type Doing = { key: string; at: number; minutes: number; text: string; recipe: string | null; hands: boolean; uses: Step["uses"]; temp: number | null };
export type Session = { minutes: number; hands: number; oneByOne: number; doing: Doing[] };

/** The oven heat every dish of a session can share (their middle), or null when they are too far apart. */
export function sharedHeat(batches: Batch[]): number | null {
  const all = batches.flatMap((b) => b.steps).filter((s) => s.uses === "oven" && s.temp !== null).map((s) => s.temp!);
  if (!all.length || Math.max(...all) - Math.min(...all) > SHARE) return null;
  return Math.round((Math.max(...all) + Math.min(...all)) / 2 / 5) * 5;
}

/**
 * Who does what when: at every moment the dish with the most left to do goes first; a step that needs hands waits
 * for them, one in the oven for a tray at its heat, one on the stove for a pot.
 */
export function weave(batches: Batch[]): Session {
  const heat = sharedHeat(batches);
  const work = batches.map((b) => ({ b, next: 0, ready: 0, mins: b.steps.map((s) => stepMinutes(s, b.factor)) }));
  const ovens = batches.filter((b) => b.steps.some((s) => s.uses === "oven"));
  const doing: (Doing & { end: number })[] = [];
  const first = heat ?? ovens.flatMap((b) => b.steps).find((s) => s.uses === "oven")?.temp ?? null;
  if (ovens.length) doing.push({ key: "heat", at: 0, minutes: HEAT_UP, text: "", recipe: null, hands: false, uses: "oven", temp: first, end: HEAT_UP });
  const left = (w: (typeof work)[number]) => w.mins.slice(w.next).reduce((a, m) => a + m, 0);
  let hands = 0;
  for (let t = 0; work.some((w) => w.next < w.b.steps.length); ) {
    for (const w of work.filter((x) => x.next < x.b.steps.length && x.ready <= t).sort((a, b) => left(b) - left(a))) {
      const s = w.b.steps[w.next];
      const temp = s.uses === "oven" ? (heat ?? s.temp) : null;
      const now = doing.filter((d) => d.end > t && d.at <= t && d.recipe !== null);
      if (s.hands && hands > t) continue;
      if (s.uses === "oven") {
        const inside = now.filter((d) => d.uses === "oven");
        if (t < HEAT_UP || inside.length >= TRAYS || inside.some((d) => d.temp !== null && temp !== null && Math.abs(d.temp - temp) > SHARE)) continue;
      }
      if (s.uses === "stove" && now.filter((d) => d.uses === "stove").length >= POTS) continue;
      const minutes = w.mins[w.next];
      doing.push({ key: `${w.b.id}/${w.next}`, at: t, minutes, text: scaleText(s.text, w.b.factor), recipe: w.b.name, hands: s.hands, uses: s.uses, temp, end: t + minutes });
      if (s.hands) hands = t + minutes;
      w.ready = t + minutes;
      w.next++;
    }
    t = Math.min(...doing.map((d) => d.end).filter((e) => e > t));
  }
  return {
    minutes: Math.max(0, ...doing.map((d) => d.end)),
    hands: doing.filter((d) => d.hands).reduce((a, d) => a + d.minutes, 0),
    oneByOne: work.reduce((a, w) => a + w.mins.reduce((x, m) => x + m, 0), 0) + ovens.length * HEAT_UP,
    doing: doing.map(({ end: _end, ...d }) => d),
  };
}

/** Portions needed on `days` (offsets from the first day), cooked on `cook`: which keep in the fridge, which freeze, which wait for another session. */
export function store(days: { offset: number; portions: number }[], cook: number, fridgeDays: number, freezerDays: number) {
  const out = { fridge: 0, freezer: 0, frozen: [] as number[], later: [] as { offset: number; portions: number }[] };
  for (const d of days) {
    const age = d.offset - cook;
    if (age <= fridgeDays) out.fridge += d.portions;
    else if (age <= freezerDays) {
      out.freezer += d.portions;
      out.frozen.push(d.offset);
    } else out.later.push(d);
  }
  return out;
}
