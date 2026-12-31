import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Db = DatabaseSync;
const MIGRATIONS: string[] = [`
CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
 password_hash TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, city TEXT DEFAULT '',
 currency TEXT DEFAULT 'ILS', weekend_days TEXT DEFAULT '[5,6]',
 holidays_json TEXT DEFAULT '[]', appeal_presets_json TEXT DEFAULT '[15,30,60]',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE lawyers (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL REFERENCES users(id),
 name TEXT NOT NULL, specialty TEXT DEFAULT '', bar_number TEXT DEFAULT '',
 hourly_rate_minor INTEGER DEFAULT 0, color TEXT DEFAULT '#c9a227', phone TEXT DEFAULT '',
 active INTEGER DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE clients (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL REFERENCES users(id),
 kind TEXT DEFAULT 'individual', name TEXT NOT NULL, name_norm TEXT DEFAULT '',
 phone TEXT DEFAULT '', phone_norm TEXT DEFAULT '', email TEXT DEFAULT '',
 id_last4 TEXT DEFAULT '', code TEXT NOT NULL, address TEXT DEFAULT '', notes TEXT DEFAULT '',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(firm_id, code));
CREATE TABLE cases (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL REFERENCES users(id),
 client_id INTEGER NOT NULL REFERENCES clients(id), lawyer_id INTEGER REFERENCES lawyers(id),
 number TEXT DEFAULT '', title TEXT NOT NULL, type TEXT DEFAULT 'civil', court TEXT DEFAULT '',
 opponent TEXT DEFAULT '', stage TEXT DEFAULT 'intake', claim_amount_minor INTEGER DEFAULT 0,
 opened_date TEXT NOT NULL, closed_date TEXT, judgment_date TEXT, outcome TEXT,
 limitation_date TEXT, confidential_notes TEXT DEFAULT '', notes TEXT DEFAULT '',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE case_events (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 case_id INTEGER NOT NULL REFERENCES cases(id), kind TEXT NOT NULL, title TEXT NOT NULL,
 detail TEXT DEFAULT '', stage TEXT DEFAULT '', event_date TEXT NOT NULL,
 created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE hearings (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 case_id INTEGER NOT NULL REFERENCES cases(id), lawyer_id INTEGER NOT NULL REFERENCES lawyers(id),
 date TEXT NOT NULL, start_min INTEGER NOT NULL, duration_min INTEGER DEFAULT 60,
 courtroom TEXT DEFAULT '', purpose TEXT DEFAULT '', outcome TEXT DEFAULT '',
 outcome_notes TEXT DEFAULT '', status TEXT DEFAULT 'scheduled',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE tasks (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 case_id INTEGER REFERENCES cases(id), lawyer_id INTEGER REFERENCES lawyers(id),
 title TEXT NOT NULL, kind TEXT DEFAULT 'task', due_date TEXT NOT NULL,
 priority TEXT DEFAULT 'normal', status TEXT DEFAULT 'open', snoozed_until TEXT,
 source TEXT DEFAULT 'manual', created_at TEXT DEFAULT CURRENT_TIMESTAMP, completed_at TEXT);
CREATE TABLE documents (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 case_id INTEGER NOT NULL REFERENCES cases(id), name TEXT NOT NULL,
 required INTEGER DEFAULT 0, done INTEGER DEFAULT 0, notes TEXT DEFAULT '');
CREATE TABLE time_entries (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 case_id INTEGER NOT NULL REFERENCES cases(id), lawyer_id INTEGER NOT NULL REFERENCES lawyers(id),
 date TEXT NOT NULL, minutes INTEGER NOT NULL, description TEXT DEFAULT '',
 billable INTEGER DEFAULT 1, invoice_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE invoices (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 case_id INTEGER NOT NULL REFERENCES cases(id), code TEXT UNIQUE NOT NULL,
 total_minor INTEGER NOT NULL, billed_minutes INTEGER DEFAULT 0,
 created_date TEXT NOT NULL, status TEXT DEFAULT 'issued');
CREATE TABLE fee_agreements (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 case_id INTEGER NOT NULL REFERENCES cases(id), kind TEXT DEFAULT 'fixed',
 fixed_minor INTEGER DEFAULT 0, hourly_rate_minor INTEGER DEFAULT 0,
 success_pct REAL DEFAULT 0, awarded_minor INTEGER DEFAULT 0, notes TEXT DEFAULT '',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE installments (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 agreement_id INTEGER NOT NULL REFERENCES fee_agreements(id),
 case_id INTEGER NOT NULL REFERENCES cases(id), seq INTEGER NOT NULL,
 due_date TEXT NOT NULL, amount_minor INTEGER NOT NULL);
CREATE TABLE payments (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 agreement_id INTEGER NOT NULL REFERENCES fee_agreements(id),
 case_id INTEGER NOT NULL REFERENCES cases(id), amount_minor INTEGER NOT NULL,
 paid_date TEXT NOT NULL, method TEXT DEFAULT 'cash', receipt_code TEXT UNIQUE NOT NULL,
 notes TEXT DEFAULT '', voided INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE notifications (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 channel TEXT DEFAULT 'log', recipient TEXT DEFAULT '', message TEXT NOT NULL,
 created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE audit_log (id INTEGER PRIMARY KEY, firm_id INTEGER NOT NULL,
 action TEXT NOT NULL, detail TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX idx_lawyers_firm ON lawyers(firm_id);
CREATE INDEX idx_clients_firm ON clients(firm_id);
CREATE INDEX idx_cases_firm ON cases(firm_id);
CREATE INDEX idx_hearings_firm_date ON hearings(firm_id, date);
CREATE INDEX idx_tasks_firm_due ON tasks(firm_id, due_date);
CREATE INDEX idx_docs_case ON documents(case_id);
CREATE INDEX idx_time_case ON time_entries(case_id);
CREATE INDEX idx_inst_agreement ON installments(agreement_id);
CREATE INDEX idx_pay_agreement ON payments(agreement_id);
CREATE INDEX idx_events_case ON case_events(case_id);
`];

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)');
  const row = db.prepare('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations').get() as { v: number };
  for (let i = row.v; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]);
      db.prepare('INSERT INTO schema_migrations VALUES (?)').run(i + 1);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  return db;
}
export function audit(db: Db, firmId: number, action: string, detail = ''): void {
  db.prepare('INSERT INTO audit_log (firm_id,action,detail) VALUES (?,?,?)').run(firmId, action, detail);
}
/**
 * Notification channel abstraction. Only the `log` channel is wired in v0.1:
 * messages are recorded in the notifications table. WhatsApp/SMS/email channels
 * are pluggable here but honestly NOT wired — see README roadmap.
 */
export function notify(db: Db, firmId: number, recipient: string, message: string, channel = 'log'): void {
  db.prepare('INSERT INTO notifications (firm_id,channel,recipient,message) VALUES (?,?,?,?)')
    .run(firmId, channel, recipient, message);
}
export function caseEvent(
  db: Db, firmId: number, caseId: number, kind: string, title: string,
  eventDate: string, detail = '', stage = '',
): void {
  db.prepare('INSERT INTO case_events (firm_id,case_id,kind,title,detail,stage,event_date) VALUES (?,?,?,?,?,?,?)')
    .run(firmId, caseId, kind, title, detail, stage, eventDate);
}
