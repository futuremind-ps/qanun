import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addCourtDays, addMonthsClamped, allocatePayments, appealDeadline, arrearsAging,
  avgDaysToCloseByType, billableAmountMinor, caseAgeDays, checklistCompleteness,
  computeDeadline, feeTotalMinor, findConflicts, invoiceTotals, isCourtDay,
  limitationStatus, maskId, normalizeArabic, normalizePhone, outcomeCounts,
  roundMinutes, splitInstallments, stageDurations, stageFunnel, successFeeMinor,
  suggestSlots, toCsv, urgencyBand, DOCUMENT_TEMPLATES,
} from '../src/domain.js';

// 2026-01-01 is a Thursday; 2026-01-02 Fri, 01-03 Sat, 01-04 Sun.
test('court day: Fri/Sat weekend by default', () => {
  assert.equal(isCourtDay('2026-01-01'), true); // Thu
  assert.equal(isCourtDay('2026-01-02'), false); // Fri
  assert.equal(isCourtDay('2026-01-03'), false); // Sat
  assert.equal(isCourtDay('2026-01-04'), true); // Sun
});

test('court day: configurable weekend (Sat/Sun)', () => {
  assert.equal(isCourtDay('2026-01-02', { weekend: [0, 6] }), true); // Fri works
  assert.equal(isCourtDay('2026-01-04', { weekend: [0, 6] }), false); // Sun off
});

test('addCourtDays skips weekend', () => {
  // Thu +1 court day = Sun (Fri/Sat skipped)
  assert.equal(addCourtDays('2026-01-01', 1), '2026-01-04');
  assert.equal(addCourtDays('2026-01-01', 5), '2026-01-08'); // Sun..Thu
});

test('addCourtDays skips firm holidays', () => {
  assert.equal(addCourtDays('2026-01-01', 1, { holidays: ['2026-01-04'] }), '2026-01-05');
  assert.equal(isCourtDay('2026-01-05', { holidays: ['2026-01-05'] }), false);
});

test('calendar deadline rolls forward off weekend', () => {
  // Thu 2026-01-01 +1 calendar = Fri -> rolls to Sun
  const r = computeDeadline('2026-01-01', 1, 'calendar');
  assert.equal(r.rawDeadline, '2026-01-02');
  assert.equal(r.deadline, '2026-01-04');
  assert.equal(r.rolled, true);
});

test('calendar deadline roll can be disabled; holiday roll works', () => {
  assert.equal(computeDeadline('2026-01-01', 1, 'calendar', { rollForward: false }).deadline, '2026-01-02');
  const r = computeDeadline('2026-01-01', 4, 'calendar', { holidays: ['2026-01-05'] });
  assert.equal(r.rawDeadline, '2026-01-05');
  assert.equal(r.deadline, '2026-01-06');
});

test('appeal presets 15/30/60 from judgment date', () => {
  // Judgment Thu 2026-01-01; +15 calendar = Fri 01-16 -> rolls to Sun 01-18
  assert.equal(appealDeadline('2026-01-01', 15).deadline, '2026-01-18');
  assert.equal(appealDeadline('2026-01-01', 30).deadline, '2026-02-01'); // 01-31 is Sat -> rolls to Sun
  assert.equal(appealDeadline('2026-01-01', 60, 'court').mode, 'court');
});

test('urgency bands overdue/critical/soon/ok', () => {
  assert.deepEqual(urgencyBand('2026-01-01', '2026-01-02'), { daysRemaining: -1, band: 'overdue' });
  assert.equal(urgencyBand('2026-01-04', '2026-01-01').band, 'critical'); // 3
  assert.equal(urgencyBand('2026-01-08', '2026-01-01').band, 'soon'); // 7
  assert.equal(urgencyBand('2026-01-09', '2026-01-01').band, 'ok'); // 8
  assert.equal(urgencyBand('2026-01-01', '2026-01-01').band, 'critical'); // due today
});

test('hearing conflict: same lawyer overlap, adjacent ok', () => {
  const existing = [{ id: 1, lawyerId: 7, courtroom: 'قاعة 1', date: '2026-01-05', startMin: 540, durationMin: 60 }];
  const overlap = findConflicts({ lawyerId: 7, date: '2026-01-05', startMin: 570, durationMin: 60 }, existing);
  assert.equal(overlap.length, 1);
  assert.equal(overlap[0].reason, 'lawyer');
  assert.equal(findConflicts({ lawyerId: 7, date: '2026-01-05', startMin: 600, durationMin: 60 }, existing).length, 0);
  assert.equal(findConflicts({ lawyerId: 7, date: '2026-01-06', startMin: 540, durationMin: 60 }, existing).length, 0);
});

test('hearing conflict: same courtroom different lawyer; self excluded', () => {
  const existing = [{ id: 1, lawyerId: 7, courtroom: 'قاعة 1', date: '2026-01-05', startMin: 540, durationMin: 60 }];
  const room = findConflicts({ lawyerId: 8, courtroom: 'قاعة 1', date: '2026-01-05', startMin: 550, durationMin: 30 }, existing);
  assert.equal(room[0].reason, 'courtroom');
  assert.equal(findConflicts({ id: 1, lawyerId: 7, courtroom: 'قاعة 1', date: '2026-01-05', startMin: 540, durationMin: 60 }, existing).length, 0);
});

test('suggestSlots finds free slots same day then next court days', () => {
  const existing = [{ id: 1, lawyerId: 7, date: '2026-01-05', startMin: 540, durationMin: 120 }];
  const suggestions = suggestSlots({ lawyerId: 7, date: '2026-01-05', startMin: 540, durationMin: 60 }, existing);
  assert.ok(suggestions.length >= 1);
  assert.equal(suggestions[0].date, '2026-01-05');
  assert.equal(suggestions[0].startMin, 660); // 11:00, after the 9-11 hearing
  for (const s of suggestions) {
    assert.equal(findConflicts({ lawyerId: 7, date: s.date, startMin: s.startMin, durationMin: 60 }, existing).length, 0);
  }
});

test('case age, funnel, outcomes, avg close by type', () => {
  const cases = [
    { type: 'civil', stage: 'closed', openedDate: '2026-01-01', closedDate: '2026-01-31', outcome: 'won' },
    { type: 'civil', stage: 'closed', openedDate: '2026-01-01', closedDate: '2026-03-02', outcome: 'lost' },
    { type: 'labor', stage: 'hearings', openedDate: '2026-01-01', outcome: null },
    { type: 'labor', stage: 'closed', openedDate: '2026-01-01', closedDate: '2026-01-11', outcome: 'settled' },
  ];
  assert.equal(caseAgeDays(cases[2], '2026-01-11'), 10);
  assert.equal(caseAgeDays(cases[0], '2026-06-01'), 30); // closed date caps age
  const funnel = stageFunnel(cases);
  assert.equal(funnel.closed, 3);
  assert.equal(funnel.hearings, 1);
  assert.equal(funnel.intake, 0);
  const outcomes = outcomeCounts(cases);
  assert.deepEqual([outcomes.won, outcomes.lost, outcomes.settled, outcomes.winRatePct], [1, 1, 1, 33]);
  const avg = avgDaysToCloseByType(cases);
  assert.equal(avg.civil.avgDays, 45); // (30+60)/2
  assert.equal(avg.labor.avgDays, 10);
});

test('stage durations from events', () => {
  const durations = stageDurations([
    { stage: 'intake', date: '2026-01-01' },
    { stage: 'filed', date: '2026-01-11' },
    { stage: 'hearings', date: '2026-02-10' },
  ], '2026-02-20');
  assert.deepEqual(durations.map((d) => d.days), [10, 30, 10]);
});

test('splitInstallments remainder minor units to earliest', () => {
  const inst = splitInstallments(100001, 3, '2026-01-15');
  assert.deepEqual(inst.map((i) => i.amountMinor), [33334, 33334, 33333]);
  assert.equal(inst.reduce((s, i) => s + i.amountMinor, 0), 100001);
  assert.deepEqual(inst.map((i) => i.dueDate), ['2026-01-15', '2026-02-15', '2026-03-15']);
});

test('installments month-end clamp', () => {
  assert.equal(addMonthsClamped('2026-01-31', 1), '2026-02-28');
  const inst = splitInstallments(300, 3, '2026-01-31');
  assert.deepEqual(inst.map((i) => i.dueDate), ['2026-01-31', '2026-02-28', '2026-03-31']);
});

test('success fee and fee totals', () => {
  assert.equal(successFeeMinor(1000000, 10), 100000);
  assert.equal(successFeeMinor(0, 10), 0);
  assert.equal(feeTotalMinor({ kind: 'fixed', fixedMinor: 5000 }), 5000);
  assert.equal(feeTotalMinor({ kind: 'fixed_success', fixedMinor: 5000, successPct: 10, awardedMinor: 100000 }), 15000);
  assert.equal(feeTotalMinor({ kind: 'hourly', hourlyRateMinor: 40000, billedMinutes: 90 }), 60000);
});

test('payment allocation oldest-first with partial + overdue', () => {
  const inst = splitInstallments(300000, 3, '2026-01-01');
  const allocated = allocatePayments(inst, 150000, '2026-03-15');
  assert.deepEqual(allocated.map((i) => i.status), ['paid', 'partial', 'overdue']);
  assert.deepEqual(allocated.map((i) => i.remainingMinor), [0, 50000, 100000]);
  const future = allocatePayments(inst, 0, '2025-12-01');
  assert.ok(future.every((i) => i.status === 'due'));
});

test('arrears aging buckets', () => {
  const inst = [
    { seq: 1, dueDate: '2026-01-01', amountMinor: 10000 }, // 74 days late at 03-16
    { seq: 2, dueDate: '2026-03-01', amountMinor: 20000 }, // 15 days late
    { seq: 3, dueDate: '2026-04-01', amountMinor: 30000 }, // current
    { seq: 4, dueDate: '2025-11-01', amountMinor: 40000 }, // >90
  ];
  const aging = arrearsAging(allocatePayments(inst, 0, '2026-03-16'), '2026-03-16');
  assert.equal(aging.d61_90, 10000);
  assert.equal(aging.d1_30, 20000);
  assert.equal(aging.current, 30000);
  assert.equal(aging.over90, 40000);
  assert.equal(aging.totalOverdue, 70000);
});

test('time rounding to 6-minute increments and billable amount', () => {
  assert.equal(roundMinutes(0), 0);
  assert.equal(roundMinutes(1), 6);
  assert.equal(roundMinutes(60), 60);
  assert.equal(roundMinutes(61), 66);
  assert.equal(billableAmountMinor(30, 40000), 20000); // 0.5h × 400
  assert.equal(billableAmountMinor(61, 60000), 66000); // 66min × 600/h
});

test('invoice totals skip non-billable', () => {
  const totals = invoiceTotals([
    { minutes: 61, hourlyRateMinor: 60000, billable: true },
    { minutes: 30, hourlyRateMinor: 60000, billable: false },
    { minutes: 24, hourlyRateMinor: 30000, billable: true },
  ]);
  assert.equal(totals.entries, 2);
  assert.equal(totals.billedMinutes, 90);
  assert.equal(totals.totalMinor, 66000 + 12000);
});

test('limitation windows 180/90/30 and expired', () => {
  const today = '2026-01-01';
  assert.equal(limitationStatus('2025-12-31', today).band, 'expired');
  assert.equal(limitationStatus('2025-12-31', today).expired, true);
  assert.equal(limitationStatus('2026-01-31', today).band, 'd30');
  assert.equal(limitationStatus('2026-03-15', today).band, 'd90');
  assert.equal(limitationStatus('2026-06-01', today).band, 'd180');
  assert.equal(limitationStatus('2027-01-01', today).band, 'ok');
});

test('document templates exist for all case types; completeness + missing required', () => {
  for (const type of ['civil', 'criminal', 'family', 'commercial', 'labor', 'real_estate']) {
    assert.ok(DOCUMENT_TEMPLATES[type].length >= 5, type);
    assert.ok(DOCUMENT_TEMPLATES[type].some((d) => d.required), type);
  }
  const items = DOCUMENT_TEMPLATES.civil.map((d, i) => ({ ...d, done: i < 2 }));
  const c = checklistCompleteness(items);
  assert.equal(c.total, 6);
  assert.equal(c.done, 2);
  assert.equal(c.pct, 33);
  assert.equal(c.requiredTotal, 4);
  assert.equal(c.missingRequired.length, 2);
  assert.equal(checklistCompleteness([]).pct, 100);
});

test('Arabic normalization: ة/ه ي/ى إ/أ diacritics digits', () => {
  assert.equal(normalizeArabic('فاطمة الزهراء'), normalizeArabic('فاطمه الزهراء'));
  assert.equal(normalizeArabic('إبراهيم'), normalizeArabic('ابراهيم'));
  assert.equal(normalizeArabic('موسى'), normalizeArabic('موسي'));
  assert.equal(normalizeArabic('مُحَمَّد'), 'محمد');
  assert.equal(normalizeArabic('قضية ١٢٣'), 'قضيه 123');
});

test('phone normalization +970 and masked ID last4', () => {
  assert.equal(normalizePhone('0599111222'), '+970599111222');
  assert.equal(normalizePhone('+970 599 111 222'), '+970599111222');
  assert.equal(normalizePhone('00970599111222'), '+970599111222');
  assert.equal(normalizePhone('٠٥٩٩١١١٢٢٢'), '+970599111222');
  assert.equal(maskId('900123456'), '3456');
  assert.equal(maskId('12'), '12');
});

test('CSV has UTF-8 BOM and escapes quotes/commas', () => {
  const csv = toCsv(['الاسم', 'ملاحظة'], [['أحمد', 'قال "مرحبا", ثم غادر']]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.includes('"قال ""مرحبا"", ثم غادر"'));
  assert.ok(csv.endsWith('\r\n'));
});
