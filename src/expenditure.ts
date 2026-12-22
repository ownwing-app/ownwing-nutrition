import { KCAL_PER_KG, floorKcal, goalDelta, type Goal, type Sex } from "./targets.js";

/**
 * The coach: what a person really burns, learnt from what they log and what the scale says, the way MacroFactor
 * and Carbon do it (energy balance), and the weekly check-in that sets the next week's target from it. Pure.
 *
 * 1. **Trend weight**: an exponential moving average of the scale (α = 0.1 a day), so a salty dinner or a day of
 *    water doesn't move it. Days without a weigh-in are on the line between the two around them, so a gap of weeks is
 *    a slope in the trend and not a jump on the day they weigh in again.
 * 2. **Expenditure**: over a rolling window (21 days), what was eaten on average minus what the trend's change
 *    stored: E = mean(intake) − Δtrend × 7700 / days. Days with nothing logged, or marked incomplete, are left out
 *    of the mean; a window with fewer than half its days logged, or fewer than two weigh-ins, doesn't update.
 * 3. **Smoothing and the start**: it begins at the formula's estimate (BMR × activity) and moves to what the data
 *    says as the data builds up (fully after 28 logged days), then follows it smoothed (α = 0.25 a day).
 * 4. **The check-in**: target = expenditure + the goal's rate × 7700 / 7, moved at most `MAX_STEP` from the last
 *    target, never under the floor. Each week stands alone: no making up for the week before.
 */

export const ALPHA_TREND = 0.1;
export const WINDOW = 21;
export const FULL_CONFIDENCE_DAYS = 28;
export const MAX_STEP = 300;

export type DayIn = { day: string; intake: number | null; weightKg: number | null };
export type DayOut = { day: string; intake: number | null; weightKg: number | null; trendKg: number | null; expenditure: number | null };

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

/** Every day from the first to the last given, filled with nulls. */
export function fillDays(days: DayIn[], until?: string): DayIn[] {
  if (!days.length) return [];
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  const byDay = new Map(sorted.map((d) => [d.day, d]));
  const out: DayIn[] = [];
  const last = until && until > sorted[sorted.length - 1].day ? until : sorted[sorted.length - 1].day;
  for (let d = sorted[0].day; d <= last; d = addDays(d, 1)) out.push(byDay.get(d) ?? { day: d, intake: null, weightKg: null });
  return out;
}

/** The scale of each day: between two weigh-ins, on the line from one to the other (nobody gains three kilos in a night). */
function between(days: DayIn[]): (number | null)[] {
  const out = days.map((d) => (d.weightKg !== null && d.weightKg > 0 ? d.weightKg : null));
  let a = -1;
  out.forEach((w, i) => {
    if (w === null) return;
    for (let k = a + 1; a >= 0 && k < i; k++) out[k] = out[a]! + ((w - out[a]!) * (k - a)) / (i - a);
    a = i;
  });
  return out;
}

/** The trend weight of each day (null before the first weigh-in). */
export function trend(days: DayIn[]): (number | null)[] {
  const scale = between(days);
  const out: (number | null)[] = [];
  let t: number | null = null;
  for (const w of scale) {
    // after the last weigh-in it stays where it is
    if (w !== null) t = t === null ? w : t + ALPHA_TREND * (w - t);
    out.push(t === null ? null : Math.round(t * 100) / 100);
  }
  return out;
}

export type Estimate = {
  days: DayOut[];
  /** today's expenditure (kcal/day), or the prior when there's no data */
  expenditure: number | null;
  /** 0 (only the formula) to 1 (fully from the data) */
  confidence: number;
  trendKg: number | null;
  /** the trend's change over the last 7 days (kg) */
  weeklyChangeKg: number | null;
  loggedDays: number;
};

/** The whole series. `prior` is the formula's expenditure (BMR × activity), when the body is known. */
export function estimate(input: DayIn[], prior: number | null, until?: string): Estimate {
  const days = fillDays(input, until);
  const tr = trend(days);
  const out: DayOut[] = [];
  let e: number | null = prior;
  let logged = 0;
  for (let i = 0; i < days.length; i++) {
    const d = days[i];
    if (d.intake !== null) logged++;
    const from = Math.max(0, i - WINDOW + 1);
    const win = days.slice(from, i + 1);
    const intakes = win.map((x) => x.intake).filter((x): x is number => x !== null);
    const weighIns = win.filter((x) => x.weightKg !== null).length;
    const t0 = tr[from];
    const t1 = tr[i];
    if (win.length >= 7 && intakes.length >= win.length / 2 && weighIns >= 2 && t0 !== null && t1 !== null) {
      const raw = intakes.reduce((a, b) => a + b, 0) / intakes.length - ((t1 - t0) * KCAL_PER_KG) / (win.length - 1 || 1);
      const c = Math.min(1, logged / FULL_CONFIDENCE_DAYS);
      const target = prior !== null ? prior * (1 - c) + raw * c : raw;
      e = e === null ? target : e + 0.25 * (target - e);
    }
    out.push({ day: d.day, intake: d.intake, weightKg: d.weightKg, trendKg: tr[i], expenditure: e === null ? null : Math.round(e) });
  }
  const last = tr.length ? tr[tr.length - 1] : null;
  const weekAgo = tr.length > 7 ? tr[tr.length - 8] : null;
  return {
    days: out,
    expenditure: e === null ? null : Math.round(e),
    confidence: Math.min(1, logged / FULL_CONFIDENCE_DAYS),
    trendKg: last,
    weeklyChangeKg: last !== null && weekAgo !== null ? Math.round((last - weekAgo) * 100) / 100 : null,
    loggedDays: logged,
  };
}

export type CheckIn = {
  week: string;
  expenditure: number | null;
  trendKg: number | null;
  weeklyChangeKg: number | null;
  confidence: number;
  /** the target it recommends */
  kcal: number;
  previousKcal: number | null;
  /** why, as codes the screens turn into sentences: `start`, `noData`, `capped`, `floor`, `onTrack`, `faster`, `slower` */
  reasons: string[];
};

/** The week's check-in: the next target from the expenditure and the goal. */
export function checkIn(week: string, est: Estimate, goal: Goal, sex: Sex | null, previousKcal: number | null, fallback: number): CheckIn {
  const reasons: string[] = [];
  let kcal: number;
  if (est.expenditure === null) {
    kcal = previousKcal ?? fallback;
    reasons.push("noData");
  } else {
    if (est.confidence < 0.25) reasons.push("start");
    kcal = est.expenditure + goalDelta(goal);
    if (previousKcal !== null && Math.abs(kcal - previousKcal) > MAX_STEP) {
      kcal = previousKcal + Math.sign(kcal - previousKcal) * MAX_STEP;
      reasons.push("capped");
    }
    const want = goal.kind === "lose" ? -Math.abs(goal.rateKg) : goal.kind === "gain" ? Math.abs(goal.rateKg) : 0;
    // too early to judge a pace on a few days of data
    if (est.weeklyChangeKg !== null && est.confidence >= 0.25) {
      const off = est.weeklyChangeKg - want;
      if (Math.abs(off) <= 0.15) reasons.push("onTrack");
      else reasons.push(off < 0 ? "faster" : "slower");
    }
  }
  const floor = floorKcal(sex);
  if (kcal < floor) {
    kcal = floor;
    reasons.push("floor");
  }
  return { week, expenditure: est.expenditure, trendKg: est.trendKg, weeklyChangeKg: est.weeklyChangeKg, confidence: Math.round(est.confidence * 100) / 100, kcal: Math.round(kcal / 10) * 10, previousKcal, reasons };
}

/** The Monday a day's week starts on (ISO weeks). */
export function weekOf(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return addDays(day, -back);
}

export { addDays };
