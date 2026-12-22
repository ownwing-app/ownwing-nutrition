import { z } from "zod";

/**
 * What the person's phone says they burned, walked and weigh (the manifest's `health`; OwnWing's
 * packages/contracts/health/README.md): one row a day, replaced whole when the phone sends it again. Pure rules here;
 * the service keeps the rows.
 */

export const WORKOUTS = ["running", "walking", "hiking", "cycling", "swimming", "strength", "core", "hiit", "yoga", "pilates", "rowing", "elliptical", "stairs", "dance", "football", "basketball", "tennis", "martialArts", "climbing", "other"] as const;
export type WorkoutType = (typeof WORKOUTS)[number];

const n = (max: number) => z.number().finite().min(0).max(max);
const HealthDayInput = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  activeKcal: n(20000).optional(),
  restingKcal: n(10000).optional(),
  steps: n(300000).optional(),
  weightKg: z.number().finite().optional(),
  bodyFatPct: z.number().finite().optional(),
  workouts: z
    .array(z.object({ id: z.string().min(1).max(80), type: z.string().max(40).transform((t): WorkoutType => ((WORKOUTS as readonly string[]).includes(t) ? (t as WorkoutType) : "other")), start: z.string().max(40), minutes: n(2880), kcal: n(20000).optional() }))
    .max(50)
    .default([]),
});
export const HealthInput = z.object({ source: z.enum(["apple-health", "health-connect"]), timeZone: z.string().max(64).optional(), days: z.array(HealthDayInput).max(92) });
export type HealthInput = z.infer<typeof HealthInput>;

export type Workout = { id: string; type: WorkoutType; start: string; minutes: number; kcal: number | null };
export type HealthDay = { day: string; activeKcal: number | null; restingKcal: number | null; steps: number | null; workouts: Workout[]; source: string; updatedAt: number };

/**
 * The calories burned moving on a day. The phone's active energy already has the workouts in it; what was typed by
 * hand counts on top only when the phone saw no workout that day (else it is the same one twice).
 */
export function burned(typedKcal: number, h: HealthDay | null | undefined): number {
  if (!h || h.activeKcal === null) return Math.round(typedKcal);
  return Math.round(h.activeKcal + (h.workouts.length ? 0 : typedKcal));
}

/** A day's whole burn as measured, or null when the phone doesn't have both halves of a full day (no watch, or not worn). */
export function wholeBurn(h: HealthDay): number | null {
  return h.activeKcal !== null && h.restingKcal !== null && h.restingKcal >= 1000 ? h.activeKcal + h.restingKcal : null;
}

export const USUAL_DAYS = 14;
export const USUAL_MIN = 4;

/** What a person usually burns, from the full days given: null under four of them. */
export function usual(days: HealthDay[]): { total: number; active: number; days: number } | null {
  const full = days.filter((d) => wholeBurn(d) !== null);
  if (full.length < USUAL_MIN) return null;
  const mean = (f: (d: HealthDay) => number) => full.reduce((a, d) => a + f(d), 0) / full.length;
  return { total: Math.round(mean((d) => wholeBurn(d)!) / 10) * 10, active: Math.round(mean((d) => d.activeKcal!)), days: full.length };
}

/** A watch can be far off: what it says is held within a quarter below and a third above the formula's. */
export const held = (measured: number, formula: number | null) => (formula === null ? measured : Math.round(Math.min(formula * 1.33, Math.max(formula * 0.75, measured))));
