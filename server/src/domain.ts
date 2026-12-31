// Qanun pure domain engine — no I/O. All dates are ISO yyyy-mm-dd (UTC arithmetic),
// all money is integer minor units. Deadline rules vary by jurisdiction: this engine
// computes from the firm's own configuration and is NOT legal advice.

export const CASE_TYPES = ['civil', 'criminal', 'family', 'commercial', 'labor', 'real_estate'] as const;
export type CaseType = (typeof CASE_TYPES)[number];
export const CASE_TYPE_AR: Record<string, string> = {
  civil: 'مدنية', criminal: 'جزائية', family: 'أحوال شخصية',
  commercial: 'تجارية', labor: 'عمالية', real_estate: 'عقارية',
};
export const STAGES = ['intake', 'filed', 'hearings', 'judgment', 'appeal', 'execution', 'closed'] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_AR: Record<string, string> = {
  intake: 'استقبال ودراسة', filed: 'مرفوعة', hearings: 'جلسات', judgment: 'حكم',
  appeal: 'استئناف', execution: 'تنفيذ', closed: 'مغلقة',
};
export const OUTCOMES = ['won', 'lost', 'settled'] as const;
export const DEFAULT_WEEKEND = [5, 6]; // Friday, Saturday (0=Sunday)
export const DEFAULT_APPEAL_PRESETS = [15, 30, 60];

// ---------- dates ----------
export function parseDate(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}
export function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
export function todayIso(now = new Date()): string {
  return fmtDate(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
}
export function addDays(date: string, n: number): string {
  const d = parseDate(date);
  d.setUTCDate(d.getUTCDate() + n);
  return fmtDate(d);
}
export function diffDays(a: string, b: string): number {
  return Math.round((parseDate(b).getTime() - parseDate(a).getTime()) / 86400000);
}
export function isValidDate(s: unknown): s is string {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && fmtDate(parseDate(s)) === s;
}
export function addMonthsClamped(date: string, months: number): string {
  const d = parseDate(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return fmtDate(d);
}

// ---------- deadline calculator ----------
export interface DeadlineConfig {
  weekend?: number[]; // day-of-week numbers, 0=Sunday … 6=Saturday
  holidays?: string[]; // ISO dates
  rollForward?: boolean; // calendar mode: deadline on weekend/holiday rolls to next court day
}
export function isCourtDay(date: string, cfg: DeadlineConfig = {}): boolean {
  const weekend = cfg.weekend ?? DEFAULT_WEEKEND;
  if (weekend.includes(parseDate(date).getUTCDay())) return false;
  if ((cfg.holidays ?? []).includes(date)) return false;
  return true;
}
export function nextCourtDay(date: string, cfg: DeadlineConfig = {}): string {
  let d = date;
  while (!isCourtDay(d, cfg)) d = addDays(d, 1);
  return d;
}
/** Add N court days, excluding the start day; weekends and holidays don't count. */
export function addCourtDays(start: string, n: number, cfg: DeadlineConfig = {}): string {
  if (n <= 0) return nextCourtDay(start, cfg);
  let d = start;
  let left = n;
  while (left > 0) {
    d = addDays(d, 1);
    if (isCourtDay(d, cfg)) left--;
  }
  return d;
}
export interface DeadlineResult {
  from: string; days: number; mode: 'court' | 'calendar';
  deadline: string; rolled: boolean; rawDeadline: string;
}
export function computeDeadline(
  from: string, days: number, mode: 'court' | 'calendar', cfg: DeadlineConfig = {},
): DeadlineResult {
  if (mode === 'court') {
    const deadline = addCourtDays(from, days, cfg);
    return { from, days, mode, deadline, rolled: false, rawDeadline: deadline };
  }
  const raw = addDays(from, days);
  const roll = cfg.rollForward ?? true;
  const deadline = roll ? nextCourtDay(raw, cfg) : raw;
  return { from, days, mode, deadline, rolled: deadline !== raw, rawDeadline: raw };
}
/** Appeal window from a judgment date using a preset (days) and mode. */
export function appealDeadline(
  judgmentDate: string, presetDays: number, mode: 'court' | 'calendar' = 'calendar',
  cfg: DeadlineConfig = {},
): DeadlineResult {
  return computeDeadline(judgmentDate, presetDays, mode, cfg);
}
export type Urgency = 'overdue' | 'critical' | 'soon' | 'ok';
export function urgencyBand(deadline: string, today: string): { daysRemaining: number; band: Urgency } {
  const daysRemaining = diffDays(today, deadline);
  const band: Urgency = daysRemaining < 0 ? 'overdue' : daysRemaining <= 3 ? 'critical' : daysRemaining <= 7 ? 'soon' : 'ok';
  return { daysRemaining, band };
}

// ---------- statute of limitations ----------
export type LimitationBand = 'expired' | 'd30' | 'd90' | 'd180' | 'ok';
export function limitationStatus(
  limitationDate: string, today: string,
): { daysLeft: number; band: LimitationBand; expired: boolean } {
  const daysLeft = diffDays(today, limitationDate);
  const band: LimitationBand = daysLeft < 0 ? 'expired' : daysLeft <= 30 ? 'd30' : daysLeft <= 90 ? 'd90' : daysLeft <= 180 ? 'd180' : 'ok';
  return { daysLeft, band, expired: daysLeft < 0 };
}

// ---------- hearing conflicts ----------
export interface HearingSlot {
  id?: number; lawyerId: number; courtroom?: string;
  date: string; startMin: number; durationMin: number;
}
export function slotsOverlap(a: HearingSlot, b: HearingSlot): boolean {
  return a.date === b.date &&
    a.startMin < b.startMin + b.durationMin &&
    b.startMin < a.startMin + a.durationMin;
}
export interface Conflict { hearing: HearingSlot; reason: 'lawyer' | 'courtroom' }
export function findConflicts(candidate: HearingSlot, existing: HearingSlot[]): Conflict[] {
  const out: Conflict[] = [];
  for (const h of existing) {
    if (candidate.id !== undefined && h.id === candidate.id) continue;
    if (!slotsOverlap(candidate, h)) continue;
    if (h.lawyerId === candidate.lawyerId) out.push({ hearing: h, reason: 'lawyer' });
    else if (candidate.courtroom && h.courtroom && candidate.courtroom === h.courtroom) {
      out.push({ hearing: h, reason: 'courtroom' });
    }
  }
  return out;
}
/** Suggest free start times (minutes from midnight) for the same lawyer, court hours 9:00–15:00. */
export function suggestSlots(
  candidate: HearingSlot, existing: HearingSlot[], max = 4, cfg: DeadlineConfig = {},
): { date: string; startMin: number }[] {
  const out: { date: string; startMin: number }[] = [];
  for (let offset = 0; offset < 14 && out.length < max; offset++) {
    const date = addDays(candidate.date, offset);
    if (offset > 0 && !isCourtDay(date, cfg)) continue;
    for (let start = 9 * 60; start + candidate.durationMin <= 15 * 60 && out.length < max; start += 30) {
      if (offset === 0 && start === candidate.startMin) continue;
      const trial: HearingSlot = { ...candidate, date, startMin: start };
      if (findConflicts(trial, existing).length === 0) out.push({ date, startMin: start });
    }
  }
  return out;
}
export function fmtTime(startMin: number): string {
  const h = Math.floor(startMin / 60);
  const m = startMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// ---------- case analytics ----------
export interface CaseLike {
  type: string; stage: string; openedDate: string;
  closedDate?: string | null; outcome?: string | null;
}
export function caseAgeDays(c: CaseLike, today: string): number {
  return Math.max(0, diffDays(c.openedDate, c.closedDate || today));
}
export function stageFunnel(cases: CaseLike[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of STAGES) out[s] = 0;
  for (const c of cases) out[c.stage] = (out[c.stage] ?? 0) + 1;
  return out;
}
export function outcomeCounts(cases: CaseLike[]): { won: number; lost: number; settled: number; decided: number; winRatePct: number } {
  let won = 0, lost = 0, settled = 0;
  for (const c of cases) {
    if (c.outcome === 'won') won++;
    else if (c.outcome === 'lost') lost++;
    else if (c.outcome === 'settled') settled++;
  }
  const decided = won + lost + settled;
  return { won, lost, settled, decided, winRatePct: decided ? Math.round((won / decided) * 100) : 0 };
}
export function avgDaysToCloseByType(cases: CaseLike[]): Record<string, { count: number; avgDays: number }> {
  const acc: Record<string, { count: number; total: number }> = {};
  for (const c of cases) {
    if (!c.closedDate) continue;
    const a = (acc[c.type] ??= { count: 0, total: 0 });
    a.count++;
    a.total += Math.max(0, diffDays(c.openedDate, c.closedDate));
  }
  const out: Record<string, { count: number; avgDays: number }> = {};
  for (const [k, v] of Object.entries(acc)) out[k] = { count: v.count, avgDays: Math.round(v.total / v.count) };
  return out;
}
export interface StageEvent { stage: string; date: string }
export function stageDurations(events: StageEvent[], today: string): { stage: string; from: string; to: string; days: number }[] {
  const sorted = [...events].sort((a, b) => a.date.localeCompare(b.date));
  return sorted.map((e, i) => {
    const to = i + 1 < sorted.length ? sorted[i + 1].date : today;
    return { stage: e.stage, from: e.date, to, days: Math.max(0, diffDays(e.date, to)) };
  });
}

// ---------- fees & installments ----------
export interface Installment { seq: number; dueDate: string; amountMinor: number }
export function splitInstallments(
  totalMinor: number, count: number, firstDue: string, intervalMonths = 1,
): Installment[] {
  const n = Math.max(1, Math.floor(count));
  const base = Math.floor(totalMinor / n);
  const remainder = totalMinor - base * n;
  return Array.from({ length: n }, (_, i) => ({
    seq: i + 1,
    dueDate: addMonthsClamped(firstDue, i * intervalMonths),
    amountMinor: base + (i < remainder ? 1 : 0), // remainder minor units go to earliest installments
  }));
}
export function successFeeMinor(awardedMinor: number, pct: number): number {
  return Math.round((Math.max(0, awardedMinor) * pct) / 100);
}
export type FeeKind = 'fixed' | 'hourly' | 'fixed_success';
export function feeTotalMinor(agreement: {
  kind: FeeKind; fixedMinor?: number; successPct?: number; awardedMinor?: number;
  hourlyRateMinor?: number; billedMinutes?: number;
}): number {
  if (agreement.kind === 'hourly') {
    return Math.round(((agreement.billedMinutes ?? 0) / 60) * (agreement.hourlyRateMinor ?? 0));
  }
  const fixed = agreement.fixedMinor ?? 0;
  if (agreement.kind === 'fixed_success') {
    return fixed + successFeeMinor(agreement.awardedMinor ?? 0, agreement.successPct ?? 0);
  }
  return fixed;
}
export interface AllocatedInstallment extends Installment {
  id?: number; paidMinor: number; remainingMinor: number;
  status: 'paid' | 'partial' | 'due' | 'overdue';
}
/** Allocate a pool of payments to installments oldest-due-first. */
export function allocatePayments(
  installments: (Installment & { id?: number })[], totalPaidMinor: number, today: string,
): AllocatedInstallment[] {
  let pool = Math.max(0, totalPaidMinor);
  return [...installments]
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.seq - b.seq)
    .map((inst) => {
      const paidMinor = Math.min(pool, inst.amountMinor);
      pool -= paidMinor;
      const remainingMinor = inst.amountMinor - paidMinor;
      const status: AllocatedInstallment['status'] =
        remainingMinor === 0 ? 'paid' : paidMinor > 0 ? 'partial' : inst.dueDate < today ? 'overdue' : 'due';
      return { ...inst, paidMinor, remainingMinor, status };
    });
}
export function arrearsAging(
  allocated: AllocatedInstallment[], today: string,
): { current: number; d1_30: number; d31_60: number; d61_90: number; over90: number; totalOverdue: number } {
  const out = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over90: 0, totalOverdue: 0 };
  for (const inst of allocated) {
    if (inst.remainingMinor <= 0) continue;
    const late = diffDays(inst.dueDate, today);
    if (late <= 0) out.current += inst.remainingMinor;
    else {
      out.totalOverdue += inst.remainingMinor;
      if (late <= 30) out.d1_30 += inst.remainingMinor;
      else if (late <= 60) out.d31_60 += inst.remainingMinor;
      else if (late <= 90) out.d61_90 += inst.remainingMinor;
      else out.over90 += inst.remainingMinor;
    }
  }
  return out;
}

// ---------- time tracking ----------
/** Round minutes up to the billing increment (default 6 minutes = 0.1h). */
export function roundMinutes(minutes: number, increment = 6): number {
  if (minutes <= 0) return 0;
  return Math.ceil(minutes / increment) * increment;
}
export function billableAmountMinor(minutes: number, hourlyRateMinor: number, increment = 6): number {
  return Math.round((roundMinutes(minutes, increment) / 60) * hourlyRateMinor);
}
export interface TimeEntryLike { minutes: number; hourlyRateMinor: number; billable: boolean }
export function invoiceTotals(entries: TimeEntryLike[], increment = 6): {
  entries: number; rawMinutes: number; billedMinutes: number; totalMinor: number;
} {
  const billable = entries.filter((e) => e.billable);
  return {
    entries: billable.length,
    rawMinutes: billable.reduce((s, e) => s + e.minutes, 0),
    billedMinutes: billable.reduce((s, e) => s + roundMinutes(e.minutes, increment), 0),
    totalMinor: billable.reduce((s, e) => s + billableAmountMinor(e.minutes, e.hourlyRateMinor, increment), 0),
  };
}

// ---------- document checklists ----------
export const DOCUMENT_TEMPLATES: Record<string, { name: string; required: boolean }[]> = {
  civil: [
    { name: 'وكالة المحامي', required: true }, { name: 'لائحة الدعوى', required: true },
    { name: 'هوية الموكل', required: true }, { name: 'المستندات المؤيدة (عقود/إيصالات)', required: true },
    { name: 'إخطار/إنذار عدلي', required: false }, { name: 'تقرير خبير', required: false },
  ],
  criminal: [
    { name: 'وكالة المحامي', required: true }, { name: 'محضر الشرطة/الضبط', required: true },
    { name: 'لائحة الاتهام', required: true }, { name: 'هوية الموكل', required: true },
    { name: 'إفادات الشهود', required: false }, { name: 'طلب إخلاء سبيل/كفالة', required: false },
  ],
  family: [
    { name: 'وكالة المحامي', required: true }, { name: 'عقد الزواج', required: true },
    { name: 'هويات الطرفين', required: true }, { name: 'شهادات ميلاد الأبناء', required: false },
    { name: 'كشف دخل/راتب', required: false }, { name: 'دفتر العائلة', required: false },
  ],
  commercial: [
    { name: 'وكالة المحامي', required: true }, { name: 'السجل التجاري', required: true },
    { name: 'العقد التجاري', required: true }, { name: 'الفواتير وكشف الحساب', required: true },
    { name: 'المراسلات التجارية', required: false }, { name: 'شيكات/كمبيالات', required: false },
  ],
  labor: [
    { name: 'وكالة المحامي', required: true }, { name: 'عقد العمل', required: true },
    { name: 'قسائم الرواتب', required: true }, { name: 'كتاب إنهاء الخدمة', required: false },
    { name: 'سجل الدوام', required: false }, { name: 'شهادة خبرة', required: false },
  ],
  real_estate: [
    { name: 'وكالة المحامي', required: true }, { name: 'سند الملكية (طابو)', required: true },
    { name: 'مخطط المساحة', required: true }, { name: 'عقد البيع/الإيجار', required: false },
    { name: 'براءة ذمة/ضرائب', required: false }, { name: 'صور العقار', required: false },
  ],
};
export function checklistCompleteness(items: { name: string; required: boolean; done: boolean }[]): {
  total: number; done: number; pct: number;
  requiredTotal: number; requiredDone: number; missingRequired: string[];
} {
  const total = items.length;
  const done = items.filter((i) => i.done).length;
  const req = items.filter((i) => i.required);
  return {
    total, done,
    pct: total ? Math.round((done / total) * 100) : 100,
    requiredTotal: req.length,
    requiredDone: req.filter((i) => i.done).length,
    missingRequired: req.filter((i) => !i.done).map((i) => i.name),
  };
}

// ---------- Arabic normalization, phone, masking, CSV ----------
export function normalizeArabic(s: string): string {
  return (s || '')
    .replace(/[ً-ٰٟ]/g, '') // diacritics
    .replace(/[إأآا]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
export function normalizePhone(raw: string): string {
  let digits = (raw || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '');
  if (digits.startsWith('00970')) digits = digits.slice(2);
  if (digits.startsWith('970')) return '+' + digits;
  if (digits.startsWith('0')) return '+970' + digits.slice(1);
  return digits ? '+970' + digits : '';
}
/** Keep only the last 4 digits of an ID — the full number is never stored. */
export function maskId(raw: string): string {
  const digits = (raw || '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : digits;
}
export function csvEscape(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers, ...rows].map((r) => r.map(csvEscape).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n'; // UTF-8 BOM so Excel opens Arabic correctly
}
export function slugify(s: string): string {
  const slug = (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'firm';
}
