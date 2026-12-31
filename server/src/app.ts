import express from 'express';
import type { Response } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import QRCode from 'qrcode';
import type { Db } from './db.js';
import { audit, caseEvent, notify } from './db.js';
import { hashPassword, randomCode, requireAuth, signToken, verifyPassword } from './auth.js';
import type { AuthedRequest } from './auth.js';
import {
  CASE_TYPES, CASE_TYPE_AR, DOCUMENT_TEMPLATES, STAGES, STAGE_AR,
  allocatePayments, appealDeadline, arrearsAging, avgDaysToCloseByType,
  billableAmountMinor, caseAgeDays, checklistCompleteness, computeDeadline,
  feeTotalMinor, findConflicts, fmtTime, invoiceTotals, isValidDate,
  limitationStatus, maskId, normalizeArabic, normalizePhone, outcomeCounts,
  roundMinutes, slugify, splitInstallments, stageDurations, stageFunnel,
  suggestSlots, toCsv, todayIso, urgencyBand,
} from './domain.js';
import type { DeadlineConfig, FeeKind } from './domain.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const num = (v: unknown, d = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);

interface FirmRow extends Row {
  id: number; name: string; email: string; slug: string; city: string; currency: string;
  weekend_days: string; holidays_json: string; appeal_presets_json: string;
}
function firmConfig(firm: FirmRow): DeadlineConfig & { appealPresets: number[] } {
  let weekend = [5, 6]; let holidays: string[] = []; let appealPresets = [15, 30, 60];
  try { weekend = JSON.parse(firm.weekend_days) as number[]; } catch { /* keep default */ }
  try { holidays = JSON.parse(firm.holidays_json) as string[]; } catch { /* keep default */ }
  try { appealPresets = JSON.parse(firm.appeal_presets_json) as number[]; } catch { /* keep default */ }
  return { weekend, holidays, rollForward: true, appealPresets };
}
function publicFirm(firm: FirmRow): Row {
  const cfg = firmConfig(firm);
  return {
    id: firm.id, name: firm.name, email: firm.email, slug: firm.slug, city: firm.city,
    currency: firm.currency, weekendDays: cfg.weekend, holidays: cfg.holidays,
    appealPresets: cfg.appealPresets,
  };
}

export function createApp(db: Db): express.Express {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  const auth = requireAuth(db);

  const getFirm = (id: number): FirmRow =>
    db.prepare('SELECT * FROM users WHERE id=?').get(id) as unknown as FirmRow;
  const own = (table: string, id: number, firmId: number): Row | undefined =>
    db.prepare(`SELECT * FROM ${table} WHERE id=? AND firm_id=?`).get(id, firmId) as Row | undefined;

  app.get('/api/health', (_req, res) => { res.json({ ok: true, app: 'qanun', version: '0.1.0' }); });

  // ---------- auth / firm ----------
  app.post('/api/auth/register', (req, res) => {
    const { firmName, name, email, password, slug, city, currency } = req.body ?? {};
    const firmTitle = str(firmName || name).trim();
    if (!firmTitle || !str(email).includes('@') || str(password).length < 6) {
      res.status(400).json({ error: 'أدخل اسم المكتب وبريدًا صحيحًا وكلمة مرور من 6 أحرف على الأقل' }); return;
    }
    const finalSlug = slugify(str(slug) || str(email).split('@')[0]);
    const clash = db.prepare('SELECT id FROM users WHERE email=? OR slug=?')
      .get(str(email).toLowerCase(), finalSlug);
    if (clash) { res.status(409).json({ error: 'البريد أو رابط المكتب مستخدم مسبقًا' }); return; }
    const info = db.prepare(
      'INSERT INTO users (name,email,password_hash,slug,city,currency) VALUES (?,?,?,?,?,?)',
    ).run(firmTitle, str(email).toLowerCase(), hashPassword(str(password)), finalSlug,
      str(city), str(currency, 'ILS') || 'ILS');
    const id = Number(info.lastInsertRowid);
    audit(db, id, 'register', firmTitle);
    res.status(201).json({ token: signToken(id), firm: publicFirm(getFirm(id)) });
  });
  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body ?? {};
    const row = db.prepare('SELECT * FROM users WHERE email=?')
      .get(str(email).toLowerCase()) as unknown as (FirmRow & { password_hash: string }) | undefined;
    if (!row || !verifyPassword(str(password), row.password_hash)) {
      res.status(401).json({ error: 'بيانات الدخول غير صحيحة' }); return;
    }
    res.json({ token: signToken(row.id), firm: publicFirm(row) });
  });
  app.get('/api/me', auth, (req: AuthedRequest, res) => {
    res.json({ firm: publicFirm(getFirm(req.firmId!)) });
  });
  app.put('/api/me', auth, (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    const firm = getFirm(req.firmId!);
    const weekend = Array.isArray(b.weekendDays)
      ? (b.weekendDays as unknown[]).map((d) => num(d)).filter((d) => d >= 0 && d <= 6) : null;
    const holidays = Array.isArray(b.holidays)
      ? (b.holidays as unknown[]).map((h) => str(h)).filter(isValidDate) : null;
    const presets = Array.isArray(b.appealPresets)
      ? (b.appealPresets as unknown[]).map((p) => num(p)).filter((p) => p > 0 && p <= 365) : null;
    db.prepare(`UPDATE users SET name=?, city=?, currency=?, weekend_days=?, holidays_json=?, appeal_presets_json=? WHERE id=?`)
      .run(str(b.name, firm.name) || firm.name, str(b.city, firm.city),
        str(b.currency, firm.currency) || firm.currency,
        weekend ? JSON.stringify(weekend) : firm.weekend_days,
        holidays ? JSON.stringify(holidays) : firm.holidays_json,
        presets && presets.length ? JSON.stringify(presets) : firm.appeal_presets_json,
        req.firmId!);
    audit(db, req.firmId!, 'settings.update');
    res.json({ firm: publicFirm(getFirm(req.firmId!)) });
  });

  // ---------- deadline calculator ----------
  app.post('/api/deadline/calc', auth, (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    if (!isValidDate(b.from) || num(b.days) <= 0) {
      res.status(400).json({ error: 'أدخل تاريخ بداية صحيحًا وعدد أيام موجبًا' }); return;
    }
    const cfg = firmConfig(getFirm(req.firmId!));
    if (Array.isArray(b.weekendDays)) cfg.weekend = (b.weekendDays as unknown[]).map((d) => num(d));
    if (Array.isArray(b.holidays)) cfg.holidays = (b.holidays as unknown[]).map((h) => str(h)).filter(isValidDate);
    if (typeof b.rollForward === 'boolean') cfg.rollForward = b.rollForward;
    const mode = b.mode === 'court' ? 'court' : 'calendar';
    const result = computeDeadline(b.from, Math.floor(num(b.days)), mode, cfg);
    res.json({ ...result, ...urgencyBand(result.deadline, todayIso()) });
  });

  // ---------- lawyers ----------
  app.get('/api/lawyers', auth, (req: AuthedRequest, res) => {
    const rows = db.prepare(`SELECT l.*,
      (SELECT COUNT(*) FROM cases c WHERE c.lawyer_id=l.id AND c.stage<>'closed') AS open_cases,
      (SELECT COUNT(*) FROM hearings h WHERE h.lawyer_id=l.id AND h.status='scheduled' AND h.date>=date('now')) AS upcoming_hearings
      FROM lawyers l WHERE l.firm_id=? ORDER BY l.active DESC, l.name`).all(req.firmId!);
    res.json({ lawyers: rows });
  });
  app.post('/api/lawyers', auth, (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    if (!str(b.name).trim()) { res.status(400).json({ error: 'اسم المحامي مطلوب' }); return; }
    const info = db.prepare(`INSERT INTO lawyers (firm_id,name,specialty,bar_number,hourly_rate_minor,color,phone)
      VALUES (?,?,?,?,?,?,?)`).run(req.firmId!, str(b.name).trim(), str(b.specialty), str(b.barNumber),
      Math.max(0, Math.floor(num(b.hourlyRateMinor))), str(b.color, '#c9a227') || '#c9a227', str(b.phone));
    audit(db, req.firmId!, 'lawyer.create', str(b.name));
    res.status(201).json({ lawyer: own('lawyers', Number(info.lastInsertRowid), req.firmId!) });
  });
  app.put('/api/lawyers/:id', auth, (req: AuthedRequest, res) => {
    const row = own('lawyers', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'المحامي غير موجود' }); return; }
    const b = req.body ?? {};
    db.prepare(`UPDATE lawyers SET name=?,specialty=?,bar_number=?,hourly_rate_minor=?,color=?,phone=?,active=? WHERE id=? AND firm_id=?`)
      .run(str(b.name, str(row.name)) || str(row.name), str(b.specialty, str(row.specialty)),
        str(b.barNumber, str(row.bar_number)), Math.max(0, Math.floor(num(b.hourlyRateMinor, num(row.hourly_rate_minor)))),
        str(b.color, str(row.color)), str(b.phone, str(row.phone)),
        b.active === undefined ? num(row.active) : (b.active ? 1 : 0), row.id, req.firmId!);
    res.json({ lawyer: own('lawyers', num(row.id), req.firmId!) });
  });
  app.delete('/api/lawyers/:id', auth, (req: AuthedRequest, res) => {
    const row = own('lawyers', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'المحامي غير موجود' }); return; }
    const used = db.prepare('SELECT COUNT(*) AS n FROM cases WHERE lawyer_id=?').get(row.id) as { n: number };
    if (used.n > 0) { // keep history: deactivate instead of deleting
      db.prepare('UPDATE lawyers SET active=0 WHERE id=?').run(row.id);
      res.json({ ok: true, deactivated: true }); return;
    }
    db.prepare('DELETE FROM lawyers WHERE id=? AND firm_id=?').run(row.id, req.firmId!);
    res.json({ ok: true });
  });

  // ---------- clients ----------
  app.get('/api/clients', auth, (req: AuthedRequest, res) => {
    const q = normalizeArabic(str(req.query.q));
    const rows = db.prepare(`SELECT c.*,
      (SELECT COUNT(*) FROM cases k WHERE k.client_id=c.id) AS cases_count,
      (SELECT COUNT(*) FROM cases k WHERE k.client_id=c.id AND k.stage<>'closed') AS open_cases
      FROM clients c WHERE c.firm_id=? ORDER BY c.name`).all(req.firmId!) as unknown as Row[];
    const filtered = q
      ? rows.filter((r) => { const digits = q.replace(/\D/g, ''); return str(r.name_norm).includes(q) || (digits.length >= 3 && str(r.phone_norm).includes(digits)); })
      : rows;
    res.json({ clients: filtered });
  });
  app.post('/api/clients', auth, (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    if (!str(b.name).trim()) { res.status(400).json({ error: 'اسم الموكل مطلوب' }); return; }
    let code = randomCode('CL', 6);
    while (db.prepare('SELECT id FROM clients WHERE firm_id=? AND code=?').get(req.firmId!, code)) {
      code = randomCode('CL', 6);
    }
    const info = db.prepare(`INSERT INTO clients (firm_id,kind,name,name_norm,phone,phone_norm,email,id_last4,code,address,notes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(req.firmId!, b.kind === 'company' ? 'company' : 'individual',
      str(b.name).trim(), normalizeArabic(str(b.name)), str(b.phone), normalizePhone(str(b.phone)),
      str(b.email), maskId(str(b.nationalId || b.idLast4)), code, str(b.address), str(b.notes));
    audit(db, req.firmId!, 'client.create', str(b.name));
    res.status(201).json({ client: own('clients', Number(info.lastInsertRowid), req.firmId!) });
  });
  app.get('/api/clients/:id', auth, (req: AuthedRequest, res) => {
    const client = own('clients', num(req.params.id), req.firmId!);
    if (!client) { res.status(404).json({ error: 'الموكل غير موجود' }); return; }
    const cases = db.prepare(`SELECT k.*, l.name AS lawyer_name FROM cases k
      LEFT JOIN lawyers l ON l.id=k.lawyer_id WHERE k.client_id=? AND k.firm_id=? ORDER BY k.opened_date DESC`)
      .all(client.id, req.firmId!);
    const fees = feeSummaries(db, req.firmId!, undefined, num(client.id));
    res.json({ client, cases, fees });
  });
  app.put('/api/clients/:id', auth, (req: AuthedRequest, res) => {
    const row = own('clients', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'الموكل غير موجود' }); return; }
    const b = req.body ?? {};
    const name = str(b.name, str(row.name)) || str(row.name);
    const phone = str(b.phone, str(row.phone));
    db.prepare(`UPDATE clients SET kind=?,name=?,name_norm=?,phone=?,phone_norm=?,email=?,id_last4=?,address=?,notes=?
      WHERE id=? AND firm_id=?`).run(
      b.kind === 'company' || b.kind === 'individual' ? b.kind : str(row.kind),
      name, normalizeArabic(name), phone, normalizePhone(phone),
      str(b.email, str(row.email)),
      b.nationalId !== undefined || b.idLast4 !== undefined ? maskId(str(b.nationalId || b.idLast4)) : str(row.id_last4),
      str(b.address, str(row.address)), str(b.notes, str(row.notes)), row.id, req.firmId!);
    res.json({ client: own('clients', num(row.id), req.firmId!) });
  });
  app.delete('/api/clients/:id', auth, (req: AuthedRequest, res) => {
    const row = own('clients', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'الموكل غير موجود' }); return; }
    const used = db.prepare('SELECT COUNT(*) AS n FROM cases WHERE client_id=?').get(row.id) as { n: number };
    if (used.n > 0) { res.status(409).json({ error: 'لا يمكن حذف موكل لديه قضايا — أغلق قضاياه أولًا' }); return; }
    db.prepare('DELETE FROM clients WHERE id=? AND firm_id=?').run(row.id, req.firmId!);
    audit(db, req.firmId!, 'client.delete', str(row.name));
    res.json({ ok: true });
  });

  // ---------- cases ----------
  const caseSelect = `SELECT k.*, c.name AS client_name, c.phone AS client_phone,
    l.name AS lawyer_name, l.color AS lawyer_color FROM cases k
    JOIN clients c ON c.id=k.client_id LEFT JOIN lawyers l ON l.id=k.lawyer_id`;
  function decorateCase(row: Row): Row {
    const today = todayIso();
    return {
      ...row,
      age_days: caseAgeDays({
        type: str(row.type), stage: str(row.stage), openedDate: str(row.opened_date),
        closedDate: (row.closed_date as string) || null, outcome: (row.outcome as string) || null,
      }, today),
      limitation: row.limitation_date ? limitationStatus(str(row.limitation_date), today) : null,
    };
  }
  app.get('/api/cases', auth, (req: AuthedRequest, res) => {
    const rows = db.prepare(`${caseSelect} WHERE k.firm_id=? ORDER BY k.opened_date DESC`)
      .all(req.firmId!) as unknown as Row[];
    const q = normalizeArabic(str(req.query.q));
    const filtered = rows.filter((r) =>
      (!req.query.stage || r.stage === req.query.stage) &&
      (!req.query.type || r.type === req.query.type) &&
      (!req.query.lawyerId || num(r.lawyer_id) === num(req.query.lawyerId)) &&
      (!q || normalizeArabic(`${str(r.title)} ${str(r.client_name)} ${str(r.number)} ${str(r.opponent)}`).includes(q)));
    res.json({ cases: filtered.map(decorateCase) });
  });
  app.post('/api/cases', auth, (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    const client = own('clients', num(b.clientId), req.firmId!);
    if (!client) { res.status(400).json({ error: 'اختر موكلًا صحيحًا' }); return; }
    if (!str(b.title).trim()) { res.status(400).json({ error: 'عنوان القضية مطلوب' }); return; }
    const type = (CASE_TYPES as readonly string[]).includes(str(b.type)) ? str(b.type) : 'civil';
    const stage = (STAGES as readonly string[]).includes(str(b.stage)) ? str(b.stage) : 'intake';
    const opened = isValidDate(b.openedDate) ? b.openedDate : todayIso();
    const lawyerId = b.lawyerId ? num(b.lawyerId) : null;
    if (lawyerId && !own('lawyers', lawyerId, req.firmId!)) {
      res.status(400).json({ error: 'المحامي المختار غير موجود' }); return;
    }
    const info = db.prepare(`INSERT INTO cases (firm_id,client_id,lawyer_id,number,title,type,court,opponent,stage,
      claim_amount_minor,opened_date,limitation_date,confidential_notes,notes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(req.firmId!, client.id, lawyerId, str(b.number),
      str(b.title).trim(), type, str(b.court), str(b.opponent), stage,
      Math.max(0, Math.floor(num(b.claimAmountMinor))), opened,
      isValidDate(b.limitationDate) ? b.limitationDate : null,
      str(b.confidentialNotes), str(b.notes));
    const caseId = Number(info.lastInsertRowid);
    for (const doc of DOCUMENT_TEMPLATES[type]) {
      db.prepare('INSERT INTO documents (firm_id,case_id,name,required) VALUES (?,?,?,?)')
        .run(req.firmId!, caseId, doc.name, doc.required ? 1 : 0);
    }
    caseEvent(db, req.firmId!, caseId, 'stage', `فتح القضية — ${STAGE_AR[stage]}`, opened, '', stage);
    audit(db, req.firmId!, 'case.create', str(b.title));
    res.status(201).json({ case: decorateCase(own('cases', caseId, req.firmId!)!) });
  });
  app.get('/api/cases/:id', auth, (req: AuthedRequest, res) => {
    const row = db.prepare(`${caseSelect} WHERE k.id=? AND k.firm_id=?`)
      .get(num(req.params.id), req.firmId!) as unknown as Row | undefined;
    if (!row) { res.status(404).json({ error: 'القضية غير موجودة' }); return; }
    const id = num(row.id);
    const hearings = db.prepare(`SELECT h.*, l.name AS lawyer_name FROM hearings h
      JOIN lawyers l ON l.id=h.lawyer_id WHERE h.case_id=? AND h.firm_id=? ORDER BY h.date, h.start_min`)
      .all(id, req.firmId!);
    const tasks = db.prepare('SELECT * FROM tasks WHERE case_id=? AND firm_id=? ORDER BY due_date')
      .all(id, req.firmId!) as unknown as Row[];
    const documents = db.prepare('SELECT * FROM documents WHERE case_id=? AND firm_id=? ORDER BY required DESC, id')
      .all(id, req.firmId!) as unknown as Row[];
    const timeEntries = db.prepare(`SELECT t.*, l.name AS lawyer_name, l.hourly_rate_minor FROM time_entries t
      JOIN lawyers l ON l.id=t.lawyer_id WHERE t.case_id=? AND t.firm_id=? ORDER BY t.date DESC`)
      .all(id, req.firmId!) as unknown as Row[];
    const events = db.prepare('SELECT * FROM case_events WHERE case_id=? AND firm_id=? ORDER BY event_date DESC, id DESC')
      .all(id, req.firmId!);
    const stageEvents = (db.prepare(`SELECT stage, event_date AS date FROM case_events
      WHERE case_id=? AND kind='stage' AND stage<>'' ORDER BY event_date, id`).all(id) as unknown as { stage: string; date: string }[]);
    const unbilled = timeEntries.filter((t) => num(t.billable) === 1 && !t.invoice_id);
    res.json({
      case: decorateCase(row), hearings,
      tasks: tasks.map((t) => ({ ...t, ...urgencyBand(str(t.due_date), todayIso()) })),
      documents,
      checklist: checklistCompleteness(documents.map((d) => ({
        name: str(d.name), required: num(d.required) === 1, done: num(d.done) === 1,
      }))),
      timeEntries: timeEntries.map((t) => ({
        ...t, billed_minutes: roundMinutes(num(t.minutes)),
        amount_minor: num(t.billable) ? billableAmountMinor(num(t.minutes), num(t.hourly_rate_minor)) : 0,
      })),
      unbilledTotals: invoiceTotals(unbilled.map((t) => ({
        minutes: num(t.minutes), hourlyRateMinor: num(t.hourly_rate_minor), billable: true,
      }))),
      invoices: db.prepare('SELECT * FROM invoices WHERE case_id=? AND firm_id=? ORDER BY id DESC').all(id, req.firmId!),
      fees: feeSummaries(db, req.firmId!, id),
      events, stageDurations: stageDurations(stageEvents, todayIso()),
    });
  });
  app.put('/api/cases/:id', auth, (req: AuthedRequest, res) => {
    const row = own('cases', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'القضية غير موجودة' }); return; }
    const b = req.body ?? {};
    const stage = (STAGES as readonly string[]).includes(str(b.stage)) ? str(b.stage) : str(row.stage);
    const type = (CASE_TYPES as readonly string[]).includes(str(b.type)) ? str(b.type) : str(row.type);
    const outcome = ['won', 'lost', 'settled'].includes(str(b.outcome)) ? str(b.outcome)
      : b.outcome === null ? null : (row.outcome as string | null);
    const closedDate = stage === 'closed'
      ? (isValidDate(b.closedDate) ? b.closedDate : (row.closed_date as string) || todayIso())
      : null;
    db.prepare(`UPDATE cases SET lawyer_id=?,number=?,title=?,type=?,court=?,opponent=?,stage=?,
      claim_amount_minor=?,opened_date=?,closed_date=?,judgment_date=?,outcome=?,limitation_date=?,
      confidential_notes=?,notes=? WHERE id=? AND firm_id=?`).run(
      b.lawyerId === undefined ? row.lawyer_id : (b.lawyerId ? num(b.lawyerId) : null),
      str(b.number, str(row.number)), str(b.title, str(row.title)) || str(row.title), type,
      str(b.court, str(row.court)), str(b.opponent, str(row.opponent)), stage,
      Math.max(0, Math.floor(num(b.claimAmountMinor, num(row.claim_amount_minor)))),
      isValidDate(b.openedDate) ? b.openedDate : str(row.opened_date), closedDate,
      b.judgmentDate === undefined ? row.judgment_date : (isValidDate(b.judgmentDate) ? b.judgmentDate : null),
      outcome,
      b.limitationDate === undefined ? row.limitation_date : (isValidDate(b.limitationDate) ? b.limitationDate : null),
      str(b.confidentialNotes, str(row.confidential_notes)), str(b.notes, str(row.notes)),
      row.id, req.firmId!);
    if (stage !== str(row.stage)) {
      caseEvent(db, req.firmId!, num(row.id), 'stage', `انتقلت إلى: ${STAGE_AR[stage]}`, todayIso(), '', stage);
      audit(db, req.firmId!, 'case.stage', `${str(row.title)} → ${STAGE_AR[stage]}`);
    }
    res.json({ case: decorateCase(own('cases', num(row.id), req.firmId!)!) });
  });
  app.delete('/api/cases/:id', auth, (req: AuthedRequest, res) => {
    const row = own('cases', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'القضية غير موجودة' }); return; }
    db.exec('BEGIN');
    try {
      for (const t of ['payments', 'installments', 'fee_agreements', 'time_entries', 'invoices',
        'documents', 'tasks', 'hearings', 'case_events']) {
        db.prepare(`DELETE FROM ${t} WHERE case_id=? AND firm_id=?`).run(row.id, req.firmId!);
      }
      db.prepare('DELETE FROM cases WHERE id=? AND firm_id=?').run(row.id, req.firmId!);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(db, req.firmId!, 'case.delete', str(row.title));
    res.json({ ok: true });
  });
  /** Record a judgment and auto-create the appeal deadline via the calculator. */
  app.post('/api/cases/:id/judgment', auth, (req: AuthedRequest, res) => {
    const row = own('cases', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'القضية غير موجودة' }); return; }
    const b = req.body ?? {};
    const judgmentDate = isValidDate(b.judgmentDate) ? b.judgmentDate : todayIso();
    const cfg = firmConfig(getFirm(req.firmId!));
    const appealDays = Math.max(1, Math.floor(num(b.appealDays, cfg.appealPresets[1] ?? 30)));
    const mode = b.mode === 'court' ? 'court' : 'calendar';
    const result = appealDeadline(judgmentDate, appealDays, mode, cfg);
    const outcome = ['won', 'lost', 'settled'].includes(str(b.outcome)) ? str(b.outcome) : (row.outcome as string | null);
    db.prepare('UPDATE cases SET judgment_date=?, stage=?, outcome=? WHERE id=? AND firm_id=?')
      .run(judgmentDate, 'judgment', outcome, row.id, req.firmId!);
    caseEvent(db, req.firmId!, num(row.id), 'stage', 'صدور الحكم', judgmentDate,
      `مهلة الاستئناف ${appealDays} يومًا (${mode === 'court' ? 'أيام محكمة' : 'أيام تقويمية'})`, 'judgment');
    const info = db.prepare(`INSERT INTO tasks (firm_id,case_id,lawyer_id,title,kind,due_date,priority,source)
      VALUES (?,?,?,?,?,?,?,?)`).run(req.firmId!, row.id, row.lawyer_id,
      `مهلة استئناف — ${str(row.title)} (${appealDays} يومًا من الحكم)`,
      'appeal_deadline', result.deadline, 'high', 'auto');
    notify(db, req.firmId!, '', `مهلة استئناف جديدة لقضية «${str(row.title)}» تنتهي ${result.deadline}`);
    audit(db, req.firmId!, 'case.judgment', `${str(row.title)} — استئناف حتى ${result.deadline}`);
    res.status(201).json({
      deadline: result, ...urgencyBand(result.deadline, todayIso()),
      task: own('tasks', Number(info.lastInsertRowid), req.firmId!),
      disclaimer: 'حساب استرشادي وفق إعدادات مكتبك — تحقق من المهلة رسميًا وفق القانون المعمول به.',
    });
  });

  // ---------- hearings ----------
  function hearingConflictCheck(firmId: number, candidate: {
    id?: number; lawyerId: number; courtroom: string; date: string; startMin: number; durationMin: number;
  }) {
    const existing = (db.prepare(`SELECT id, lawyer_id, courtroom, date, start_min, duration_min
      FROM hearings WHERE firm_id=? AND status='scheduled' AND date BETWEEN date(?, '-1 day') AND date(?, '+14 day')`)
      .all(firmId, candidate.date, candidate.date) as unknown as Row[])
      .map((h) => ({
        id: num(h.id), lawyerId: num(h.lawyer_id), courtroom: str(h.courtroom),
        date: str(h.date), startMin: num(h.start_min), durationMin: num(h.duration_min),
      }));
    const conflicts = findConflicts(candidate, existing);
    return { conflicts, existing };
  }
  app.get('/api/hearings', auth, (req: AuthedRequest, res) => {
    const from = isValidDate(req.query.from) ? str(req.query.from) : '0000-01-01';
    const to = isValidDate(req.query.to) ? str(req.query.to) : '9999-12-31';
    const rows = db.prepare(`SELECT h.*, k.title AS case_title, k.number AS case_number,
      c.name AS client_name, l.name AS lawyer_name, l.color AS lawyer_color
      FROM hearings h JOIN cases k ON k.id=h.case_id JOIN clients c ON c.id=k.client_id
      JOIN lawyers l ON l.id=h.lawyer_id
      WHERE h.firm_id=? AND h.date BETWEEN ? AND ? ORDER BY h.date, h.start_min`)
      .all(req.firmId!, from, to);
    res.json({ hearings: rows });
  });
  app.post('/api/hearings', auth, (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    const kase = own('cases', num(b.caseId), req.firmId!);
    const lawyer = own('lawyers', num(b.lawyerId || (kase ? kase.lawyer_id : 0)), req.firmId!);
    if (!kase || !lawyer) { res.status(400).json({ error: 'اختر قضية ومحاميًا صحيحين' }); return; }
    if (!isValidDate(b.date)) { res.status(400).json({ error: 'تاريخ الجلسة مطلوب' }); return; }
    const candidate = {
      lawyerId: num(lawyer.id), courtroom: str(b.courtroom), date: str(b.date),
      startMin: Math.max(0, Math.min(1439, Math.floor(num(b.startMin, 540)))),
      durationMin: Math.max(15, Math.floor(num(b.durationMin, 60))),
    };
    const { conflicts, existing } = hearingConflictCheck(req.firmId!, candidate);
    if (conflicts.length && !b.force) {
      const cfg = firmConfig(getFirm(req.firmId!));
      res.status(409).json({
        error: conflicts[0].reason === 'lawyer'
          ? `تعارض: المحامي ${str(lawyer.name)} لديه جلسة متداخلة في هذا الوقت`
          : `تعارض: القاعة «${candidate.courtroom}» مشغولة في هذا الوقت`,
        conflicts: conflicts.map((c) => ({
          reason: c.reason, date: c.hearing.date,
          start: fmtTime(c.hearing.startMin), durationMin: c.hearing.durationMin,
        })),
        suggestions: suggestSlots(candidate, existing, 4, cfg)
          .map((s) => ({ ...s, start: fmtTime(s.startMin) })),
      });
      return;
    }
    const info = db.prepare(`INSERT INTO hearings (firm_id,case_id,lawyer_id,date,start_min,duration_min,courtroom,purpose)
      VALUES (?,?,?,?,?,?,?,?)`).run(req.firmId!, kase.id, lawyer.id, candidate.date,
      candidate.startMin, candidate.durationMin, candidate.courtroom, str(b.purpose));
    caseEvent(db, req.firmId!, num(kase.id), 'hearing',
      `جلسة ${candidate.date} ${fmtTime(candidate.startMin)}`, candidate.date, str(b.purpose));
    audit(db, req.firmId!, 'hearing.create', `${str(kase.title)} ${candidate.date}`);
    res.status(201).json({ hearing: own('hearings', Number(info.lastInsertRowid), req.firmId!) });
  });
  app.put('/api/hearings/:id', auth, (req: AuthedRequest, res) => {
    const row = own('hearings', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'الجلسة غير موجودة' }); return; }
    const b = req.body ?? {};
    const candidate = {
      id: num(row.id), lawyerId: num(b.lawyerId, num(row.lawyer_id)),
      courtroom: str(b.courtroom, str(row.courtroom)),
      date: isValidDate(b.date) ? str(b.date) : str(row.date),
      startMin: Math.max(0, Math.min(1439, Math.floor(num(b.startMin, num(row.start_min))))),
      durationMin: Math.max(15, Math.floor(num(b.durationMin, num(row.duration_min)))),
    };
    const { conflicts, existing } = hearingConflictCheck(req.firmId!, candidate);
    if (conflicts.length && !b.force && str(row.status) === 'scheduled') {
      res.status(409).json({
        error: 'تعارض مع جلسة أخرى في هذا الوقت',
        suggestions: suggestSlots(candidate, existing, 4, firmConfig(getFirm(req.firmId!)))
          .map((s) => ({ ...s, start: fmtTime(s.startMin) })),
      });
      return;
    }
    db.prepare(`UPDATE hearings SET lawyer_id=?,date=?,start_min=?,duration_min=?,courtroom=?,purpose=?,status=?
      WHERE id=? AND firm_id=?`).run(candidate.lawyerId, candidate.date, candidate.startMin,
      candidate.durationMin, candidate.courtroom, str(b.purpose, str(row.purpose)),
      ['scheduled', 'done', 'cancelled'].includes(str(b.status)) ? str(b.status) : str(row.status),
      row.id, req.firmId!);
    res.json({ hearing: own('hearings', num(row.id), req.firmId!) });
  });
  app.delete('/api/hearings/:id', auth, (req: AuthedRequest, res) => {
    const row = own('hearings', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'الجلسة غير موجودة' }); return; }
    db.prepare('DELETE FROM hearings WHERE id=? AND firm_id=?').run(row.id, req.firmId!);
    res.json({ ok: true });
  });
  app.post('/api/hearings/:id/outcome', auth, (req: AuthedRequest, res) => {
    const row = own('hearings', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'الجلسة غير موجودة' }); return; }
    const b = req.body ?? {};
    const outcome = str(b.outcome, 'adjourned');
    db.prepare(`UPDATE hearings SET status='done', outcome=?, outcome_notes=? WHERE id=? AND firm_id=?`)
      .run(outcome, str(b.notes), row.id, req.firmId!);
    const outcomeAr: Record<string, string> = {
      adjourned: 'تأجيل', judgment: 'حكم', settlement: 'تسوية', dismissed: 'شطب/رد', other: 'أخرى',
    };
    caseEvent(db, req.firmId!, num(row.case_id), 'hearing',
      `نتيجة جلسة ${str(row.date)}: ${outcomeAr[outcome] || outcome}`, str(row.date), str(b.notes));
    audit(db, req.firmId!, 'hearing.outcome', outcome);
    let nextHearing: Row | null = null;
    if (isValidDate(b.nextDate)) {
      const candidate = {
        lawyerId: num(row.lawyer_id), courtroom: str(b.nextCourtroom, str(row.courtroom)),
        date: str(b.nextDate),
        startMin: Math.max(0, Math.min(1439, Math.floor(num(b.nextStartMin, num(row.start_min))))),
        durationMin: Math.max(15, Math.floor(num(b.nextDurationMin, num(row.duration_min)))),
      };
      const { conflicts, existing } = hearingConflictCheck(req.firmId!, candidate);
      if (conflicts.length && !b.force) {
        res.status(409).json({
          error: 'سُجّلت نتيجة الجلسة، لكن الجلسة التالية تتعارض مع جلسة أخرى',
          suggestions: suggestSlots(candidate, existing, 4, firmConfig(getFirm(req.firmId!)))
            .map((s) => ({ ...s, start: fmtTime(s.startMin) })),
          hearing: own('hearings', num(row.id), req.firmId!),
        });
        return;
      }
      const info = db.prepare(`INSERT INTO hearings (firm_id,case_id,lawyer_id,date,start_min,duration_min,courtroom,purpose)
        VALUES (?,?,?,?,?,?,?,?)`).run(req.firmId!, row.case_id, candidate.lawyerId, candidate.date,
        candidate.startMin, candidate.durationMin, candidate.courtroom, str(b.nextPurpose));
      nextHearing = own('hearings', Number(info.lastInsertRowid), req.firmId!)!;
      caseEvent(db, req.firmId!, num(row.case_id), 'hearing',
        `جلسة قادمة ${candidate.date} ${fmtTime(candidate.startMin)}`, candidate.date);
    }
    res.json({ hearing: own('hearings', num(row.id), req.firmId!), nextHearing });
  });

  // ---------- tasks / deadlines ----------
  app.get('/api/tasks', auth, (req: AuthedRequest, res) => {
    const rows = db.prepare(`SELECT t.*, k.title AS case_title, l.name AS lawyer_name
      FROM tasks t LEFT JOIN cases k ON k.id=t.case_id LEFT JOIN lawyers l ON l.id=t.lawyer_id
      WHERE t.firm_id=? ORDER BY t.status='done', t.due_date`).all(req.firmId!) as unknown as Row[];
    const today = todayIso();
    const filtered = rows.filter((t) =>
      (!req.query.status || t.status === req.query.status) &&
      (req.query.overdue !== '1' || (t.status !== 'done' && str(t.due_date) < today)));
    res.json({ tasks: filtered.map((t) => ({ ...t, ...urgencyBand(str(t.due_date), today) })) });
  });
  app.post('/api/tasks', auth, (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    if (!str(b.title).trim() || !isValidDate(b.dueDate)) {
      res.status(400).json({ error: 'عنوان المهمة وتاريخ الاستحقاق مطلوبان' }); return;
    }
    const info = db.prepare(`INSERT INTO tasks (firm_id,case_id,lawyer_id,title,kind,due_date,priority)
      VALUES (?,?,?,?,?,?,?)`).run(req.firmId!,
      b.caseId && own('cases', num(b.caseId), req.firmId!) ? num(b.caseId) : null,
      b.lawyerId && own('lawyers', num(b.lawyerId), req.firmId!) ? num(b.lawyerId) : null,
      str(b.title).trim(), ['task', 'deadline', 'appeal_deadline'].includes(str(b.kind)) ? str(b.kind) : 'task',
      str(b.dueDate), ['low', 'normal', 'high'].includes(str(b.priority)) ? str(b.priority) : 'normal');
    res.status(201).json({ task: own('tasks', Number(info.lastInsertRowid), req.firmId!) });
  });
  app.patch('/api/tasks/:id', auth, (req: AuthedRequest, res) => {
    const row = own('tasks', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'المهمة غير موجودة' }); return; }
    const b = req.body ?? {};
    const status = ['open', 'done', 'snoozed'].includes(str(b.status)) ? str(b.status) : str(row.status);
    db.prepare(`UPDATE tasks SET status=?, snoozed_until=?, completed_at=?,
      title=?, due_date=?, priority=? WHERE id=? AND firm_id=?`).run(
      status,
      status === 'snoozed' ? (isValidDate(b.snoozedUntil) ? b.snoozedUntil : str(row.due_date)) : null,
      status === 'done' ? new Date().toISOString() : null,
      str(b.title, str(row.title)) || str(row.title),
      isValidDate(b.dueDate) ? str(b.dueDate) : str(row.due_date),
      ['low', 'normal', 'high'].includes(str(b.priority)) ? str(b.priority) : str(row.priority),
      row.id, req.firmId!);
    if (status === 'done' && str(row.status) !== 'done') {
      audit(db, req.firmId!, 'task.complete', str(row.title));
    }
    res.json({ task: own('tasks', num(row.id), req.firmId!) });
  });
  app.delete('/api/tasks/:id', auth, (req: AuthedRequest, res) => {
    const row = own('tasks', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'المهمة غير موجودة' }); return; }
    db.prepare('DELETE FROM tasks WHERE id=? AND firm_id=?').run(row.id, req.firmId!);
    res.json({ ok: true });
  });

  // ---------- documents ----------
  app.post('/api/cases/:id/documents', auth, (req: AuthedRequest, res) => {
    const kase = own('cases', num(req.params.id), req.firmId!);
    if (!kase) { res.status(404).json({ error: 'القضية غير موجودة' }); return; }
    const b = req.body ?? {};
    if (!str(b.name).trim()) { res.status(400).json({ error: 'اسم المستند مطلوب' }); return; }
    const info = db.prepare('INSERT INTO documents (firm_id,case_id,name,required,done,notes) VALUES (?,?,?,?,?,?)')
      .run(req.firmId!, kase.id, str(b.name).trim(), b.required ? 1 : 0, b.done ? 1 : 0, str(b.notes));
    res.status(201).json({ document: own('documents', Number(info.lastInsertRowid), req.firmId!) });
  });
  app.patch('/api/documents/:id', auth, (req: AuthedRequest, res) => {
    const row = own('documents', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'المستند غير موجود' }); return; }
    const b = req.body ?? {};
    db.prepare('UPDATE documents SET done=?, required=?, notes=?, name=? WHERE id=? AND firm_id=?').run(
      b.done === undefined ? num(row.done) : (b.done ? 1 : 0),
      b.required === undefined ? num(row.required) : (b.required ? 1 : 0),
      str(b.notes, str(row.notes)), str(b.name, str(row.name)) || str(row.name),
      row.id, req.firmId!);
    const docs = db.prepare('SELECT * FROM documents WHERE case_id=? AND firm_id=?')
      .all(row.case_id, req.firmId!) as unknown as Row[];
    res.json({
      document: own('documents', num(row.id), req.firmId!),
      checklist: checklistCompleteness(docs.map((d) => ({
        name: str(d.name), required: num(d.required) === 1, done: num(d.done) === 1,
      }))),
    });
  });
  app.delete('/api/documents/:id', auth, (req: AuthedRequest, res) => {
    const row = own('documents', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'المستند غير موجود' }); return; }
    db.prepare('DELETE FROM documents WHERE id=? AND firm_id=?').run(row.id, req.firmId!);
    res.json({ ok: true });
  });

  // ---------- time tracking & invoices ----------
  app.post('/api/cases/:id/time', auth, (req: AuthedRequest, res) => {
    const kase = own('cases', num(req.params.id), req.firmId!);
    if (!kase) { res.status(404).json({ error: 'القضية غير موجودة' }); return; }
    const b = req.body ?? {};
    const lawyer = own('lawyers', num(b.lawyerId || kase.lawyer_id), req.firmId!);
    if (!lawyer) { res.status(400).json({ error: 'اختر محاميًا صحيحًا' }); return; }
    const minutes = Math.floor(num(b.minutes));
    if (minutes <= 0) { res.status(400).json({ error: 'أدخل عدد دقائق موجبًا' }); return; }
    const info = db.prepare(`INSERT INTO time_entries (firm_id,case_id,lawyer_id,date,minutes,description,billable)
      VALUES (?,?,?,?,?,?,?)`).run(req.firmId!, kase.id, lawyer.id,
      isValidDate(b.date) ? str(b.date) : todayIso(), minutes, str(b.description),
      b.billable === false ? 0 : 1);
    res.status(201).json({
      entry: own('time_entries', Number(info.lastInsertRowid), req.firmId!),
      billedMinutes: roundMinutes(minutes),
      amountMinor: billableAmountMinor(minutes, num(lawyer.hourly_rate_minor)),
    });
  });
  app.delete('/api/time/:id', auth, (req: AuthedRequest, res) => {
    const row = own('time_entries', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'قيد الوقت غير موجود' }); return; }
    if (row.invoice_id) { res.status(409).json({ error: 'قيد مُفوتر — لا يمكن حذفه' }); return; }
    db.prepare('DELETE FROM time_entries WHERE id=? AND firm_id=?').run(row.id, req.firmId!);
    res.json({ ok: true });
  });
  app.post('/api/cases/:id/invoice', auth, (req: AuthedRequest, res) => {
    const kase = own('cases', num(req.params.id), req.firmId!);
    if (!kase) { res.status(404).json({ error: 'القضية غير موجودة' }); return; }
    const entries = db.prepare(`SELECT t.*, l.hourly_rate_minor FROM time_entries t
      JOIN lawyers l ON l.id=t.lawyer_id
      WHERE t.case_id=? AND t.firm_id=? AND t.billable=1 AND t.invoice_id IS NULL`)
      .all(kase.id, req.firmId!) as unknown as Row[];
    if (!entries.length) { res.status(400).json({ error: 'لا وقت قابلًا للفوترة غير مُفوتر في هذه القضية' }); return; }
    const totals = invoiceTotals(entries.map((t) => ({
      minutes: num(t.minutes), hourlyRateMinor: num(t.hourly_rate_minor), billable: true,
    })));
    let code = randomCode('INV', 6);
    while (db.prepare('SELECT id FROM invoices WHERE code=?').get(code)) code = randomCode('INV', 6);
    const info = db.prepare(`INSERT INTO invoices (firm_id,case_id,code,total_minor,billed_minutes,created_date)
      VALUES (?,?,?,?,?,?)`).run(req.firmId!, kase.id, code, totals.totalMinor, totals.billedMinutes, todayIso());
    const invoiceId = Number(info.lastInsertRowid);
    for (const t of entries) {
      db.prepare('UPDATE time_entries SET invoice_id=? WHERE id=?').run(invoiceId, t.id);
    }
    caseEvent(db, req.firmId!, num(kase.id), 'invoice', `فاتورة وقت ${code}`, todayIso(),
      `${totals.billedMinutes} دقيقة مُفوترة`);
    audit(db, req.firmId!, 'invoice.create', code);
    res.status(201).json({ invoice: own('invoices', invoiceId, req.firmId!), totals });
  });

  // ---------- fees ----------
  app.get('/api/fees', auth, (req: AuthedRequest, res) => {
    res.json({ fees: feeSummaries(db, req.firmId!) });
  });
  app.post('/api/cases/:id/fees', auth, (req: AuthedRequest, res) => {
    const kase = own('cases', num(req.params.id), req.firmId!);
    if (!kase) { res.status(404).json({ error: 'القضية غير موجودة' }); return; }
    const b = req.body ?? {};
    const kind: FeeKind = ['fixed', 'hourly', 'fixed_success'].includes(str(b.kind))
      ? (str(b.kind) as FeeKind) : 'fixed';
    const fixedMinor = Math.max(0, Math.floor(num(b.fixedMinor)));
    const info = db.prepare(`INSERT INTO fee_agreements (firm_id,case_id,kind,fixed_minor,hourly_rate_minor,success_pct,awarded_minor,notes)
      VALUES (?,?,?,?,?,?,?,?)`).run(req.firmId!, kase.id, kind, fixedMinor,
      Math.max(0, Math.floor(num(b.hourlyRateMinor))),
      Math.max(0, Math.min(100, num(b.successPct))),
      Math.max(0, Math.floor(num(b.awardedMinor))), str(b.notes));
    const agreementId = Number(info.lastInsertRowid);
    const count = Math.max(1, Math.min(60, Math.floor(num(b.installmentsCount, 1))));
    const firstDue = isValidDate(b.firstDueDate) ? str(b.firstDueDate) : todayIso();
    const schedulable = kind === 'hourly' ? 0 : feeTotalMinor({
      kind, fixedMinor, successPct: num(b.successPct), awardedMinor: num(b.awardedMinor),
    });
    if (schedulable > 0) {
      for (const inst of splitInstallments(schedulable, count, firstDue,
        Math.max(1, Math.floor(num(b.intervalMonths, 1))))) {
        db.prepare(`INSERT INTO installments (firm_id,agreement_id,case_id,seq,due_date,amount_minor)
          VALUES (?,?,?,?,?,?)`).run(req.firmId!, agreementId, kase.id, inst.seq, inst.dueDate, inst.amountMinor);
      }
    }
    caseEvent(db, req.firmId!, num(kase.id), 'fee', 'اتفاقية أتعاب جديدة', todayIso(),
      kind === 'fixed' ? 'مبلغ مقطوع' : kind === 'hourly' ? 'بالساعة' : 'مقطوع + نسبة نجاح');
    audit(db, req.firmId!, 'fee.create', str(kase.title));
    res.status(201).json({ fee: feeSummaries(db, req.firmId!, num(kase.id)).find((f) => f.id === agreementId) });
  });
  app.put('/api/fees/:id', auth, (req: AuthedRequest, res) => {
    const row = own('fee_agreements', num(req.params.id), req.firmId!);
    if (!row) { res.status(404).json({ error: 'اتفاقية الأتعاب غير موجودة' }); return; }
    const b = req.body ?? {};
    db.prepare(`UPDATE fee_agreements SET awarded_minor=?, success_pct=?, fixed_minor=?, hourly_rate_minor=?, notes=?
      WHERE id=? AND firm_id=?`).run(
      Math.max(0, Math.floor(num(b.awardedMinor, num(row.awarded_minor)))),
      Math.max(0, Math.min(100, num(b.successPct, num(row.success_pct)))),
      Math.max(0, Math.floor(num(b.fixedMinor, num(row.fixed_minor)))),
      Math.max(0, Math.floor(num(b.hourlyRateMinor, num(row.hourly_rate_minor)))),
      str(b.notes, str(row.notes)), row.id, req.firmId!);
    audit(db, req.firmId!, 'fee.update', `#${num(row.id)}`);
    res.json({ fee: feeSummaries(db, req.firmId!, num(row.case_id)).find((f) => f.id === num(row.id)) });
  });
  app.post('/api/fees/:id/payments', auth, async (req: AuthedRequest, res) => {
    const agreement = own('fee_agreements', num(req.params.id), req.firmId!);
    if (!agreement) { res.status(404).json({ error: 'اتفاقية الأتعاب غير موجودة' }); return; }
    const b = req.body ?? {};
    const amount = Math.floor(num(b.amountMinor));
    if (amount <= 0) { res.status(400).json({ error: 'أدخل مبلغًا موجبًا' }); return; }
    let code = randomCode('RCPT', 8);
    while (db.prepare('SELECT id FROM payments WHERE receipt_code=?').get(code)) code = randomCode('RCPT', 8);
    const info = db.prepare(`INSERT INTO payments (firm_id,agreement_id,case_id,amount_minor,paid_date,method,receipt_code,notes)
      VALUES (?,?,?,?,?,?,?,?)`).run(req.firmId!, agreement.id, agreement.case_id, amount,
      isValidDate(b.paidDate) ? str(b.paidDate) : todayIso(), str(b.method, 'cash') || 'cash',
      code, str(b.notes));
    const payment = own('payments', Number(info.lastInsertRowid), req.firmId!)!;
    const firm = getFirm(req.firmId!);
    const qr = await QRCode.toDataURL(
      `QANUN RECEIPT ${code} | ${firm.name} | amount_minor=${amount} ${firm.currency} | ${str(payment.paid_date)}`,
      { width: 220, margin: 1 },
    ).catch(() => '');
    caseEvent(db, req.firmId!, num(agreement.case_id), 'payment', `دفعة أتعاب — إيصال ${code}`,
      str(payment.paid_date));
    audit(db, req.firmId!, 'payment.create', code);
    res.status(201).json({
      payment, qr,
      fee: feeSummaries(db, req.firmId!, num(agreement.case_id)).find((f) => f.id === num(agreement.id)),
    });
  });
  app.get('/api/receipts/:code', auth, async (req: AuthedRequest, res) => {
    const payment = db.prepare(`SELECT p.*, k.title AS case_title, c.name AS client_name
      FROM payments p JOIN cases k ON k.id=p.case_id JOIN clients c ON c.id=k.client_id
      WHERE p.receipt_code=? AND p.firm_id=?`).get(str(req.params.code), req.firmId!) as unknown as Row | undefined;
    if (!payment) { res.status(404).json({ error: 'الإيصال غير موجود' }); return; }
    const firm = getFirm(req.firmId!);
    const qr = await QRCode.toDataURL(
      `QANUN RECEIPT ${str(payment.receipt_code)} | ${firm.name} | amount_minor=${num(payment.amount_minor)} ${firm.currency} | ${str(payment.paid_date)}`,
      { width: 220, margin: 1 },
    ).catch(() => '');
    res.json({ payment, qr, firm: publicFirm(firm) });
  });

  // ---------- dashboard / audit / notifications ----------
  app.get('/api/dashboard', auth, (req: AuthedRequest, res) => {
    const firmId = req.firmId!;
    const today = todayIso();
    const weekEnd = (() => { const d = new Date(); d.setDate(d.getDate() + 7); return todayIso(d); })();
    const hearingsToday = db.prepare(`SELECT h.*, k.title AS case_title, c.name AS client_name, l.name AS lawyer_name
      FROM hearings h JOIN cases k ON k.id=h.case_id JOIN clients c ON c.id=k.client_id
      JOIN lawyers l ON l.id=h.lawyer_id
      WHERE h.firm_id=? AND h.date=? AND h.status='scheduled' ORDER BY h.start_min`).all(firmId, today);
    const hearingsWeek = db.prepare(`SELECT COUNT(*) AS n FROM hearings
      WHERE firm_id=? AND status='scheduled' AND date BETWEEN ? AND ?`).get(firmId, today, weekEnd) as { n: number };
    const openTasks = (db.prepare(`SELECT t.*, k.title AS case_title FROM tasks t
      LEFT JOIN cases k ON k.id=t.case_id WHERE t.firm_id=? AND t.status<>'done' ORDER BY t.due_date`)
      .all(firmId) as unknown as Row[])
      .map((t) => ({ ...t, ...urgencyBand(str(t.due_date), today) }));
    const cases = (db.prepare('SELECT * FROM cases WHERE firm_id=?').all(firmId) as unknown as Row[])
      .map((c) => ({
        type: str(c.type), stage: str(c.stage), openedDate: str(c.opened_date),
        closedDate: (c.closed_date as string) || null, outcome: (c.outcome as string) || null,
        limitationDate: (c.limitation_date as string) || null, title: str(c.title), id: num(c.id),
      }));
    const limitationAlerts = cases
      .filter((c) => c.limitationDate && c.stage !== 'closed')
      .map((c) => ({ caseId: c.id, title: c.title, limitationDate: c.limitationDate, ...limitationStatus(c.limitationDate!, today) }))
      .filter((a) => a.band !== 'ok')
      .sort((a, b) => a.daysLeft - b.daysLeft);
    const fees = feeSummaries(db, firmId);
    const collections = {
      totalDueMinor: fees.reduce((s, f) => s + f.totalMinor, 0),
      totalPaidMinor: fees.reduce((s, f) => s + f.paidMinor, 0),
      totalBalanceMinor: fees.reduce((s, f) => s + f.balanceMinor, 0),
      overdueMinor: fees.reduce((s, f) => s + f.aging.totalOverdue, 0),
    };
    const workload = db.prepare(`SELECT l.id, l.name, l.color,
      (SELECT COUNT(*) FROM cases c WHERE c.lawyer_id=l.id AND c.stage<>'closed') AS open_cases,
      (SELECT COUNT(*) FROM hearings h WHERE h.lawyer_id=l.id AND h.status='scheduled' AND h.date>=?) AS upcoming_hearings,
      (SELECT COUNT(*) FROM tasks t WHERE t.lawyer_id=l.id AND t.status<>'done' AND t.due_date<?) AS overdue_tasks
      FROM lawyers l WHERE l.firm_id=? AND l.active=1 ORDER BY open_cases DESC`).all(today, today, firmId);
    res.json({
      today, hearingsToday, hearingsWeekCount: hearingsWeek.n,
      overdueDeadlines: openTasks.filter((t) => t.band === 'overdue'),
      criticalDeadlines: openTasks.filter((t) => t.band === 'critical'),
      upcomingDeadlines: openTasks.filter((t) => t.band === 'soon' || t.band === 'critical').slice(0, 10),
      limitationAlerts, collections,
      casesByStage: stageFunnel(cases),
      casesByType: cases.reduce<Record<string, number>>((acc, c) => { acc[c.type] = (acc[c.type] ?? 0) + 1; return acc; }, {}),
      outcomes: outcomeCounts(cases),
      avgDaysToCloseByType: avgDaysToCloseByType(cases),
      openCases: cases.filter((c) => c.stage !== 'closed').length,
      totalCases: cases.length,
      workload,
    });
  });
  app.get('/api/audit', auth, (req: AuthedRequest, res) => {
    res.json({ audit: db.prepare('SELECT * FROM audit_log WHERE firm_id=? ORDER BY id DESC LIMIT 100').all(req.firmId!) });
  });
  app.get('/api/notifications', auth, (req: AuthedRequest, res) => {
    res.json({ notifications: db.prepare('SELECT * FROM notifications WHERE firm_id=? ORDER BY id DESC LIMIT 100').all(req.firmId!) });
  });

  // ---------- reports (CSV, UTF-8 BOM) ----------
  const sendCsv = (res: Response, filename: string, csv: string): void => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  };
  app.get('/api/reports/cases.csv', auth, (req: AuthedRequest, res) => {
    const rows = db.prepare(`${caseSelect} WHERE k.firm_id=? ORDER BY k.opened_date`).all(req.firmId!) as unknown as Row[];
    const today = todayIso();
    sendCsv(res, 'qanun-cases.csv', toCsv(
      ['رقم القضية', 'العنوان', 'الموكل', 'النوع', 'المحكمة', 'الخصم', 'المرحلة', 'المحامي', 'قيمة المطالبة (وحدات صغرى)', 'تاريخ الفتح', 'العمر بالأيام', 'النتيجة', 'تاريخ التقادم'],
      rows.map((r) => [r.number, r.title, r.client_name, CASE_TYPE_AR[str(r.type)] || r.type, r.court,
        r.opponent, STAGE_AR[str(r.stage)] || r.stage, r.lawyer_name || '', r.claim_amount_minor,
        r.opened_date, caseAgeDays({ type: str(r.type), stage: str(r.stage), openedDate: str(r.opened_date), closedDate: (r.closed_date as string) || null }, today),
        r.outcome || '', r.limitation_date || '']),
    ));
  });
  app.get('/api/reports/collections.csv', auth, (req: AuthedRequest, res) => {
    const fees = feeSummaries(db, req.firmId!);
    sendCsv(res, 'qanun-collections.csv', toCsv(
      ['القضية', 'الموكل', 'نوع الأتعاب', 'الإجمالي (وحدات صغرى)', 'المدفوع', 'المتبقي', 'المتأخر', 'أقساط متأخرة'],
      fees.map((f) => [f.caseTitle, f.clientName, f.kind, f.totalMinor, f.paidMinor, f.balanceMinor,
        f.aging.totalOverdue, f.installments.filter((i) => i.status === 'overdue').length]),
    ));
  });
  app.get('/api/reports/stats.csv', auth, (req: AuthedRequest, res) => {
    // Anonymized: aggregates only — never client names, case titles or opponents.
    const cases = (db.prepare('SELECT * FROM cases WHERE firm_id=?').all(req.firmId!) as unknown as Row[])
      .map((c) => ({
        type: str(c.type), stage: str(c.stage), openedDate: str(c.opened_date),
        closedDate: (c.closed_date as string) || null, outcome: (c.outcome as string) || null,
      }));
    const funnel = stageFunnel(cases);
    const outcomes = outcomeCounts(cases);
    const avg = avgDaysToCloseByType(cases);
    const rows: unknown[][] = [
      ...STAGES.map((s) => ['قضايا حسب المرحلة', STAGE_AR[s], funnel[s]]),
      ...CASE_TYPES.map((t) => ['قضايا حسب النوع', CASE_TYPE_AR[t], cases.filter((c) => c.type === t).length]),
      ['النتائج', 'كسب', outcomes.won], ['النتائج', 'خسارة', outcomes.lost],
      ['النتائج', 'تسوية', outcomes.settled], ['النتائج', 'نسبة الكسب %', outcomes.winRatePct],
      ...Object.entries(avg).map(([t, v]) => ['متوسط أيام الإغلاق', CASE_TYPE_AR[t] || t, v.avgDays]),
    ];
    sendCsv(res, 'qanun-stats-anonymized.csv', toCsv(['المؤشر', 'البند', 'القيمة'], rows));
  });

  // ---------- client portal (generic errors, rate limited) ----------
  const portalHits = new Map<string, { count: number; resetAt: number }>();
  app.post('/api/portal/:slug', (req, res) => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const hit = portalHits.get(ip);
    if (!hit || hit.resetAt < now) portalHits.set(ip, { count: 1, resetAt: now + 60000 });
    else {
      hit.count++;
      if (hit.count > 30) { res.status(429).json({ error: 'محاولات كثيرة — انتظر دقيقة ثم حاول مجددًا' }); return; }
    }
    const generic404 = (): void => {
      res.status(404).json({ error: 'لم نجد بيانات مطابقة — تحقق من الرابط ورقم الهاتف ورمز الموكل' });
    };
    const firm = db.prepare('SELECT * FROM users WHERE slug=?').get(str(req.params.slug)) as unknown as FirmRow | undefined;
    if (!firm) { generic404(); return; }
    const b = req.body ?? {};
    const phoneNorm = normalizePhone(str(b.phone));
    const code = str(b.code).trim().toUpperCase();
    const client = db.prepare('SELECT * FROM clients WHERE firm_id=? AND code=? AND phone_norm=?')
      .get(firm.id, code, phoneNorm) as unknown as Row | undefined;
    if (!client) { generic404(); return; }
    const today = todayIso();
    const cases = (db.prepare(`SELECT id, number, title, type, court, stage, opened_date, limitation_date
      FROM cases WHERE client_id=? AND firm_id=? ORDER BY opened_date DESC`).all(client.id, firm.id) as unknown as Row[])
      .map((c) => ({
        id: c.id, number: c.number, title: c.title, type: c.type, court: c.court,
        stage: c.stage, stageAr: STAGE_AR[str(c.stage)] || c.stage, openedDate: c.opened_date,
      }));
    const caseIds = cases.map((c) => num(c.id));
    const hearings = caseIds.length
      ? db.prepare(`SELECT h.date, h.start_min, h.courtroom, h.purpose, k.title AS case_title
          FROM hearings h JOIN cases k ON k.id=h.case_id
          WHERE h.firm_id=? AND h.status='scheduled' AND h.date>=? AND h.case_id IN (${caseIds.map(() => '?').join(',')})
          ORDER BY h.date, h.start_min`).all(firm.id, today, ...caseIds)
      : [];
    const fees = feeSummaries(db, firm.id, undefined, num(client.id));
    res.json({
      firm: { name: firm.name, currency: firm.currency },
      client: { name: client.name, code: client.code },
      cases, hearings,
      balanceMinor: fees.reduce((s, f) => s + f.balanceMinor, 0),
      paidMinor: fees.reduce((s, f) => s + f.paidMinor, 0),
    });
  });

  // ---------- static client ----------
  const clientDir = join(process.cwd(), 'dist-client');
  if (existsSync(clientDir)) {
    app.use(express.static(clientDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) { next(); return; }
      res.sendFile(join(clientDir, 'index.html'));
    });
  }
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'المسار غير موجود' }); });
  return app;
}

export interface FeeSummary {
  id: number; caseId: number; caseTitle: string; clientName: string; kind: string;
  fixedMinor: number; hourlyRateMinor: number; successPct: number; awardedMinor: number;
  successFeeMinor: number; totalMinor: number; paidMinor: number; balanceMinor: number;
  installments: ReturnType<typeof allocatePayments>;
  payments: Row[];
  aging: ReturnType<typeof arrearsAging>;
}
export function feeSummaries(db: Db, firmId: number, caseId?: number, clientId?: number): FeeSummary[] {
  const today = todayIso();
  let sql = `SELECT a.*, k.title AS case_title, c.name AS client_name
    FROM fee_agreements a JOIN cases k ON k.id=a.case_id JOIN clients c ON c.id=k.client_id
    WHERE a.firm_id=?`;
  const params: number[] = [firmId];
  if (caseId) { sql += ' AND a.case_id=?'; params.push(caseId); }
  if (clientId) { sql += ' AND k.client_id=?'; params.push(clientId); }
  sql += ' ORDER BY a.id DESC';
  const agreements = db.prepare(sql).all(...params) as unknown as Row[];
  return agreements.map((a) => {
    const installments = (db.prepare('SELECT * FROM installments WHERE agreement_id=? ORDER BY due_date, seq')
      .all(a.id) as unknown as Row[]).map((i) => ({
        id: num(i.id), seq: num(i.seq), dueDate: str(i.due_date), amountMinor: num(i.amount_minor),
      }));
    const payments = db.prepare('SELECT * FROM payments WHERE agreement_id=? AND voided=0 ORDER BY paid_date, id')
      .all(a.id) as unknown as Row[];
    const paidMinor = payments.reduce((s, p) => s + num(p.amount_minor), 0);
    const billed = db.prepare(`SELECT COALESCE(SUM(minutes),0) AS m FROM time_entries
      WHERE case_id=? AND billable=1 AND invoice_id IS NOT NULL`).get(a.case_id) as { m: number };
    const totalMinor = feeTotalMinor({
      kind: str(a.kind) as FeeKind, fixedMinor: num(a.fixed_minor),
      successPct: num(a.success_pct), awardedMinor: num(a.awarded_minor),
      hourlyRateMinor: num(a.hourly_rate_minor), billedMinutes: billed.m,
    });
    const allocated = allocatePayments(installments, paidMinor, today);
    return {
      id: num(a.id), caseId: num(a.case_id), caseTitle: str(a.case_title),
      clientName: str(a.client_name), kind: str(a.kind),
      fixedMinor: num(a.fixed_minor), hourlyRateMinor: num(a.hourly_rate_minor),
      successPct: num(a.success_pct), awardedMinor: num(a.awarded_minor),
      successFeeMinor: str(a.kind) === 'fixed_success'
        ? Math.round((num(a.awarded_minor) * num(a.success_pct)) / 100) : 0,
      totalMinor, paidMinor, balanceMinor: Math.max(0, totalMinor - paidMinor),
      installments: allocated, payments, aging: arrearsAging(allocated, today),
    };
  });
}
