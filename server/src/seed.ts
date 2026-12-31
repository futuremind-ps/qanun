import type { Db } from './db.js';
import { audit, caseEvent, notify } from './db.js';
import { hashPassword } from './auth.js';
import {
  DOCUMENT_TEMPLATES, addDays, appealDeadline, maskId, normalizeArabic,
  normalizePhone, splitInstallments, todayIso,
} from './domain.js';

/**
 * Fictional demo data only — every person, case and amount below is invented.
 * Idempotent: seeds only into an empty database. Disable with SEED_DEMO=0.
 */
export function seedDemo(db: Db): boolean {
  const existing = db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
  if (existing.n > 0) return false;
  const today = todayIso();
  const d = (offset: number) => addDays(today, offset);

  const firm = db.prepare(`INSERT INTO users (name,email,password_hash,slug,city,currency,weekend_days,holidays_json,appeal_presets_json)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(
    'مكتب العدالة للمحاماة', 'demo@qanun.app', hashPassword('demo1234'), 'adala',
    'رام الله', 'ILS', '[5,6]', JSON.stringify([d(21)]), '[15,30,60]');
  const firmId = Number(firm.lastInsertRowid);

  const lawyerIds: number[] = [];
  const lawyers: [string, string, string, number, string][] = [
    ['أ. سامر النجار', 'قانون مدني وتجاري', 'BAR-1042', 40000, '#c9a227'],
    ['أ. ليلى حداد', 'أحوال شخصية وعمالي', 'BAR-2217', 35000, '#7a5ea8'],
    ['أ. عمر الشريف', 'جزائي وعقاري', 'BAR-0985', 30000, '#2e7d6b'],
  ];
  for (const [name, specialty, bar, rate, color] of lawyers) {
    const r = db.prepare(`INSERT INTO lawyers (firm_id,name,specialty,bar_number,hourly_rate_minor,color)
      VALUES (?,?,?,?,?,?)`).run(firmId, name, specialty, bar, rate, color);
    lawyerIds.push(Number(r.lastInsertRowid));
  }

  const clientIds: number[] = [];
  const clients: [string, string, string, string][] = [
    ['individual', 'أحمد خليل', '0599111222', 'CL-DEMO01'],
    ['individual', 'سارة منصور', '0599222333', 'CL-DEMO02'],
    ['company', 'شركة الأفق للتجارة', '0599333444', 'CL-DEMO03'],
    ['individual', 'يوسف عودة', '0599444555', 'CL-DEMO04'],
    ['individual', 'ريم الحاج', '0599555666', 'CL-DEMO05'],
    ['company', 'مجموعة البناء الحديث', '0599666777', 'CL-DEMO06'],
    ['individual', 'كريم زيدان', '0599777888', 'CL-DEMO07'],
    ['individual', 'هند صالح', '0599888999', 'CL-DEMO08'],
  ];
  clients.forEach(([kind, name, phone, code], i) => {
    const r = db.prepare(`INSERT INTO clients (firm_id,kind,name,name_norm,phone,phone_norm,id_last4,code,notes)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(firmId, kind, name, normalizeArabic(name), phone,
      normalizePhone(phone), maskId(`90000000${1000 + i}`), code, 'بيانات تجريبية خيالية');
    clientIds.push(Number(r.lastInsertRowid));
  });

  interface SeedCase {
    client: number; lawyer: number; number: string; title: string; type: string;
    court: string; opponent: string; stage: string; claim: number; opened: number;
    limitation?: number; judgment?: number; outcome?: string; closed?: number; docsDone: number;
  }
  const seedCases: SeedCase[] = [
    { client: 0, lawyer: 0, number: '2026/114', title: 'مطالبة مالية — عقد توريد', type: 'commercial', court: 'محكمة بداية رام الله', opponent: 'شركة النور للتوريدات', stage: 'hearings', claim: 8500000, opened: -120, docsDone: 4 },
    { client: 1, lawyer: 1, number: '2026/87', title: 'حضانة ونفقة أبناء', type: 'family', court: 'المحكمة الشرعية — رام الله', opponent: 'م. منصور', stage: 'hearings', claim: 0, opened: -60, docsDone: 3 },
    { client: 2, lawyer: 0, number: '2025/402', title: 'نزاع شراكة تجارية', type: 'commercial', court: 'محكمة بداية رام الله', opponent: 'شريك سابق', stage: 'judgment', claim: 24000000, opened: -300, judgment: -13, outcome: 'lost', docsDone: 5 },
    { client: 3, lawyer: 2, number: '2026/55', title: 'دفاع — قضية جزائية', type: 'criminal', court: 'محكمة صلح رام الله', opponent: 'النيابة العامة', stage: 'hearings', claim: 0, opened: -45, docsDone: 4 },
    { client: 4, lawyer: 1, number: '2026/201', title: 'حقوق عمالية — فصل تعسفي', type: 'labor', court: 'محكمة بداية رام الله', opponent: 'مصنع الأمل', stage: 'filed', claim: 3200000, opened: -20, limitation: 20, docsDone: 2 },
    { client: 5, lawyer: 2, number: '2025/318', title: 'نزاع ملكية عقار', type: 'real_estate', court: 'محكمة بداية البيرة', opponent: 'ورثة الجار', stage: 'appeal', claim: 45000000, opened: -400, judgment: -40, docsDone: 6 },
    { client: 6, lawyer: 0, number: '2026/230', title: 'تعويض عن ضرر — حادث سير', type: 'civil', court: 'محكمة صلح رام الله', opponent: 'شركة تأمين', stage: 'intake', claim: 1500000, opened: -5, docsDone: 1 },
    { client: 7, lawyer: 1, number: '2025/150', title: 'طلاق وتفريق', type: 'family', court: 'المحكمة الشرعية — البيرة', opponent: 'زوج سابق', stage: 'execution', claim: 900000, opened: -260, judgment: -90, outcome: 'won', docsDone: 5 },
    { client: 0, lawyer: 2, number: '2024/96', title: 'إخلاء مأجور', type: 'real_estate', court: 'محكمة صلح رام الله', opponent: 'مستأجر', stage: 'closed', claim: 600000, opened: -500, closed: -180, outcome: 'settled', docsDone: 6 },
    { client: 2, lawyer: 0, number: '2024/71', title: 'تحصيل شيكات', type: 'commercial', court: 'دائرة التنفيذ — رام الله', opponent: 'مدين', stage: 'closed', claim: 5000000, opened: -600, closed: -300, outcome: 'won', docsDone: 4 },
  ];
  const caseIds: number[] = [];
  for (const c of seedCases) {
    const r = db.prepare(`INSERT INTO cases (firm_id,client_id,lawyer_id,number,title,type,court,opponent,stage,
      claim_amount_minor,opened_date,closed_date,judgment_date,outcome,limitation_date,confidential_notes,notes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(firmId, clientIds[c.client], lawyerIds[c.lawyer],
      c.number, c.title, c.type, c.court, c.opponent, c.stage, c.claim, d(c.opened),
      c.closed !== undefined ? d(c.closed) : null,
      c.judgment !== undefined ? d(c.judgment) : null,
      c.outcome ?? null,
      c.limitation !== undefined ? d(c.limitation) : null,
      'ملاحظات سرية تجريبية — لا تُعرض في بوابة الموكل', 'قضية تجريبية خيالية');
    const caseId = Number(r.lastInsertRowid);
    caseIds.push(caseId);
    DOCUMENT_TEMPLATES[c.type].forEach((doc, i) => {
      db.prepare('INSERT INTO documents (firm_id,case_id,name,required,done) VALUES (?,?,?,?,?)')
        .run(firmId, caseId, doc.name, doc.required ? 1 : 0, i < c.docsDone ? 1 : 0);
    });
    caseEvent(db, firmId, caseId, 'stage', 'فتح القضية', d(c.opened), '', 'intake');
    if (c.stage !== 'intake') {
      caseEvent(db, firmId, caseId, 'stage', `المرحلة الحالية: ${c.stage}`, d(Math.min(-1, c.opened + 30)), '', c.stage);
    }
  }

  // Hearings: past + today + upcoming, conflict-free by construction.
  const hearings: [number, number, number, number, number, string, string, string][] = [
    // caseIdx, lawyerIdx, dayOffset, startMin, duration, courtroom, purpose, status/outcome
    [0, 0, -14, 540, 60, 'قاعة 3', 'سماع بينة المدعي', 'done:adjourned'],
    [0, 0, 0, 600, 60, 'قاعة 3', 'مرافعة ختامية', 'scheduled'],
    [1, 1, 0, 540, 45, 'قاعة شرعية 1', 'بحث النفقة المؤقتة', 'scheduled'],
    [3, 2, 2, 570, 60, 'قاعة 1', 'سماع شهود الدفاع', 'scheduled'],
    [4, 1, 5, 630, 45, 'قاعة 2', 'جلسة أولى — تبادل لوائح', 'scheduled'],
    [5, 2, 7, 540, 90, 'قاعة الاستئناف', 'مرافعة الاستئناف', 'scheduled'],
    [1, 1, -21, 540, 45, 'قاعة شرعية 1', 'جلسة مصالحة', 'done:adjourned'],
    [7, 1, -30, 600, 30, 'دائرة التنفيذ', 'متابعة تنفيذ الحكم', 'done:other'],
  ];
  for (const [ci, li, offset, start, dur, room, purpose, status] of hearings) {
    const [st, outcome] = status.split(':');
    db.prepare(`INSERT INTO hearings (firm_id,case_id,lawyer_id,date,start_min,duration_min,courtroom,purpose,status,outcome)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(firmId, caseIds[ci], lawyerIds[li], d(offset), start, dur,
      room, purpose, st, outcome ?? '');
  }

  // Critical appeal deadline: judgment 13 days ago, 15 calendar days -> due in ~2 days.
  const appeal = appealDeadline(d(-13), 15, 'calendar', { weekend: [5, 6], holidays: [d(21)], rollForward: true });
  db.prepare(`INSERT INTO tasks (firm_id,case_id,lawyer_id,title,kind,due_date,priority,source)
    VALUES (?,?,?,?,?,?,?,?)`).run(firmId, caseIds[2], lawyerIds[0],
    'مهلة استئناف — نزاع شراكة تجارية (15 يومًا من الحكم)', 'appeal_deadline', appeal.deadline, 'high', 'auto');
  const tasks: [number, number, string, string, number, string][] = [
    [4, 1, 'تقديم لائحة الدعوى العمالية قبل التقادم', 'deadline', 20, 'high'],
    [0, 0, 'تحضير المرافعة الختامية', 'task', 0, 'high'],
    [6, 0, 'طلب تقرير طبي نهائي من الموكل', 'task', 3, 'normal'],
    [3, 2, 'إحضار شهود الدفاع للجلسة', 'task', 2, 'normal'],
    [1, 1, 'تسليم كشف الدخل للمحكمة', 'task', -2, 'normal'], // overdue example
    [5, 2, 'دفع رسوم الاستئناف', 'task', 6, 'normal'],
  ];
  for (const [ci, li, title, kind, offset, priority] of tasks) {
    db.prepare(`INSERT INTO tasks (firm_id,case_id,lawyer_id,title,kind,due_date,priority)
      VALUES (?,?,?,?,?,?,?)`).run(firmId, caseIds[ci], lawyerIds[li], title, kind, d(offset), priority);
  }

  // Time entries
  const times: [number, number, number, number, string, number][] = [
    [0, 0, -3, 95, 'دراسة ملف ومرافعة', 1], [0, 0, -1, 40, 'مكالمة مع الموكل', 1],
    [2, 0, -13, 60, 'حضور جلسة النطق بالحكم', 1], [1, 1, -2, 50, 'اجتماع تحضيري', 1],
    [5, 2, -4, 130, 'صياغة لائحة الاستئناف', 1], [6, 0, -1, 25, 'استشارة أولى', 0],
  ];
  for (const [ci, li, offset, minutes, desc, billable] of times) {
    db.prepare(`INSERT INTO time_entries (firm_id,case_id,lawyer_id,date,minutes,description,billable)
      VALUES (?,?,?,?,?,?,?)`).run(firmId, caseIds[ci], lawyerIds[li], d(offset), minutes, desc, billable);
  }

  // Fee agreements + installments + payments (one overdue installment)
  const fee = (caseIdx: number, kind: string, fixed: number, pct: number, awarded: number,
    count: number, firstDueOffset: number, payments: [number, number][]): void => {
    const r = db.prepare(`INSERT INTO fee_agreements (firm_id,case_id,kind,fixed_minor,success_pct,awarded_minor,notes)
      VALUES (?,?,?,?,?,?,?)`).run(firmId, caseIds[caseIdx], kind, fixed, pct, awarded, 'اتفاقية تجريبية خيالية');
    const agreementId = Number(r.lastInsertRowid);
    const total = fixed + Math.round((awarded * pct) / 100);
    if (total > 0) {
      for (const inst of splitInstallments(total, count, d(firstDueOffset))) {
        db.prepare(`INSERT INTO installments (firm_id,agreement_id,case_id,seq,due_date,amount_minor)
          VALUES (?,?,?,?,?,?)`).run(firmId, agreementId, caseIds[caseIdx], inst.seq, inst.dueDate, inst.amountMinor);
      }
    }
    payments.forEach(([amount, offset], i) => {
      db.prepare(`INSERT INTO payments (firm_id,agreement_id,case_id,amount_minor,paid_date,method,receipt_code)
        VALUES (?,?,?,?,?,?,?)`).run(firmId, agreementId, caseIds[caseIdx], amount, d(offset),
        i % 2 ? 'transfer' : 'cash', `RCPT-DEMO${caseIdx}${i}`);
    });
  };
  fee(0, 'fixed', 600000, 0, 0, 4, -75, [[150000, -75], [150000, -45]]); // 3rd installment overdue
  fee(2, 'fixed_success', 1000000, 10, 0, 2, -60, [[500000, -60]]);
  fee(5, 'fixed_success', 1500000, 5, 20000000, 3, -90, [[500000, -90], [500000, -30]]);
  fee(1, 'fixed', 300000, 0, 0, 3, -30, [[100000, -30]]);
  fee(9, 'fixed', 400000, 0, 0, 2, -300, [[200000, -300], [200000, -270]]);

  notify(db, firmId, '', 'تم إنشاء بيانات تجريبية خيالية لمكتب العدالة للمحاماة');
  audit(db, firmId, 'seed.demo', 'بيانات تجريبية خيالية');
  return true;
}
