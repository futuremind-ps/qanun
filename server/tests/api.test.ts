import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { seedDemo } from '../src/seed.js';
import { addDays, todayIso } from '../src/domain.js';

let server: Server;
let base = '';
let tokenA = '';
let tokenB = '';
let lawyerId = 0;
let clientId = 0;
let clientCode = '';
let caseId = 0;
let agreementId = 0;

async function req(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString('utf-8');
  let json: any = {};
  try { json = JSON.parse(text); } catch { /* csv etc. */ }
  return { status: res.status, json, text, buf };
}

before(async () => {
  const db = openDb(':memory:');
  seedDemo(db);
  server = createApp(db).listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});
after(() => server.close());

test('health + demo login + dashboard has critical appeal & limitation alert', async () => {
  const health = await req('GET', '/api/health');
  assert.equal(health.json.app, 'qanun');
  const login = await req('POST', '/api/auth/login', { email: 'demo@qanun.app', password: 'demo1234' });
  assert.equal(login.status, 200);
  assert.equal(login.json.firm.slug, 'adala');
  const dash = await req('GET', '/api/dashboard', undefined, login.json.token);
  assert.equal(dash.json.totalCases, 10);
  assert.ok(dash.json.criticalDeadlines.length + dash.json.overdueDeadlines.length >= 1);
  assert.ok(dash.json.limitationAlerts.length >= 1);
  assert.ok(dash.json.collections.overdueMinor > 0);
  assert.ok(dash.json.workload.length === 3);
});

test('register firm A and B; auth required', async () => {
  const a = await req('POST', '/api/auth/register', {
    firmName: 'مكتب الأمانة', email: 'a@test.app', password: 'secret1', slug: 'amana', city: 'الخليل',
  });
  assert.equal(a.status, 201);
  tokenA = a.json.token;
  const b = await req('POST', '/api/auth/register', {
    firmName: 'مكتب آخر', email: 'b@test.app', password: 'secret1', slug: 'other-firm',
  });
  tokenB = b.json.token;
  assert.equal((await req('GET', '/api/cases')).status, 401);
  assert.equal((await req('POST', '/api/auth/login', { email: 'a@test.app', password: 'wrong' })).status, 401);
});

test('lawyer + client CRUD with masked ID and Arabic search', async () => {
  const lawyer = await req('POST', '/api/lawyers', {
    name: 'أ. هدى سلامة', specialty: 'مدني', barNumber: 'BAR-77', hourlyRateMinor: 40000,
  }, tokenA);
  assert.equal(lawyer.status, 201);
  lawyerId = lawyer.json.lawyer.id;
  const client = await req('POST', '/api/clients', {
    name: 'فاطمة إبراهيم', phone: '0599111222', nationalId: '900123456', kind: 'individual',
  }, tokenA);
  assert.equal(client.status, 201);
  clientId = client.json.client.id;
  clientCode = client.json.client.code;
  assert.equal(client.json.client.id_last4, '3456'); // full ID never stored
  assert.equal(client.json.client.phone_norm, '+970599111222');
  const search = await req('GET', `/api/clients?q=${encodeURIComponent('فاطمه ابراهيم')}`, undefined, tokenA);
  assert.equal(search.json.clients.length, 1); // ة/ه + إ/ا normalized
  const byPhone = await req('GET', '/api/clients?q=599111', undefined, tokenA);
  assert.equal(byPhone.json.clients.length, 1);
});

test('case CRUD auto-creates document checklist from type template', async () => {
  const created = await req('POST', '/api/cases', {
    clientId, lawyerId, title: 'مطالبة تعويض', number: '2026/1', type: 'civil',
    court: 'محكمة بداية الخليل', opponent: 'شركة', claimAmountMinor: 5000000,
    openedDate: todayIso(), limitationDate: addDays(todayIso(), 25),
    confidentialNotes: 'سرية جدًا',
  }, tokenA);
  assert.equal(created.status, 201);
  caseId = created.json.case.id;
  assert.equal(created.json.case.limitation.band, 'd30');
  const detail = await req('GET', `/api/cases/${caseId}`, undefined, tokenA);
  assert.equal(detail.json.documents.length, 6);
  assert.equal(detail.json.checklist.pct, 0);
  assert.equal(detail.json.checklist.missingRequired.length, 4);
});

test('firm isolation: firm B cannot see firm A case/client', async () => {
  assert.equal((await req('GET', `/api/cases/${caseId}`, undefined, tokenB)).status, 404);
  assert.equal((await req('GET', `/api/clients/${clientId}`, undefined, tokenB)).status, 404);
  const listB = await req('GET', '/api/cases', undefined, tokenB);
  assert.equal(listB.json.cases.length, 0);
});

test('hearing conflict returns 409 with suggestions; suggestion books cleanly', async () => {
  const date = addDays(todayIso(), 3);
  const first = await req('POST', '/api/hearings', {
    caseId, lawyerId, date, startMin: 540, durationMin: 60, courtroom: 'قاعة 1', purpose: 'مرافعة',
  }, tokenA);
  assert.equal(first.status, 201);
  const clash = await req('POST', '/api/hearings', {
    caseId, lawyerId, date, startMin: 570, durationMin: 60, courtroom: 'قاعة 2',
  }, tokenA);
  assert.equal(clash.status, 409);
  assert.ok(clash.json.error.includes('تعارض'));
  assert.ok(clash.json.suggestions.length >= 1);
  const s = clash.json.suggestions[0];
  const booked = await req('POST', '/api/hearings', {
    caseId, lawyerId, date: s.date, startMin: s.startMin, durationMin: 60, courtroom: 'قاعة 2',
  }, tokenA);
  assert.equal(booked.status, 201);
  // outcome + next hearing quick-create
  const outcome = await req('POST', `/api/hearings/${first.json.hearing.id}/outcome`, {
    outcome: 'adjourned', notes: 'أُجلت لسماع شاهد', nextDate: addDays(todayIso(), 10), nextStartMin: 540,
  }, tokenA);
  assert.equal(outcome.status, 200);
  assert.ok(outcome.json.nextHearing.id);
});

test('judgment auto-creates appeal deadline task via calculator', async () => {
  const judgmentDate = addDays(todayIso(), -13);
  const r = await req('POST', `/api/cases/${caseId}/judgment`, {
    judgmentDate, appealDays: 15, mode: 'calendar', outcome: 'lost',
  }, tokenA);
  assert.equal(r.status, 201);
  assert.ok(r.json.deadline.deadline >= addDays(todayIso(), 1));
  assert.ok(['critical', 'soon'].includes(r.json.band));
  assert.equal(r.json.task.kind, 'appeal_deadline');
  assert.equal(r.json.task.source, 'auto');
  const detail = await req('GET', `/api/cases/${caseId}`, undefined, tokenA);
  assert.equal(detail.json.case.stage, 'judgment');
  assert.ok(detail.json.tasks.some((t: any) => t.kind === 'appeal_deadline'));
});

test('deadline calc endpoint court-days mode', async () => {
  const r = await req('POST', '/api/deadline/calc', { from: '2026-01-01', days: 1, mode: 'court' }, tokenA);
  assert.equal(r.json.deadline, '2026-01-04'); // Thu -> Sun, Fri/Sat skipped
});

test('documents completeness updates when checked off', async () => {
  const detail = await req('GET', `/api/cases/${caseId}`, undefined, tokenA);
  const required = detail.json.documents.filter((d: any) => d.required === 1);
  for (const doc of required) {
    const r = await req('PATCH', `/api/documents/${doc.id}`, { done: true }, tokenA);
    assert.equal(r.status, 200);
  }
  const after2 = await req('GET', `/api/cases/${caseId}`, undefined, tokenA);
  assert.equal(after2.json.checklist.requiredDone, 4);
  assert.equal(after2.json.checklist.missingRequired.length, 0);
  assert.equal(after2.json.checklist.pct, 67);
});

test('time entries round to 6min and generate invoice', async () => {
  const t1 = await req('POST', `/api/cases/${caseId}/time`, {
    lawyerId, minutes: 61, description: 'صياغة مذكرة', date: todayIso(),
  }, tokenA);
  assert.equal(t1.json.billedMinutes, 66);
  assert.equal(t1.json.amountMinor, 44000); // 66/60 × 40000
  await req('POST', `/api/cases/${caseId}/time`, {
    lawyerId, minutes: 30, description: 'مكالمة', date: todayIso(), billable: false,
  }, tokenA);
  const invoice = await req('POST', `/api/cases/${caseId}/invoice`, {}, tokenA);
  assert.equal(invoice.status, 201);
  assert.equal(invoice.json.invoice.total_minor, 44000);
  assert.equal(invoice.json.totals.entries, 1); // non-billable excluded
  const again = await req('POST', `/api/cases/${caseId}/invoice`, {}, tokenA);
  assert.equal(again.status, 400); // nothing unbilled left
});

test('fees lifecycle: agreement, installments, payment, receipt QR, success fee', async () => {
  const fee = await req('POST', `/api/cases/${caseId}/fees`, {
    kind: 'fixed_success', fixedMinor: 300001, successPct: 10,
    installmentsCount: 3, firstDueDate: addDays(todayIso(), -40),
  }, tokenA);
  assert.equal(fee.status, 201);
  agreementId = fee.json.fee.id;
  assert.equal(fee.json.fee.totalMinor, 300001);
  assert.deepEqual(fee.json.fee.installments.map((i: any) => i.amountMinor), [100001, 100000, 100000]);
  const pay = await req('POST', `/api/fees/${agreementId}/payments`, { amountMinor: 150000 }, tokenA);
  assert.equal(pay.status, 201);
  assert.ok(pay.json.payment.receipt_code.startsWith('RCPT-'));
  assert.ok(pay.json.qr.startsWith('data:image/png'));
  assert.equal(pay.json.fee.paidMinor, 150000);
  assert.equal(pay.json.fee.balanceMinor, 150001);
  assert.deepEqual(pay.json.fee.installments.map((i: any) => i.status), ['paid', 'partial', 'due']);
  const receipt = await req('GET', `/api/receipts/${pay.json.payment.receipt_code}`, undefined, tokenA);
  assert.equal(receipt.json.payment.client_name, 'فاطمة إبراهيم');
  // awarded amount -> success fee added
  const updated = await req('PUT', `/api/fees/${agreementId}`, { awardedMinor: 1000000 }, tokenA);
  assert.equal(updated.json.fee.successFeeMinor, 100000);
  assert.equal(updated.json.fee.totalMinor, 400001);
});

test('client portal: own data only, generic 404 for wrong slug/code/phone', async () => {
  const ok = await req('POST', '/api/portal/amana', { phone: '0599111222', code: clientCode });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.cases.length, 1);
  assert.equal(ok.json.balanceMinor, 250001); // 400001 - 150000
  assert.ok(!JSON.stringify(ok.json).includes('سرية')); // confidential notes never leak
  const wrongCode = await req('POST', '/api/portal/amana', { phone: '0599111222', code: 'CL-XXXXXX' });
  const wrongPhone = await req('POST', '/api/portal/amana', { phone: '0599000000', code: clientCode });
  const wrongSlug = await req('POST', '/api/portal/no-such-firm', { phone: '0599111222', code: clientCode });
  for (const r of [wrongCode, wrongPhone, wrongSlug]) {
    assert.equal(r.status, 404);
    assert.equal(r.json.error, wrongCode.json.error); // identical generic error
  }
});

test('reports: CSV BOM, anonymized stats contain no client names', async () => {
  const cases = await req('GET', '/api/reports/cases.csv', undefined, tokenA);
  assert.deepEqual([...cases.buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // UTF-8 BOM bytes
  assert.ok(cases.text.includes('فاطمة إبراهيم'));
  const stats = await req('GET', '/api/reports/stats.csv', undefined, tokenA);
  assert.deepEqual([...stats.buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.ok(!stats.text.includes('فاطمة'));
  assert.ok(!stats.text.includes('مطالبة تعويض'));
  const collections = await req('GET', '/api/reports/collections.csv', undefined, tokenA);
  assert.ok(collections.text.includes('250001') || collections.text.includes('400001'));
});

test('dashboard + audit reflect activity', async () => {
  const dash = await req('GET', '/api/dashboard', undefined, tokenA);
  assert.equal(dash.json.totalCases, 1);
  assert.equal(dash.json.casesByStage.judgment, 1);
  const auditLog = await req('GET', '/api/audit', undefined, tokenA);
  const actions = auditLog.json.audit.map((a: any) => a.action);
  for (const expected of ['case.create', 'hearing.create', 'case.judgment', 'payment.create', 'invoice.create']) {
    assert.ok(actions.includes(expected), expected);
  }
});

test('settings: weekend/holidays/presets persist and affect calc', async () => {
  const updated = await req('PUT', '/api/me', {
    weekendDays: [0, 6], holidays: ['2026-01-05'], appealPresets: [10, 20],
  }, tokenA);
  assert.deepEqual(updated.json.firm.weekendDays, [0, 6]);
  assert.deepEqual(updated.json.firm.appealPresets, [10, 20]);
  // Sat/Sun weekend: Fri 2026-01-02 +1 court day = Mon 01-05 is holiday -> Tue 01-06
  const calc = await req('POST', '/api/deadline/calc', { from: '2026-01-02', days: 1, mode: 'court' }, tokenA);
  assert.equal(calc.json.deadline, '2026-01-06');
});
