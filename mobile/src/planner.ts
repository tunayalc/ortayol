import { initialPreferences, makeParticipants, mobilityLevel } from './domain';
import { conditionLines, validateConditions } from './conditions';
import { categoryIds } from './catalog';
import { dayTitle, toMinutes, windowTitle } from './timeWindow';
import type { Category, CriterionWeights, Mobility, Preferences, SearchInput, TimeWindow, UserConditions } from './types';

/** Search settings a plan may carry. Null or left out: the plan says nothing about it, the form keeps its own. */
export type PlanWishes = { mobility?: Mobility | null; accessible?: boolean | null; time_window?: TimeWindow | null };
export type PlanBrief = PlanWishes & {
  indoor_backup?: boolean;
  city: string; area: string; group_size: number | null; duration_minutes: number;
  budget: 'unspecified' | 'low' | 'flexible'; environment: 'any' | 'indoor' | 'outdoor';
  pace: 'relaxed' | 'active'; interests: string[];
  conditions?: UserConditions;
};
export type PlanHandoff = PlanWishes & { city: string; group_size: number; category: Category; criterion_weights: CriterionWeights; conditions?: UserConditions };
export type MeetingPlan = { id: string; title: string; summary: string; reason: string; duration_minutes: number;
  steps: { title: string; minutes: number }[]; checks: string[]; handoff: PlanHandoff };
export type PlanResult = { plans: MeetingPlan[]; backups?: Record<string, MeetingPlan>; questions: string[]; warnings: string[]; source: 'activity_catalog' };
export type PlanInterpretation = { brief: PlanBrief; source: 'ollama'; model: string; warnings: string[]; questions?: string[]; selected_plan_id?: string | null };
export const emptyBrief: PlanBrief = { city: '', area: '', group_size: null, duration_minutes: 120, budget: 'unspecified', environment: 'any', pace: 'relaxed', interests: [] };
export const interests = [['conversation', 'Sohbet'], ['nature', 'Doğa'], ['culture', 'Kültür'], ['food', 'Yemek'], ['study', 'Çalışma'], ['creative', 'Yaratıcılık'], ['entertainment', 'Eğlence'], ['adventure', 'Macera ve spor']] as const;
export const options = {
  budget: [['unspecified', 'Tercih yok'], ['low', 'Ekonomik'], ['flexible', 'Esnek']],
  environment: [['any', 'Fark etmez'], ['indoor', 'Kapalı alan'], ['outdoor', 'Açık alan']],
  pace: [['relaxed', 'Sakin'], ['active', 'Hareketli']],
} as const;

/** Budget, surroundings and pace in one line. */
export const choiceLine = ({ budget, environment, pace }: PlanBrief) => [options.budget.find(([id]) => id === budget)?.[1], options.environment.find(([id]) => id === environment)?.[1], options.pace.find(([id]) => id === pace)?.[1]].join(', ');

/** The wishes of a plan in plain Turkish, in the words of the search form. */
export function wishLines({ mobility, accessible, time_window: when }: PlanWishes): string[] {
  const lines: string[] = [];
  if (when) lines.push(`Ne zaman: ${toMinutes(when.end) - toMinutes(when.start) < when.step_minutes ? `${dayTitle(when.date)}, ${when.start}` : windowTitle(when)}`);
  if (mobility) lines.push(`Herkese adil yol süresi: ${mobilityLevel(mobility.fairness)}, düşük karbon: ${mobilityLevel(mobility.carbon)}`);
  if (mobility?.avoid_crowds) lines.push('Kalabalık saatlerden kaçınılır');
  if (accessible !== undefined && accessible !== null) lines.push(accessible ? 'Basamaksız erişim gerekli' : 'Basamaksız erişim gerekmiyor');
  return lines;
}
/** Wishes and conditions together; a step-free way that is a condition as well is told once, with where the information comes from. */
export function planLines(plan: PlanWishes & { conditions?: UserConditions }): string[] {
  const told = plan.conditions?.required_features.includes('accessible');
  return [...wishLines(told ? { ...plan, accessible: null } : plan), ...conditionLines(plan.conditions)];
}

/** What no plan can do without, each under its own field of the form. */
export const briefProblems = ({ city, group_size }: PlanBrief): { city?: string; group_size?: string } =>
  ({ ...(city.trim() ? {} : { city: 'Şehir adını girin.' }), ...(group_size === null ? { group_size: 'Kaç kişi olduğunuzu yazın.' } : {}) });

type Current = { input: SearchInput; preferences: Preferences };
/** The text is read on top of the form's own settings, so that "çevreci olsun" does not silently reset fairness. */
export function briefWithForm(brief: PlanBrief, { input, preferences }: Current): PlanBrief {
  return { ...brief, mobility: brief.mobility || preferences.mobility, accessible: brief.accessible ?? Boolean(input.accessible), time_window: brief.time_window || input.timeWindow || null };
}
/** Settings that came back exactly as the form sent them were not mentioned: the plan leaves them alone. */
export function onlyMentioned(answer: PlanBrief, before: PlanBrief, sent: PlanBrief): PlanBrief {
  const plain = (value: unknown) => JSON.stringify(value && typeof value === 'object' ? Object.entries(value).sort(([a], [b]) => a.localeCompare(b)) : value ?? null);
  const own = <K extends keyof PlanWishes>(key: K) => (before[key] ?? null) === null && plain(answer[key]) === plain(sent[key]) ? undefined : answer[key];
  return { ...answer, mobility: own('mobility'), accessible: own('accessible'), time_window: own('time_window') };
}

export function planSearchInput(handoff: PlanHandoff, maxParticipants: number, current?: Current): Current {
  if (!handoff.city?.trim() || handoff.city.length > 80 || !Number.isInteger(handoff.group_size) || handoff.group_size < 2 || handoff.group_size > maxParticipants ||
    !categoryIds.includes(handoff.category)) throw new Error('Planın şehir, kişi sayısı veya mekân türü geçersiz.');
  const w = handoff.criterion_weights;
  if (!w || [w.rating, w.cost, w.proximity].some(n => !Number.isFinite(n) || n < 0 || n > 100) || w.rating + w.cost + w.proximity <= 0) throw new Error('Planın kriter ağırlıkları geçersiz.');
  validateConditions(handoff.conditions);
  const { mobility, time_window: when } = handoff, window = when || current?.input.timeWindow;
  if (mobility && [mobility.fairness, mobility.carbon].some(n => !Number.isFinite(n) || n < 0) || mobility && mobility.fairness + mobility.carbon > 80 ||
    when && (!Number.isFinite(Date.parse(when.date)) || !(toMinutes(when.end) > toMinutes(when.start)))) throw new Error('Planın yol önceliği veya saat aralığı geçersiz.');
  const conditions = handoff.conditions ? { ...handoff.conditions,
    budget_limit: handoff.conditions.budget_limit ? { ...handoff.conditions.budget_limit } : null,
    excluded_categories: [...handoff.conditions.excluded_categories], required_features: [...handoff.conditions.required_features] } : undefined;
  return { input: { city: handoff.city.trim(), category: handoff.category, categories: [handoff.category], participants: makeParticipants(handoff.group_size),
      travelMode: current?.input.travelMode || 'driving', accessible: handoff.accessible ?? Boolean(current?.input.accessible), timeWindow: window ? { ...window } : null },
    preferences: { ...initialPreferences, conditions, mobility: { ...(mobility || current?.preferences.mobility || initialPreferences.mobility!) }, weights: { rating: w.rating, cost: w.cost, proximity: w.proximity } } };
}
