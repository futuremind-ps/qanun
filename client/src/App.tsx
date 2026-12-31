import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  ApiError, api, del, downloadCsv, fmtMoney, fmtTime, getToken, patch, post, put,
  setToken, timeToMin, toMinor, todayIso,
} from './api';

type Row = Record<string, any>;
const TYPE_AR: Record<string, string> = {
  civil: 'مدنية', criminal: 'جزائية', family: 'أحوال شخصية',
  commercial: 'تجارية', labor: 'عمالية', real_estate: 'عقارية',
};
const STAGE_AR: Record<string, string> = {
  intake: 'استقبال ودراسة', filed: 'مرفوعة', hearings: 'جلسات', judgment: 'حكم',
  appeal: 'استئناف', execution: 'تنفيذ', closed: 'مغلقة',
};
const OUTCOME_AR: Record<string, string> = { won: 'كسب', lost: 'خسارة', settled: 'تسوية' };
const HEARING_OUTCOME_AR: Record<string, string> = {
  adjourned: 'تأجيل', judgment: 'حكم', settlement: 'تسوية', dismissed: 'شطب/رد', other: 'أخرى',
};
const FEE_KIND_AR: Record<string, string> = {
  fixed: 'مبلغ مقطوع', hourly: 'بالساعة', fixed_success: 'مقطوع + نسبة نجاح',
};
const DAY_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const DISCLAIMER =
  'تنبيه: قانون أداة تنظيمية للمكتب وليس استشارة قانونية. قواعد حساب المواعيد والمهل تختلف باختلاف القانون والاختصاص — تحقق دائمًا من المهلة رسميًا قبل الاعتماد عليها.';

function urgencyBadge(band: string, days: number): ReactNode {
  if (band === 'overdue') return <span className="badge red">متأخر {-days} يوم</span>;
  if (band === 'critical') return <span className="badge red">حرج — باقي {days} يوم</span>;
  if (band === 'soon') return <span className="badge amber">قريب — باقي {days} يوم</span>;
  return <span className="badge green">باقي {days} يوم</span>;
}

interface View { name: string; id?: number }
type Toast = (msg: string, error?: boolean) => void;

export default function App() {
  const [firm, setFirm] = useState<Row | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>({ name: 'dashboard' });
  const [authMode, setAuthMode] = useState<'landing' | 'login' | 'register'>('landing');
  const [toast, setToastState] = useState<{ msg: string; error: boolean } | null>(null);
  const toastFn: Toast = useCallback((msg, error = false) => {
    setToastState({ msg, error });
    setTimeout(() => setToastState(null), 3600);
  }, []);

  const portalSlug = window.location.pathname.startsWith('/client/')
    ? decodeURIComponent(window.location.pathname.slice('/client/'.length).split('/')[0])
    : null;

  useEffect(() => {
    if (portalSlug) { setLoading(false); return; }
    if (!getToken()) { setLoading(false); return; }
    api<{ firm: Row }>('/me')
      .then((r) => setFirm(r.firm))
      .catch(() => setToken(''))
      .finally(() => setLoading(false));
  }, [portalSlug]);

  if (portalSlug) return <Portal slug={portalSlug} />;
  if (loading) return <div className="empty">جارٍ التحميل…</div>;
  if (!firm) {
    return (
      <>
        {authMode === 'landing' && <Landing go={setAuthMode} />}
        {authMode !== 'landing' && (
          <Auth mode={authMode} go={setAuthMode} toast={toastFn}
            onDone={(f) => { setFirm(f); setView({ name: 'dashboard' }); }} />
        )}
        {toast && <div className={`toast${toast.error ? ' error' : ''}`}>{toast.msg}</div>}
      </>
    );
  }
  return (
    <div className="shell">
      <aside className="sidebar no-print">
        <div className="brand">قانون <span>⚖</span></div>
        <div className="firm">{firm.name} · {firm.city || ''}</div>
        {[
          ['dashboard', 'لوحة المتابعة'], ['cases', 'القضايا'], ['calendar', 'تقويم الجلسات'],
          ['clients', 'الموكلون'], ['fees', 'الأتعاب والتحصيل'], ['reports', 'التقارير'],
          ['settings', 'الإعدادات'],
        ].map(([name, label]) => (
          <button key={name} className={`nav${view.name === name || (name === 'cases' && view.name === 'case') || (name === 'clients' && view.name === 'client') ? ' active' : ''}`}
            onClick={() => setView({ name })}>{label}</button>
        ))}
        <div style={{ flex: 1 }} />
        <button className="nav" onClick={() => { setToken(''); setFirm(null); setAuthMode('landing'); }}>
          تسجيل الخروج
        </button>
      </aside>
      <main className="main">
        {view.name === 'dashboard' && <Dashboard firm={firm} go={setView} toast={toastFn} />}
        {view.name === 'cases' && <Cases firm={firm} go={setView} toast={toastFn} />}
        {view.name === 'case' && view.id && <CaseDetail id={view.id} firm={firm} go={setView} toast={toastFn} />}
        {view.name === 'calendar' && <Calendar firm={firm} go={setView} toast={toastFn} />}
        {view.name === 'clients' && <Clients go={setView} toast={toastFn} />}
        {view.name === 'client' && view.id && <ClientDetail id={view.id} firm={firm} go={setView} toast={toastFn} />}
        {view.name === 'fees' && <Fees firm={firm} go={setView} toast={toastFn} />}
        {view.name === 'reports' && <Reports toast={toastFn} />}
        {view.name === 'settings' && <Settings firm={firm} setFirm={setFirm} toast={toastFn} />}
      </main>
      {toast && <div className={`toast${toast.error ? ' error' : ''}`}>{toast.msg}</div>}
    </div>
  );
}

function Landing({ go }: { go: (m: 'login' | 'register') => void }) {
  const features: [string, string][] = [
    ['محرك مواعيد نهائية', 'حساب أيام المحكمة مع استثناء العطلة الأسبوعية (جمعة/سبت افتراضيًا) وعطل المكتب، وترحيل المهلة لليوم القضائي التالي، وتنبيهات حرج/قريب/متأخر.'],
    ['مهل استئناف تلقائية', 'سجّل تاريخ الحكم فيولّد قانون مهلة الاستئناف (15/30/60 يومًا قابلة للتخصيص) كمهمة عالية الأولوية — لا تفوت نافذة طعن بعد اليوم.'],
    ['جلسات بلا تعارض', 'تقويم جلسات يكشف تداخل المحامي أو القاعة قبل الحفظ ويقترح مواعيد بديلة، مع ورقة جلسة قابلة للطباعة.'],
    ['تقادم تحت المراقبة', 'عدّاد تقادم لكل قضية بتنبيهات 180/90/30 يومًا قبل فوات الحق.'],
    ['أتعاب ووقت وفواتير', 'اتفاقيات مقطوعة/بالساعة/نسبة نجاح، أقساط وتحصيل وإيصالات QR، وتتبع وقت بتقريب 6 دقائق يتحول لفواتير.'],
    ['سرية أولًا', 'أرقام هوية مقنّعة (آخر 4 فقط)، عزل كامل بين المكاتب، سجل تدقيق، استضافة ذاتية، وبوابة موكل لا تُظهر إلا قضاياه ورصيده.'],
  ];
  return (
    <div>
      <header className="hero">
        <h1>قانون <span>⚖</span> Qanun</h1>
        <p>نظام إدارة مكاتب المحاماة العربي أولًا — قضايا وجلسات ومواعيد نهائية… لا شيء يفوت.</p>
        <div className="row" style={{ justifyContent: 'center' }}>
          <button className="btn gold" onClick={() => go('register')}>أنشئ حساب مكتبك</button>
          <button className="btn ghost" style={{ color: '#fff', borderColor: '#c9a227' }} onClick={() => go('login')}>تسجيل الدخول</button>
        </div>
        <p className="muted" style={{ color: '#b9c4da' }}>
          للتجربة: demo@qanun.app / demo1234 — مكتب «العدالة» بياناته خيالية بالكامل
        </p>
      </header>
      <div className="wrap">
        <div className="disclaimer" style={{ marginBottom: 18 }}>{DISCLAIMER}</div>
        <div className="grid cols-3">
          {features.map(([t, d]) => (
            <div className="card feature" key={t}><h3>{t}</h3><p className="muted">{d}</p></div>
          ))}
        </div>
        <p className="muted" style={{ textAlign: 'center', marginTop: 30 }}>
          مشروع مفتوح المصدر من FutureMind Technologies · يُستضاف ذاتيًا · بيانات موكليك تبقى عندك
        </p>
      </div>
    </div>
  );
}

function Auth({ mode, go, onDone, toast }: {
  mode: 'login' | 'register'; go: (m: 'landing' | 'login' | 'register') => void;
  onDone: (firm: Row) => void; toast: Toast;
}) {
  const [form, setForm] = useState({ firmName: '', email: '', password: '', slug: '', city: '', currency: 'ILS' });
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post<{ token: string; firm: Row }>(
        mode === 'login' ? '/auth/login' : '/auth/register', form);
      setToken(r.token);
      onDone(r.firm);
    } catch (err) { toast((err as Error).message, true); } finally { setBusy(false); }
  };
  return (
    <div className="auth-box card">
      <h2 style={{ color: 'var(--navy)' }}>{mode === 'login' ? 'تسجيل الدخول' : 'إنشاء حساب مكتب'}</h2>
      <form onSubmit={submit}>
        {mode === 'register' && (
          <>
            <label>اسم المكتب</label>
            <input required value={form.firmName} onChange={(e) => setForm({ ...form, firmName: e.target.value })} placeholder="مكتب … للمحاماة" />
            <label>رابط بوابة الموكلين (slug)</label>
            <input value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} placeholder="adala" dir="ltr" />
            <label>المدينة</label>
            <input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            <label>العملة</label>
            <select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
              <option value="ILS">شيكل ₪</option><option value="JOD">دينار د.أ</option>
              <option value="USD">دولار $</option><option value="EGP">جنيه ج.م</option>
              <option value="SAR">ريال ر.س</option><option value="AED">درهم د.إ</option>
            </select>
          </>
        )}
        <label>البريد الإلكتروني</label>
        <input required type="email" dir="ltr" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <label>كلمة المرور</label>
        <input required type="password" dir="ltr" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <button className="btn gold" style={{ width: '100%', marginTop: 16 }} disabled={busy}>
          {busy ? 'جارٍ…' : mode === 'login' ? 'دخول' : 'إنشاء الحساب'}
        </button>
      </form>
      <p className="muted" style={{ textAlign: 'center' }}>
        {mode === 'login'
          ? <>ليس لديك حساب؟ <a href="#" onClick={(e) => { e.preventDefault(); go('register'); }}>أنشئ حساب مكتب</a></>
          : <>لديك حساب؟ <a href="#" onClick={(e) => { e.preventDefault(); go('login'); }}>سجّل الدخول</a></>}
        {' · '}<a href="#" onClick={(e) => { e.preventDefault(); go('landing'); }}>العودة</a>
      </p>
      <div className="disclaimer">{DISCLAIMER}</div>
    </div>
  );
}

function Portal({ slug }: { slug: string }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [data, setData] = useState<Row | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      setData(await post(`/portal/${encodeURIComponent(slug)}`, { phone, code }));
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="wrap" style={{ maxWidth: 760 }}>
      <h1 style={{ color: 'var(--navy)', textAlign: 'center' }}>بوابة الموكل ⚖</h1>
      {!data && (
        <form className="card auth-box" onSubmit={submit}>
          <p className="muted">أدخل رقم هاتفك ورمز الموكل الذي أعطاك إياه المكتب لعرض قضاياك وجلساتك القادمة ورصيدك.</p>
          <label>رقم الهاتف</label>
          <input required dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0599…" />
          <label>رمز الموكل</label>
          <input required dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} placeholder="CL-XXXXXX" />
          {error && <p style={{ color: 'var(--red)' }}>{error}</p>}
          <button className="btn gold" style={{ width: '100%', marginTop: 14 }} disabled={busy}>
            {busy ? 'جارٍ التحقق…' : 'عرض قضاياي'}
          </button>
        </form>
      )}
      {data && (
        <div className="grid">
          <div className="card">
            <h2 style={{ marginTop: 0 }}>{data.firm.name}</h2>
            <p>أهلًا {data.client.name} · الرصيد المتبقي: <strong>{fmtMoney(data.balanceMinor, data.firm.currency)}</strong>
              {' '}· المدفوع: {fmtMoney(data.paidMinor, data.firm.currency)}</p>
          </div>
          <div className="card">
            <h3>قضاياي</h3>
            {data.cases.length === 0 && <div className="empty">لا قضايا بعد</div>}
            {data.cases.map((c: Row) => (
              <div key={c.id} className="row spread" style={{ borderBottom: '1px solid var(--line)', padding: '8px 0' }}>
                <span><strong>{c.title}</strong> <span className="muted">{c.number} · {TYPE_AR[c.type]} · {c.court}</span></span>
                <span className="badge navy">{c.stageAr}</span>
              </div>
            ))}
          </div>
          <div className="card">
            <h3>جلساتي القادمة</h3>
            {data.hearings.length === 0 && <div className="empty">لا جلسات قادمة</div>}
            {data.hearings.map((h: Row, i: number) => (
              <div key={i} className="row spread" style={{ borderBottom: '1px solid var(--line)', padding: '8px 0' }}>
                <span>{h.case_title} <span className="muted">{h.courtroom} {h.purpose}</span></span>
                <strong>{h.date} · {fmtTime(h.start_min)}</strong>
              </div>
            ))}
          </div>
          <div className="disclaimer">{DISCLAIMER}</div>
        </div>
      )}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="row spread"><h3 style={{ margin: 0, color: 'var(--navy)' }}>{title}</h3>
          <button className="btn ghost small" onClick={onClose}>إغلاق ✕</button></div>
        {children}
      </div>
    </div>
  );
}

function useLoad<T>(fn: () => Promise<T>, deps: unknown[], toast: Toast): [T | null, () => void] {
  const [data, setData] = useState<T | null>(null);
  const reload = useCallback(() => {
    fn().then(setData).catch((e: Error) => toast(e.message, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(reload, [reload]);
  return [data, reload];
}

function Dashboard({ firm, go, toast }: { firm: Row; go: (v: View) => void; toast: Toast }) {
  const [data] = useLoad(() => api<Row>('/dashboard'), [], toast);
  if (!data) return <div className="empty">جارٍ تحميل لوحة المتابعة…</div>;
  const c = data.collections;
  return (
    <div className="grid">
      <div>
        <h1>لوحة المتابعة</h1>
        <p className="muted">{firm.name} · اليوم {data.today} · قضايا مفتوحة {data.openCases} من {data.totalCases}</p>
      </div>
      <div className="grid cols-4">
        <div className="card stat"><div className="num">{data.hearingsToday.length}</div><div className="lbl">جلسات اليوم</div></div>
        <div className="card stat"><div className="num">{data.hearingsWeekCount}</div><div className="lbl">جلسات هذا الأسبوع</div></div>
        <div className="card stat"><div className="num" style={{ color: 'var(--red)' }}>{data.overdueDeadlines.length + data.criticalDeadlines.length}</div><div className="lbl">مواعيد متأخرة/حرجة</div></div>
        <div className="card stat"><div className="num">{fmtMoney(c.totalBalanceMinor, firm.currency)}</div><div className="lbl">أتعاب متبقية للتحصيل</div></div>
      </div>
      {(data.overdueDeadlines.length > 0 || data.criticalDeadlines.length > 0) && (
        <div className="card" style={{ borderColor: 'var(--red)' }}>
          <h2>⚠ مواعيد لا تحتمل التأجيل</h2>
          {[...data.overdueDeadlines, ...data.criticalDeadlines].map((t: Row) => (
            <div key={t.id} className="row spread" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
              <span>{t.title} {t.case_title && <span className="muted">· {t.case_title}</span>}</span>
              <span className="row"><strong>{t.due_date}</strong>{urgencyBadge(t.band, t.daysRemaining)}</span>
            </div>
          ))}
        </div>
      )}
      <div className="grid cols-2">
        <div className="card">
          <h2>جلسات اليوم</h2>
          {data.hearingsToday.length === 0 && <div className="empty">لا جلسات اليوم — يوم هادئ ⚖</div>}
          {data.hearingsToday.map((h: Row) => (
            <div key={h.id} className="row spread" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
              <span><strong>{fmtTime(h.start_min)}</strong> {h.case_title}
                <span className="muted"> · {h.client_name} · {h.lawyer_name} · {h.courtroom}</span></span>
              <button className="btn ghost small" onClick={() => go({ name: 'case', id: h.case_id })}>القضية</button>
            </div>
          ))}
          <button className="btn ghost small" style={{ marginTop: 10 }} onClick={() => go({ name: 'calendar' })}>تقويم الجلسات ←</button>
        </div>
        <div className="card">
          <h2>تنبيهات التقادم</h2>
          {data.limitationAlerts.length === 0 && <div className="empty">لا قضايا تقترب من التقادم</div>}
          {data.limitationAlerts.map((a: Row) => (
            <div key={a.caseId} className="row spread" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
              <span>{a.title} <span className="muted">· تقادم {a.limitationDate}</span></span>
              {a.expired
                ? <span className="badge red">انقضى التقادم</span>
                : <span className={`badge ${a.daysLeft <= 30 ? 'red' : 'amber'}`}>باقي {a.daysLeft} يوم</span>}
            </div>
          ))}
        </div>
      </div>
      <div className="grid cols-3">
        <div className="card">
          <h2>القضايا حسب المرحلة</h2>
          {Object.entries(STAGE_AR).map(([k, label]) => (
            <div key={k} className="row spread" style={{ padding: '4px 0' }}>
              <span>{label}</span><strong>{data.casesByStage[k] ?? 0}</strong>
            </div>
          ))}
        </div>
        <div className="card">
          <h2>التحصيل</h2>
          <div className="row spread" style={{ padding: '4px 0' }}><span>إجمالي الأتعاب</span><strong>{fmtMoney(c.totalDueMinor, firm.currency)}</strong></div>
          <div className="row spread" style={{ padding: '4px 0' }}><span>المُحصّل</span><strong style={{ color: 'var(--green)' }}>{fmtMoney(c.totalPaidMinor, firm.currency)}</strong></div>
          <div className="row spread" style={{ padding: '4px 0' }}><span>المتبقي</span><strong>{fmtMoney(c.totalBalanceMinor, firm.currency)}</strong></div>
          <div className="row spread" style={{ padding: '4px 0' }}><span>المتأخر عن الاستحقاق</span><strong style={{ color: 'var(--red)' }}>{fmtMoney(c.overdueMinor, firm.currency)}</strong></div>
          <div className="row spread" style={{ padding: '4px 0' }}><span>نتائج القضايا</span>
            <span>كسب {data.outcomes.won} · خسارة {data.outcomes.lost} · تسوية {data.outcomes.settled} ({data.outcomes.winRatePct}٪ كسب)</span></div>
        </div>
        <div className="card">
          <h2>عبء المحامين</h2>
          {data.workload.length === 0 && <div className="empty">أضف محامين من الإعدادات</div>}
          {data.workload.map((w: Row) => (
            <div key={w.id} className="row spread" style={{ padding: '5px 0', borderBottom: '1px solid var(--line)' }}>
              <span><span style={{ color: w.color }}>●</span> {w.name}</span>
              <span className="muted">{w.open_cases} قضية · {w.upcoming_hearings} جلسة
                {w.overdue_tasks > 0 && <span className="badge red"> {w.overdue_tasks} مهمة متأخرة</span>}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Cases({ firm, go, toast }: { firm: Row; go: (v: View) => void; toast: Toast }) {
  const [q, setQ] = useState('');
  const [stage, setStage] = useState('');
  const [type, setType] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [data, reload] = useLoad(
    () => api<Row>(`/cases?q=${encodeURIComponent(q)}&stage=${stage}&type=${type}`), [q, stage, type], toast);
  return (
    <div className="grid">
      <div className="row spread">
        <div><h1>القضايا</h1><p className="muted">كل قضايا المكتب بمراحلها ومواعيد تقادمها</p></div>
        <button className="btn gold" onClick={() => setShowNew(true)}>+ قضية جديدة</button>
      </div>
      <div className="row">
        <input style={{ maxWidth: 300 }} placeholder="ابحث بالعنوان أو الموكل أو الرقم أو الخصم…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select style={{ maxWidth: 190 }} value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="">كل المراحل</option>
          {Object.entries(STAGE_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select style={{ maxWidth: 170 }} value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">كل الأنواع</option>
          {Object.entries(TYPE_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <div className="card">
        {!data && <div className="empty">جارٍ التحميل…</div>}
        {data && data.cases.length === 0 && <div className="empty">لا قضايا مطابقة — افتح أول قضية</div>}
        {data && data.cases.length > 0 && (
          <table>
            <thead><tr><th>القضية</th><th>الموكل</th><th>النوع</th><th>المرحلة</th><th>المحامي</th><th>العمر</th><th>المطالبة</th><th>التقادم</th></tr></thead>
            <tbody>
              {data.cases.map((c: Row) => (
                <tr key={c.id}>
                  <td><a href="#" onClick={(e) => { e.preventDefault(); go({ name: 'case', id: c.id }); }}>
                    <strong>{c.title}</strong></a><div className="muted">{c.number} · {c.court}</div></td>
                  <td>{c.client_name}</td>
                  <td>{TYPE_AR[c.type]}</td>
                  <td><span className="badge navy">{STAGE_AR[c.stage]}</span>
                    {c.outcome && <span className="badge"> {OUTCOME_AR[c.outcome]}</span>}</td>
                  <td>{c.lawyer_name || '—'}</td>
                  <td>{c.age_days} يوم</td>
                  <td>{c.claim_amount_minor ? fmtMoney(c.claim_amount_minor, firm.currency) : '—'}</td>
                  <td>{c.limitation
                    ? (c.limitation.expired
                      ? <span className="badge red">منقضٍ</span>
                      : <span className={`badge ${c.limitation.daysLeft <= 30 ? 'red' : c.limitation.daysLeft <= 180 ? 'amber' : 'green'}`}>{c.limitation.daysLeft} يوم</span>)
                    : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {showNew && <CaseForm firm={firm} toast={toast} onClose={() => setShowNew(false)}
        onSaved={(id) => { setShowNew(false); reload(); if (id) go({ name: 'case', id }); }} />}
    </div>
  );
}

function CaseForm({ firm, toast, onClose, onSaved, existing }: {
  firm: Row; toast: Toast; onClose: () => void; onSaved: (id?: number) => void; existing?: Row;
}) {
  const [clients] = useLoad(() => api<Row>('/clients'), [], toast);
  const [lawyers] = useLoad(() => api<Row>('/lawyers'), [], toast);
  const [form, setForm] = useState({
    clientId: existing?.client_id ?? '', lawyerId: existing?.lawyer_id ?? '',
    number: existing?.number ?? '', title: existing?.title ?? '', type: existing?.type ?? 'civil',
    court: existing?.court ?? '', opponent: existing?.opponent ?? '', stage: existing?.stage ?? 'intake',
    claim: existing ? String(existing.claim_amount_minor / 100) : '',
    openedDate: existing?.opened_date ?? todayIso(),
    limitationDate: existing?.limitation_date ?? '',
    outcome: existing?.outcome ?? '',
    confidentialNotes: existing?.confidential_notes ?? '', notes: existing?.notes ?? '',
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const body = {
        ...form, clientId: Number(form.clientId), lawyerId: form.lawyerId ? Number(form.lawyerId) : null,
        claimAmountMinor: toMinor(form.claim), limitationDate: form.limitationDate || null,
        outcome: form.outcome || null,
      };
      if (existing) { await put(`/cases/${existing.id}`, body); toast('حُفظت القضية'); onSaved(existing.id); }
      else {
        const r = await post<Row>('/cases', body);
        toast('فُتحت القضية وأُنشئت قائمة مستنداتها');
        onSaved(r.case.id);
      }
    } catch (err) { toast((err as Error).message, true); }
  };
  return (
    <Modal title={existing ? 'تعديل القضية' : 'قضية جديدة'} onClose={onClose}>
      <form onSubmit={submit}>
        {!existing && (
          <>
            <label>الموكل *</label>
            <select required value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })}>
              <option value="">— اختر الموكل —</option>
              {(clients?.clients ?? []).map((c: Row) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </>
        )}
        <label>عنوان القضية *</label>
        <input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        <div className="grid cols-2">
          <div><label>رقم القضية</label>
            <input value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} placeholder="2026/114" /></div>
          <div><label>النوع</label>
            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {Object.entries(TYPE_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></div>
          <div><label>المحكمة</label>
            <input value={form.court} onChange={(e) => setForm({ ...form, court: e.target.value })} /></div>
          <div><label>الخصم</label>
            <input value={form.opponent} onChange={(e) => setForm({ ...form, opponent: e.target.value })} /></div>
          <div><label>المرحلة</label>
            <select value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value })}>
              {Object.entries(STAGE_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></div>
          <div><label>المحامي المسؤول</label>
            <select value={form.lawyerId} onChange={(e) => setForm({ ...form, lawyerId: e.target.value })}>
              <option value="">— غير مُسندة —</option>
              {(lawyers?.lawyers ?? []).map((l: Row) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select></div>
          <div><label>قيمة المطالبة ({firm.currency})</label>
            <input type="number" min="0" step="0.01" value={form.claim} onChange={(e) => setForm({ ...form, claim: e.target.value })} /></div>
          <div><label>تاريخ الفتح</label>
            <input type="date" value={form.openedDate} onChange={(e) => setForm({ ...form, openedDate: e.target.value })} /></div>
          <div><label>تاريخ التقادم (إن وُجد)</label>
            <input type="date" value={form.limitationDate} onChange={(e) => setForm({ ...form, limitationDate: e.target.value })} /></div>
          <div><label>النتيجة</label>
            <select value={form.outcome} onChange={(e) => setForm({ ...form, outcome: e.target.value })}>
              <option value="">— لم تُحسم —</option>
              {Object.entries(OUTCOME_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></div>
        </div>
        <label>ملاحظات سرية (لا تظهر في بوابة الموكل أبدًا)</label>
        <textarea rows={2} value={form.confidentialNotes} onChange={(e) => setForm({ ...form, confidentialNotes: e.target.value })} />
        <label>ملاحظات</label>
        <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        <button className="btn gold" style={{ width: '100%', marginTop: 14 }}>حفظ القضية</button>
      </form>
    </Modal>
  );
}

function CaseDetail({ id, firm, go, toast }: { id: number; firm: Row; go: (v: View) => void; toast: Toast }) {
  const [tab, setTab] = useState('overview');
  const [data, reload] = useLoad(() => api<Row>(`/cases/${id}`), [id], toast);
  const [modal, setModal] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Row | null>(null);
  const [printHearing, setPrintHearing] = useState<Row | null>(null);
  if (!data) return <div className="empty">جارٍ تحميل القضية…</div>;
  const c = data.case;
  const tabs: [string, string][] = [
    ['overview', 'نظرة عامة'], ['hearings', `الجلسات (${data.hearings.length})`],
    ['tasks', `المواعيد والمهام (${data.tasks.filter((t: Row) => t.status !== 'done').length})`],
    ['documents', `المستندات ${data.checklist.pct}٪`], ['time', 'الوقت والفواتير'],
    ['fees', 'الأتعاب'], ['timeline', 'الخط الزمني'],
  ];
  return (
    <div className="grid">
      <div className="row spread">
        <div>
          <h1>{c.title}</h1>
          <p className="muted">{c.number} · {TYPE_AR[c.type]} · {c.court} · الموكل: {c.client_name}
            {c.opponent && <> · الخصم: {c.opponent}</>} · المحامي: {c.lawyer_name || '—'}</p>
        </div>
        <div className="row no-print">
          <span className="badge navy">{STAGE_AR[c.stage]}</span>
          {c.outcome && <span className="badge">{OUTCOME_AR[c.outcome]}</span>}
          <button className="btn ghost small" onClick={() => setModal('edit')}>تعديل</button>
          <button className="btn gold small" onClick={() => setModal('judgment')}>⚖ تسجيل حكم + مهلة استئناف</button>
        </div>
      </div>
      <div className="tabs no-print">
        {tabs.map(([k, label]) => (
          <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid cols-2">
          <div className="card">
            <h2>بيانات القضية</h2>
            <table><tbody>
              <tr><th>تاريخ الفتح</th><td>{c.opened_date} (العمر {c.age_days} يوم)</td></tr>
              <tr><th>قيمة المطالبة</th><td>{c.claim_amount_minor ? fmtMoney(c.claim_amount_minor, firm.currency) : '—'}</td></tr>
              <tr><th>تاريخ الحكم</th><td>{c.judgment_date || '—'}</td></tr>
              <tr><th>التقادم</th><td>{c.limitation_date
                ? <>{c.limitation_date} {c.limitation?.expired
                    ? <span className="badge red">منقضٍ</span>
                    : <span className="badge amber">باقي {c.limitation?.daysLeft} يوم</span>}</>
                : 'غير محدد'}</td></tr>
              <tr><th>اكتمال المستندات</th><td>{data.checklist.pct}٪ ({data.checklist.done}/{data.checklist.total})
                {data.checklist.missingRequired.length > 0 &&
                  <div className="muted">ناقص إلزامي: {data.checklist.missingRequired.join('، ')}</div>}</td></tr>
              <tr><th>ملاحظات</th><td>{c.notes || '—'}</td></tr>
              <tr><th>سرية 🔒</th><td>{c.confidential_notes || '—'}</td></tr>
            </tbody></table>
          </div>
          <div className="card">
            <h2>مدد المراحل</h2>
            {data.stageDurations.map((s: Row, i: number) => (
              <div key={i} className="row spread" style={{ padding: '5px 0', borderBottom: '1px solid var(--line)' }}>
                <span>{STAGE_AR[s.stage] || s.stage} <span className="muted">{s.from} ← {s.to}</span></span>
                <strong>{s.days} يوم</strong>
              </div>
            ))}
            <h2>أقرب المواعيد</h2>
            {data.tasks.filter((t: Row) => t.status !== 'done').slice(0, 5).map((t: Row) => (
              <div key={t.id} className="row spread" style={{ padding: '5px 0' }}>
                <span>{t.title}</span>{urgencyBadge(t.band, t.daysRemaining)}
              </div>
            ))}
            {data.tasks.filter((t: Row) => t.status !== 'done').length === 0 && <div className="empty">لا مواعيد مفتوحة</div>}
          </div>
        </div>
      )}

      {tab === 'hearings' && (
        <div className="card">
          <div className="row spread"><h2>الجلسات</h2>
            <button className="btn gold small no-print" onClick={() => setModal('hearing')}>+ جلسة جديدة</button></div>
          {data.hearings.length === 0 && <div className="empty">لا جلسات بعد</div>}
          <table>
            <thead><tr><th>التاريخ</th><th>الوقت</th><th>القاعة</th><th>المحامي</th><th>الغرض</th><th>الحالة</th><th className="no-print"></th></tr></thead>
            <tbody>
              {data.hearings.map((h: Row) => (
                <tr key={h.id}>
                  <td>{h.date}</td><td>{fmtTime(h.start_min)} ({h.duration_min}د)</td>
                  <td>{h.courtroom || '—'}</td><td>{h.lawyer_name}</td><td>{h.purpose || '—'}</td>
                  <td>{h.status === 'scheduled' ? <span className="badge amber">مجدولة</span>
                    : h.status === 'cancelled' ? <span className="badge red">ملغاة</span>
                    : <span className="badge green">{HEARING_OUTCOME_AR[h.outcome] || 'منعقدة'}</span>}
                    {h.outcome_notes && <div className="muted">{h.outcome_notes}</div>}</td>
                  <td className="no-print"><div className="row">
                    {h.status === 'scheduled' && (
                      <button className="btn ghost small" onClick={() => setModal(`outcome:${h.id}`)}>تسجيل نتيجة</button>)}
                    <button className="btn ghost small" onClick={() => { setPrintHearing(h); setTimeout(() => window.print(), 150); }}>ورقة جلسة 🖨</button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'tasks' && (
        <div className="card">
          <div className="row spread"><h2>المواعيد النهائية والمهام</h2>
            <button className="btn gold small" onClick={() => setModal('task')}>+ مهمة/موعد</button></div>
          {data.tasks.length === 0 && <div className="empty">لا مهام — سجّل حكمًا لتوليد مهلة استئناف تلقائيًا</div>}
          {data.tasks.map((t: Row) => (
            <div key={t.id} className="row spread" style={{ padding: '7px 0', borderBottom: '1px solid var(--line)', opacity: t.status === 'done' ? .55 : 1 }}>
              <span>{t.kind === 'appeal_deadline' ? '⚖ ' : ''}{t.title}
                <span className="muted"> · {t.due_date}{t.source === 'auto' ? ' · تلقائي' : ''}</span></span>
              <span className="row">
                {t.status === 'done' ? <span className="badge green">منجزة ✓</span> : urgencyBadge(t.band, t.daysRemaining)}
                {t.status !== 'done' && (
                  <>
                    <button className="btn ghost small" onClick={async () => { await patch(`/tasks/${t.id}`, { status: 'done' }); toast('أُنجزت المهمة'); reload(); }}>إنجاز</button>
                    <button className="btn ghost small" onClick={async () => {
                      const until = prompt('تأجيل حتى (yyyy-mm-dd):', t.due_date);
                      if (until) { await patch(`/tasks/${t.id}`, { status: 'snoozed', snoozedUntil: until, dueDate: until }); reload(); }
                    }}>تأجيل</button>
                  </>
                )}
              </span>
            </div>
          ))}
        </div>
      )}

      {tab === 'documents' && (
        <div className="card">
          <div className="row spread"><h2>قائمة مستندات {TYPE_AR[c.type]}</h2>
            <button className="btn gold small" onClick={() => setModal('document')}>+ مستند</button></div>
          <div className="progress" style={{ marginBottom: 8 }}><div style={{ width: `${data.checklist.pct}%` }} /></div>
          <p className="muted">اكتمال {data.checklist.pct}٪ · إلزامي مكتمل {data.checklist.requiredDone}/{data.checklist.requiredTotal}
            {data.checklist.missingRequired.length > 0 && <> · ناقص: {data.checklist.missingRequired.join('، ')}</>}</p>
          {data.documents.map((doc: Row) => (
            <label key={doc.id} className="row" style={{ fontSize: 15, color: 'var(--ink)', margin: '6px 0' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={doc.done === 1}
                onChange={async (e) => { await patch(`/documents/${doc.id}`, { done: e.target.checked }); reload(); }} />
              <span style={{ textDecoration: doc.done ? 'line-through' : 'none' }}>{doc.name}</span>
              {doc.required === 1 && <span className="badge red">إلزامي</span>}
            </label>
          ))}
        </div>
      )}

      {tab === 'time' && (
        <div className="grid">
          <div className="card">
            <div className="row spread"><h2>قيود الوقت</h2>
              <span className="row">
                <span className="muted">غير مُفوتر: {data.unbilledTotals.billedMinutes} دقيقة = {fmtMoney(data.unbilledTotals.totalMinor, firm.currency)}</span>
                <button className="btn ghost small" disabled={!data.unbilledTotals.entries} onClick={async () => {
                  try {
                    const r = await post<Row>(`/cases/${id}/invoice`, {});
                    toast(`أُنشئت فاتورة ${r.invoice.code} بقيمة ${fmtMoney(r.invoice.total_minor, firm.currency)}`);
                    reload();
                  } catch (err) { toast((err as Error).message, true); }
                }}>إصدار فاتورة من الوقت</button>
                <button className="btn gold small" onClick={() => setModal('time')}>+ قيد وقت</button>
              </span></div>
            {data.timeEntries.length === 0 && <div className="empty">لا قيود وقت بعد</div>}
            <table>
              <thead><tr><th>التاريخ</th><th>المحامي</th><th>الوصف</th><th>دقائق</th><th>مُفوترة (تقريب 6د)</th><th>القيمة</th><th></th></tr></thead>
              <tbody>
                {data.timeEntries.map((t: Row) => (
                  <tr key={t.id}>
                    <td>{t.date}</td><td>{t.lawyer_name}</td><td>{t.description || '—'}
                      {t.billable !== 1 && <span className="badge"> غير قابل للفوترة</span>}
                      {t.invoice_id && <span className="badge green"> مُفوتر</span>}</td>
                    <td>{t.minutes}</td><td>{t.billed_minutes}</td>
                    <td>{fmtMoney(t.amount_minor, firm.currency)}</td>
                    <td>{!t.invoice_id && <button className="btn ghost small" onClick={async () => {
                      await del(`/time/${t.id}`); reload();
                    }}>حذف</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.invoices.length > 0 && (
            <div className="card"><h2>الفواتير</h2>
              {data.invoices.map((inv: Row) => (
                <div key={inv.id} className="row spread" style={{ padding: '5px 0' }}>
                  <span>{inv.code} · {inv.created_date} · {inv.billed_minutes} دقيقة</span>
                  <strong>{fmtMoney(inv.total_minor, firm.currency)}</strong>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'fees' && (
        <div className="grid">
          <div className="row spread"><h2 style={{ margin: 0 }}>اتفاقيات الأتعاب</h2>
            <button className="btn gold small" onClick={() => setModal('fee')}>+ اتفاقية أتعاب</button></div>
          {data.fees.length === 0 && <div className="card empty">لا اتفاقيات أتعاب بعد</div>}
          {data.fees.map((f: Row) => (
            <FeeCard key={f.id} fee={f} firm={firm} toast={toast} reload={reload} onReceipt={setReceipt} />
          ))}
        </div>
      )}

      {tab === 'timeline' && (
        <div className="card">
          <h2>الخط الزمني للقضية</h2>
          {data.events.length === 0 && <div className="empty">لا أحداث بعد</div>}
          {data.events.map((e: Row) => (
            <div key={e.id} className="row spread" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
              <span>{e.title}{e.detail && <span className="muted"> — {e.detail}</span>}</span>
              <span className="muted">{e.event_date}</span>
            </div>
          ))}
        </div>
      )}

      {modal === 'edit' && <CaseForm firm={firm} toast={toast} existing={c}
        onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'judgment' && <JudgmentForm caseId={id} firm={firm} toast={toast}
        onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'hearing' && <HearingForm caseId={id} defaultLawyer={c.lawyer_id} toast={toast}
        onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal?.startsWith('outcome:') && <OutcomeForm hearingId={Number(modal.split(':')[1])} toast={toast}
        onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'task' && <TaskForm caseId={id} toast={toast}
        onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'document' && <SimpleForm title="مستند إضافي" fields={[
        { key: 'name', label: 'اسم المستند', required: true },
        { key: 'required', label: 'إلزامي؟ (1 نعم / 0 لا)', type: 'number' },
      ]} onClose={() => setModal(null)} onSubmit={async (v) => {
        await post(`/cases/${id}/documents`, { name: v.name, required: v.required === '1' });
        setModal(null); reload();
      }} toast={toast} />}
      {modal === 'time' && <TimeForm caseId={id} defaultLawyer={c.lawyer_id} toast={toast}
        onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'fee' && <FeeForm caseId={id} firm={firm} toast={toast}
        onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {receipt && <ReceiptModal receipt={receipt} firm={firm} onClose={() => setReceipt(null)} />}
      {printHearing && (
        <div className="print-area" style={{ display: 'none' }}>
          <h1>ورقة جلسة — {firm.name}</h1>
          <p>القضية: {c.title} ({c.number}) · الموكل: {c.client_name} · الخصم: {c.opponent}</p>
          <p>المحكمة: {c.court} · القاعة: {printHearing.courtroom} · التاريخ: {printHearing.date} ·
            الوقت: {fmtTime(printHearing.start_min)} · المحامي: {printHearing.lawyer_name}</p>
          <p>الغرض: {printHearing.purpose}</p>
          <p>ملاحظات الجلسة:</p>
          <div style={{ border: '1px solid #999', height: 220 }} />
          <p className="muted">طُبعت من قانون Qanun — بيانات داخلية للمكتب</p>
        </div>
      )}
      <button className="btn ghost small no-print" style={{ justifySelf: 'start' }} onClick={() => go({ name: 'cases' })}>
        ← كل القضايا
      </button>
    </div>
  );
}

function FeeCard({ fee, firm, toast, reload, onReceipt }: {
  fee: Row; firm: Row; toast: Toast; reload: () => void; onReceipt: (r: Row) => void;
}) {
  const [payAmount, setPayAmount] = useState('');
  const [awarded, setAwarded] = useState(String(fee.awardedMinor / 100 || ''));
  return (
    <div className="card">
      <div className="row spread">
        <strong>{FEE_KIND_AR[fee.kind]} — {fee.caseTitle}</strong>
        <span className="muted">{fee.clientName}</span>
      </div>
      <div className="row" style={{ margin: '8px 0' }}>
        <span>الإجمالي <strong>{fmtMoney(fee.totalMinor, firm.currency)}</strong></span>
        <span>المدفوع <strong style={{ color: 'var(--green)' }}>{fmtMoney(fee.paidMinor, firm.currency)}</strong></span>
        <span>المتبقي <strong>{fmtMoney(fee.balanceMinor, firm.currency)}</strong></span>
        {fee.aging.totalOverdue > 0 && <span className="badge red">متأخر {fmtMoney(fee.aging.totalOverdue, firm.currency)}</span>}
        {fee.kind === 'fixed_success' && (
          <span className="muted">نسبة نجاح {fee.successPct}٪ · المحكوم به {fmtMoney(fee.awardedMinor, firm.currency)}
            {' '}· أتعاب النجاح {fmtMoney(fee.successFeeMinor, firm.currency)}</span>
        )}
      </div>
      {fee.installments.length > 0 && (
        <table>
          <thead><tr><th>#</th><th>الاستحقاق</th><th>القسط</th><th>المدفوع منه</th><th>المتبقي</th><th>الحالة</th></tr></thead>
          <tbody>
            {fee.installments.map((i: Row) => (
              <tr key={i.seq}>
                <td>{i.seq}</td><td>{i.dueDate}</td>
                <td>{fmtMoney(i.amountMinor, firm.currency)}</td>
                <td>{fmtMoney(i.paidMinor, firm.currency)}</td>
                <td>{fmtMoney(i.remainingMinor, firm.currency)}</td>
                <td>{i.status === 'paid' ? <span className="badge green">مسدد</span>
                  : i.status === 'overdue' ? <span className="badge red">متأخر</span>
                  : i.status === 'partial' ? <span className="badge amber">جزئي</span>
                  : <span className="badge navy">قادم</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {fee.payments.length > 0 && (
        <div style={{ marginTop: 8 }}>
          {fee.payments.map((p: Row) => (
            <div key={p.id} className="row spread" style={{ padding: '4px 0' }}>
              <span className="muted">إيصال {p.receipt_code} · {p.paid_date} · {p.method}</span>
              <span className="row"><strong>{fmtMoney(p.amount_minor, firm.currency)}</strong>
                <button className="btn ghost small" onClick={async () => {
                  onReceipt(await api<Row>(`/receipts/${p.receipt_code}`));
                }}>إيصال QR 🖨</button></span>
            </div>
          ))}
        </div>
      )}
      <div className="row" style={{ marginTop: 12 }}>
        <input style={{ maxWidth: 180 }} type="number" min="0" step="0.01" placeholder={`مبلغ الدفعة (${firm.currency})`}
          value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
        <button className="btn gold small" onClick={async () => {
          try {
            const r = await post<Row>(`/fees/${fee.id}/payments`, { amountMinor: toMinor(payAmount) });
            toast(`سُجلت الدفعة — إيصال ${r.payment.receipt_code}`);
            setPayAmount(''); reload();
            onReceipt({ payment: { ...r.payment, case_title: fee.caseTitle, client_name: fee.clientName }, qr: r.qr, firm });
          } catch (err) { toast((err as Error).message, true); }
        }}>تسجيل دفعة</button>
        {fee.kind === 'fixed_success' && (
          <>
            <input style={{ maxWidth: 200 }} type="number" min="0" step="0.01" placeholder="المبلغ المحكوم به"
              value={awarded} onChange={(e) => setAwarded(e.target.value)} />
            <button className="btn ghost small" onClick={async () => {
              await put(`/fees/${fee.id}`, { awardedMinor: toMinor(awarded) });
              toast('حُسبت أتعاب النجاح'); reload();
            }}>حساب نسبة النجاح</button>
          </>
        )}
      </div>
    </div>
  );
}

function ReceiptModal({ receipt, firm, onClose }: { receipt: Row; firm: Row; onClose: () => void }) {
  const p = receipt.payment;
  return (
    <Modal title="إيصال قبض أتعاب" onClose={onClose}>
      <div className="print-area" style={{ textAlign: 'center' }}>
        <h2 style={{ color: 'var(--navy)' }}>{receipt.firm?.name || firm.name} ⚖</h2>
        <p>إيصال رقم <strong dir="ltr">{p.receipt_code}</strong> · التاريخ {p.paid_date}</p>
        <p>استلمنا من: <strong>{p.client_name || '—'}</strong></p>
        <p>عن قضية: {p.case_title || '—'}</p>
        <p style={{ fontSize: 22 }}>المبلغ: <strong>{fmtMoney(p.amount_minor, receipt.firm?.currency || firm.currency)}</strong></p>
        {receipt.qr && <img src={receipt.qr} alt="QR" width={180} height={180} />}
        <p className="muted">إيصال إلكتروني من نظام قانون Qanun</p>
      </div>
      <button className="btn gold no-print" style={{ width: '100%' }} onClick={() => window.print()}>طباعة الإيصال 🖨</button>
    </Modal>
  );
}

function JudgmentForm({ caseId, firm, toast, onClose, onSaved }: {
  caseId: number; firm: Row; toast: Toast; onClose: () => void; onSaved: () => void;
}) {
  const [form, setForm] = useState({
    judgmentDate: todayIso(), appealDays: String(firm.appealPresets?.[1] ?? 30),
    mode: 'calendar', outcome: '',
  });
  const [preview, setPreview] = useState<Row | null>(null);
  const calc = async () => {
    try {
      setPreview(await post<Row>('/deadline/calc', {
        from: form.judgmentDate, days: Number(form.appealDays), mode: form.mode,
      }));
    } catch (err) { toast((err as Error).message, true); }
  };
  useEffect(() => { void calc(); }, [form.judgmentDate, form.appealDays, form.mode]);
  return (
    <Modal title="تسجيل حكم + مهلة استئناف تلقائية" onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        try {
          const r = await post<Row>(`/cases/${caseId}/judgment`, {
            judgmentDate: form.judgmentDate, appealDays: Number(form.appealDays),
            mode: form.mode, outcome: form.outcome || undefined,
          });
          toast(`أُنشئت مهلة الاستئناف حتى ${r.deadline.deadline}`);
          onSaved();
        } catch (err) { toast((err as Error).message, true); }
      }}>
        <label>تاريخ صدور الحكم</label>
        <input type="date" required value={form.judgmentDate} onChange={(e) => setForm({ ...form, judgmentDate: e.target.value })} />
        <label>مهلة الاستئناف (أيام)</label>
        <div className="row">
          {(firm.appealPresets ?? [15, 30, 60]).map((p: number) => (
            <button type="button" key={p} className={`btn small ${form.appealDays === String(p) ? 'gold' : 'ghost'}`}
              onClick={() => setForm({ ...form, appealDays: String(p) })}>{p} يوم</button>
          ))}
          <input style={{ maxWidth: 110 }} type="number" min="1" value={form.appealDays}
            onChange={(e) => setForm({ ...form, appealDays: e.target.value })} />
        </div>
        <label>طريقة الحساب</label>
        <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
          <option value="calendar">أيام تقويمية (تُرحَّل لليوم القضائي التالي إن وقعت بعطلة)</option>
          <option value="court">أيام محكمة (تستثني العطلة الأسبوعية وعطل المكتب)</option>
        </select>
        <label>نتيجة الحكم</label>
        <select value={form.outcome} onChange={(e) => setForm({ ...form, outcome: e.target.value })}>
          <option value="">— غير محددة —</option>
          {Object.entries(OUTCOME_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {preview && (
          <div className="card" style={{ marginTop: 14, textAlign: 'center' }}>
            آخر يوم للاستئناف: <strong style={{ fontSize: 20 }}>{preview.deadline}</strong>
            {preview.rolled && <div className="muted">رُحّلت من {preview.rawDeadline} لوقوعها في عطلة</div>}
            <div>{urgencyBadge(preview.band, preview.daysRemaining)}</div>
          </div>
        )}
        <div className="disclaimer" style={{ marginTop: 12 }}>{DISCLAIMER}</div>
        <button className="btn gold" style={{ width: '100%', marginTop: 14 }}>تسجيل الحكم وإنشاء المهلة</button>
      </form>
    </Modal>
  );
}

function HearingForm({ caseId, defaultLawyer, toast, onClose, onSaved }: {
  caseId?: number; defaultLawyer?: number; toast: Toast; onClose: () => void; onSaved: () => void;
}) {
  const [cases] = useLoad(() => api<Row>('/cases'), [], toast);
  const [lawyers] = useLoad(() => api<Row>('/lawyers'), [], toast);
  const [form, setForm] = useState({
    caseId: caseId ? String(caseId) : '', lawyerId: defaultLawyer ? String(defaultLawyer) : '',
    date: todayIso(), time: '09:00', durationMin: '60', courtroom: '', purpose: '',
  });
  const [conflict, setConflict] = useState<Row | null>(null);
  const submit = async (e: FormEvent, override?: { date: string; startMin: number }) => {
    e.preventDefault();
    try {
      await post('/hearings', {
        caseId: Number(form.caseId), lawyerId: Number(form.lawyerId),
        date: override?.date ?? form.date,
        startMin: override?.startMin ?? timeToMin(form.time),
        durationMin: Number(form.durationMin), courtroom: form.courtroom, purpose: form.purpose,
      });
      toast('جُدولت الجلسة');
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflict(err.data);
        toast(err.message, true);
      } else toast((err as Error).message, true);
    }
  };
  return (
    <Modal title="جلسة جديدة" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        {!caseId && (
          <>
            <label>القضية *</label>
            <select required value={form.caseId} onChange={(e) => setForm({ ...form, caseId: e.target.value })}>
              <option value="">— اختر القضية —</option>
              {(cases?.cases ?? []).map((c: Row) => <option key={c.id} value={c.id}>{c.title} — {c.client_name}</option>)}
            </select>
          </>
        )}
        <label>المحامي *</label>
        <select required value={form.lawyerId} onChange={(e) => setForm({ ...form, lawyerId: e.target.value })}>
          <option value="">— اختر المحامي —</option>
          {(lawyers?.lawyers ?? []).map((l: Row) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <div className="grid cols-2">
          <div><label>التاريخ</label>
            <input type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></div>
          <div><label>الوقت</label>
            <input type="time" required value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} /></div>
          <div><label>المدة (دقيقة)</label>
            <input type="number" min="15" step="15" value={form.durationMin} onChange={(e) => setForm({ ...form, durationMin: e.target.value })} /></div>
          <div><label>القاعة</label>
            <input value={form.courtroom} onChange={(e) => setForm({ ...form, courtroom: e.target.value })} placeholder="قاعة 3" /></div>
        </div>
        <label>الغرض</label>
        <input value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} placeholder="مرافعة / سماع شهود…" />
        {conflict && (
          <div className="disclaimer" style={{ marginTop: 12 }}>
            <strong>{String(conflict.error)}</strong>
            <div>مواعيد بديلة متاحة:</div>
            <div className="row" style={{ marginTop: 6 }}>
              {(conflict.suggestions as Row[]).map((s, i) => (
                <button type="button" key={i} className="btn ghost small"
                  onClick={(e) => void submit(e as unknown as FormEvent, { date: s.date, startMin: s.startMin })}>
                  {s.date} · {s.start}
                </button>
              ))}
            </div>
          </div>
        )}
        <button className="btn gold" style={{ width: '100%', marginTop: 14 }}>جدولة الجلسة</button>
      </form>
    </Modal>
  );
}

function OutcomeForm({ hearingId, toast, onClose, onSaved }: {
  hearingId: number; toast: Toast; onClose: () => void; onSaved: () => void;
}) {
  const [form, setForm] = useState({ outcome: 'adjourned', notes: '', nextDate: '', nextTime: '09:00' });
  return (
    <Modal title="تسجيل نتيجة الجلسة" onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        try {
          const r = await post<Row>(`/hearings/${hearingId}/outcome`, {
            outcome: form.outcome, notes: form.notes,
            nextDate: form.nextDate || undefined,
            nextStartMin: form.nextDate ? timeToMin(form.nextTime) : undefined,
          });
          toast(r.nextHearing ? 'سُجلت النتيجة وجُدولت الجلسة التالية' : 'سُجلت نتيجة الجلسة');
          onSaved();
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            toast(`${err.message} — بدائل: ${(err.data.suggestions as Row[]).map((s) => `${s.date} ${s.start}`).join('، ')}`, true);
            onSaved();
          } else toast((err as Error).message, true);
        }
      }}>
        <label>النتيجة</label>
        <select value={form.outcome} onChange={(e) => setForm({ ...form, outcome: e.target.value })}>
          {Object.entries(HEARING_OUTCOME_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label>ملاحظات</label>
        <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        <div className="grid cols-2">
          <div><label>الجلسة التالية (اختياري)</label>
            <input type="date" value={form.nextDate} onChange={(e) => setForm({ ...form, nextDate: e.target.value })} /></div>
          <div><label>وقتها</label>
            <input type="time" value={form.nextTime} onChange={(e) => setForm({ ...form, nextTime: e.target.value })} /></div>
        </div>
        <button className="btn gold" style={{ width: '100%', marginTop: 14 }}>حفظ النتيجة</button>
      </form>
    </Modal>
  );
}

function TaskForm({ caseId, toast, onClose, onSaved }: {
  caseId: number; toast: Toast; onClose: () => void; onSaved: () => void;
}) {
  const [form, setForm] = useState({ title: '', dueDate: todayIso(), kind: 'task', priority: 'normal' });
  return (
    <Modal title="مهمة / موعد نهائي" onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        try { await post('/tasks', { ...form, caseId }); toast('أُضيفت المهمة'); onSaved(); }
        catch (err) { toast((err as Error).message, true); }
      }}>
        <label>العنوان *</label>
        <input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        <div className="grid cols-2">
          <div><label>تاريخ الاستحقاق</label>
            <input type="date" required value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} /></div>
          <div><label>النوع</label>
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              <option value="task">مهمة</option><option value="deadline">موعد نهائي</option>
              <option value="appeal_deadline">مهلة استئناف</option>
            </select></div>
          <div><label>الأولوية</label>
            <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
              <option value="low">منخفضة</option><option value="normal">عادية</option><option value="high">عالية</option>
            </select></div>
        </div>
        <button className="btn gold" style={{ width: '100%', marginTop: 14 }}>إضافة</button>
      </form>
    </Modal>
  );
}

function TimeForm({ caseId, defaultLawyer, toast, onClose, onSaved }: {
  caseId: number; defaultLawyer?: number; toast: Toast; onClose: () => void; onSaved: () => void;
}) {
  const [lawyers] = useLoad(() => api<Row>('/lawyers'), [], toast);
  const [form, setForm] = useState({
    lawyerId: defaultLawyer ? String(defaultLawyer) : '', date: todayIso(),
    minutes: '60', description: '', billable: true,
  });
  return (
    <Modal title="قيد وقت" onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        try {
          const r = await post<Row>(`/cases/${caseId}/time`, {
            lawyerId: Number(form.lawyerId), date: form.date,
            minutes: Number(form.minutes), description: form.description, billable: form.billable,
          });
          toast(`سُجل الوقت — يُفوتر ${r.billedMinutes} دقيقة بعد تقريب 6 دقائق`);
          onSaved();
        } catch (err) { toast((err as Error).message, true); }
      }}>
        <label>المحامي *</label>
        <select required value={form.lawyerId} onChange={(e) => setForm({ ...form, lawyerId: e.target.value })}>
          <option value="">— اختر المحامي —</option>
          {(lawyers?.lawyers ?? []).map((l: Row) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <div className="grid cols-2">
          <div><label>التاريخ</label>
            <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></div>
          <div><label>الدقائق</label>
            <input type="number" min="1" required value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} /></div>
        </div>
        <label>الوصف</label>
        <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="صياغة مذكرة / حضور جلسة…" />
        <label className="row" style={{ color: 'var(--ink)', fontSize: 15 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={form.billable}
            onChange={(e) => setForm({ ...form, billable: e.target.checked })} /> قابل للفوترة
        </label>
        <button className="btn gold" style={{ width: '100%', marginTop: 14 }}>تسجيل الوقت</button>
      </form>
    </Modal>
  );
}

function FeeForm({ caseId, firm, toast, onClose, onSaved }: {
  caseId: number; firm: Row; toast: Toast; onClose: () => void; onSaved: () => void;
}) {
  const [form, setForm] = useState({
    kind: 'fixed', fixed: '', hourlyRate: '', successPct: '10', awarded: '',
    installmentsCount: '3', firstDueDate: todayIso(),
  });
  return (
    <Modal title="اتفاقية أتعاب جديدة" onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        try {
          await post(`/cases/${caseId}/fees`, {
            kind: form.kind, fixedMinor: toMinor(form.fixed),
            hourlyRateMinor: toMinor(form.hourlyRate), successPct: Number(form.successPct),
            awardedMinor: toMinor(form.awarded),
            installmentsCount: Number(form.installmentsCount), firstDueDate: form.firstDueDate,
          });
          toast('أُنشئت اتفاقية الأتعاب وجدول الأقساط');
          onSaved();
        } catch (err) { toast((err as Error).message, true); }
      }}>
        <label>نوع الأتعاب</label>
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
          {Object.entries(FEE_KIND_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {form.kind !== 'hourly' && (
          <><label>المبلغ المقطوع ({firm.currency})</label>
          <input type="number" min="0" step="0.01" value={form.fixed} onChange={(e) => setForm({ ...form, fixed: e.target.value })} /></>
        )}
        {form.kind === 'hourly' && (
          <><label>سعر الساعة ({firm.currency})</label>
          <input type="number" min="0" step="0.01" value={form.hourlyRate} onChange={(e) => setForm({ ...form, hourlyRate: e.target.value })} /></>
        )}
        {form.kind === 'fixed_success' && (
          <div className="grid cols-2">
            <div><label>نسبة النجاح ٪</label>
              <input type="number" min="0" max="100" step="0.5" value={form.successPct} onChange={(e) => setForm({ ...form, successPct: e.target.value })} /></div>
            <div><label>المحكوم به (إن عُرف)</label>
              <input type="number" min="0" step="0.01" value={form.awarded} onChange={(e) => setForm({ ...form, awarded: e.target.value })} /></div>
          </div>
        )}
        {form.kind !== 'hourly' && (
          <div className="grid cols-2">
            <div><label>عدد الأقساط الشهرية</label>
              <input type="number" min="1" max="60" value={form.installmentsCount} onChange={(e) => setForm({ ...form, installmentsCount: e.target.value })} /></div>
            <div><label>استحقاق القسط الأول</label>
              <input type="date" value={form.firstDueDate} onChange={(e) => setForm({ ...form, firstDueDate: e.target.value })} /></div>
          </div>
        )}
        <button className="btn gold" style={{ width: '100%', marginTop: 14 }}>إنشاء الاتفاقية</button>
      </form>
    </Modal>
  );
}

function SimpleForm({ title, fields, onClose, onSubmit, toast }: {
  title: string;
  fields: { key: string; label: string; type?: string; required?: boolean }[];
  onClose: () => void; onSubmit: (v: Record<string, string>) => Promise<void>; toast: Toast;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        try { await onSubmit(values); } catch (err) { toast((err as Error).message, true); }
      }}>
        {fields.map((f) => (
          <div key={f.key}>
            <label>{f.label}</label>
            <input type={f.type || 'text'} required={f.required} value={values[f.key] || ''}
              onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
          </div>
        ))}
        <button className="btn gold" style={{ width: '100%', marginTop: 14 }}>حفظ</button>
      </form>
    </Modal>
  );
}

function Calendar({ go, toast }: { firm: Row; go: (v: View) => void; toast: Toast }) {
  const [weekStart, setWeekStart] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - d.getDay());
    return d;
  });
  const [showNew, setShowNew] = useState(false);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + i);
    return d;
  });
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const [data, reload] = useLoad(
    () => api<Row>(`/hearings?from=${iso(days[0])}&to=${iso(days[6])}`), [iso(days[0])], toast);
  const [tasks] = useLoad(() => api<Row>('/tasks'), [], toast);
  const shift = (n: number) => {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + n * 7);
    setWeekStart(d);
  };
  return (
    <div className="grid">
      <div className="row spread">
        <div><h1>تقويم الجلسات</h1><p className="muted">أسبوع {iso(days[0])} ← {iso(days[6])}</p></div>
        <div className="row">
          <button className="btn ghost small" onClick={() => shift(-1)}>الأسبوع السابق</button>
          <button className="btn ghost small" onClick={() => shift(1)}>الأسبوع التالي</button>
          <button className="btn gold small" onClick={() => setShowNew(true)}>+ جلسة</button>
        </div>
      </div>
      <div className="week">
        {days.map((d) => {
          const date = iso(d);
          const dayHearings = (data?.hearings ?? []).filter((h: Row) => h.date === date);
          return (
            <div key={date} className={`day${date === todayIso() ? ' today' : ''}`}>
              <h4>{DAY_AR[d.getDay()]} {date.slice(5)}</h4>
              {dayHearings.length === 0 && <div className="muted">—</div>}
              {dayHearings.map((h: Row) => (
                <div key={h.id} className="hearing-chip" style={{ borderInlineStart: `3px solid ${h.lawyer_color || '#c9a227'}` }}>
                  <strong>{fmtTime(h.start_min)}</strong>{' '}
                  <a href="#" onClick={(e) => { e.preventDefault(); go({ name: 'case', id: h.case_id }); }}>{h.case_title}</a>
                  <div className="muted">{h.lawyer_name} · {h.courtroom}</div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <div className="card">
        <h2>كل المواعيد والمهام المفتوحة</h2>
        {(tasks?.tasks ?? []).filter((t: Row) => t.status !== 'done').length === 0 &&
          <div className="empty">لا مواعيد مفتوحة</div>}
        {(tasks?.tasks ?? []).filter((t: Row) => t.status !== 'done').map((t: Row) => (
          <div key={t.id} className="row spread" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
            <span>{t.kind === 'appeal_deadline' ? '⚖ ' : ''}{t.title}
              {t.case_title && <span className="muted"> · {t.case_title}</span>}
              {t.lawyer_name && <span className="muted"> · {t.lawyer_name}</span>}</span>
            <span className="row"><strong>{t.due_date}</strong>{urgencyBadge(t.band, t.daysRemaining)}
              <button className="btn ghost small" onClick={async () => {
                await patch(`/tasks/${t.id}`, { status: 'done' }); toast('أُنجزت'); reload();
              }}>إنجاز</button></span>
          </div>
        ))}
      </div>
      {showNew && <HearingForm toast={toast} onClose={() => setShowNew(false)}
        onSaved={() => { setShowNew(false); reload(); }} />}
    </div>
  );
}

function Clients({ go, toast }: { go: (v: View) => void; toast: Toast }) {
  const [q, setQ] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [data, reload] = useLoad(() => api<Row>(`/clients?q=${encodeURIComponent(q)}`), [q], toast);
  return (
    <div className="grid">
      <div className="row spread">
        <div><h1>الموكلون</h1><p className="muted">أرقام الهوية مقنّعة — يُحفظ آخر 4 أرقام فقط</p></div>
        <button className="btn gold" onClick={() => setShowNew(true)}>+ موكل جديد</button>
      </div>
      <input style={{ maxWidth: 340 }} placeholder="ابحث بالاسم (يتجاهل الهمزات والتاء المربوطة) أو الهاتف…"
        value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="card">
        {!data && <div className="empty">جارٍ التحميل…</div>}
        {data && data.clients.length === 0 && <div className="empty">لا موكلين مطابقين</div>}
        {data && data.clients.length > 0 && (
          <table>
            <thead><tr><th>الاسم</th><th>النوع</th><th>الهاتف</th><th>الهوية</th><th>رمز البوابة</th><th>القضايا</th></tr></thead>
            <tbody>
              {data.clients.map((c: Row) => (
                <tr key={c.id}>
                  <td><a href="#" onClick={(e) => { e.preventDefault(); go({ name: 'client', id: c.id }); }}>
                    <strong>{c.name}</strong></a></td>
                  <td>{c.kind === 'company' ? 'شركة' : 'فرد'}</td>
                  <td dir="ltr" style={{ textAlign: 'right' }}>{c.phone_norm || c.phone || '—'}</td>
                  <td>{c.id_last4 ? `••••${c.id_last4}` : '—'}</td>
                  <td dir="ltr" style={{ textAlign: 'right' }}>{c.code}</td>
                  <td>{c.open_cases} مفتوحة / {c.cases_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {showNew && <ClientForm toast={toast} onClose={() => setShowNew(false)}
        onSaved={() => { setShowNew(false); reload(); }} />}
    </div>
  );
}

function ClientForm({ toast, onClose, onSaved, existing }: {
  toast: Toast; onClose: () => void; onSaved: () => void; existing?: Row;
}) {
  const [form, setForm] = useState({
    kind: existing?.kind ?? 'individual', name: existing?.name ?? '', phone: existing?.phone ?? '',
    email: existing?.email ?? '', nationalId: '', address: existing?.address ?? '', notes: existing?.notes ?? '',
  });
  return (
    <Modal title={existing ? 'تعديل موكل' : 'موكل جديد'} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        try {
          if (existing) await put(`/clients/${existing.id}`, form);
          else await post('/clients', form);
          toast('حُفظ الموكل');
          onSaved();
        } catch (err) { toast((err as Error).message, true); }
      }}>
        <label>النوع</label>
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
          <option value="individual">فرد</option><option value="company">شركة</option>
        </select>
        <label>الاسم *</label>
        <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <div className="grid cols-2">
          <div><label>الهاتف</label>
            <input dir="ltr" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="0599…" /></div>
          <div><label>البريد</label>
            <input dir="ltr" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
          <div><label>رقم الهوية/السجل (يُحفظ آخر 4 فقط 🔒)</label>
            <input dir="ltr" value={form.nationalId} onChange={(e) => setForm({ ...form, nationalId: e.target.value })}
              placeholder={existing?.id_last4 ? `••••${existing.id_last4}` : ''} /></div>
          <div><label>العنوان</label>
            <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
        </div>
        <label>ملاحظات</label>
        <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        <button className="btn gold" style={{ width: '100%', marginTop: 14 }}>حفظ الموكل</button>
      </form>
    </Modal>
  );
}

function ClientDetail({ id, firm, go, toast }: { id: number; firm: Row; go: (v: View) => void; toast: Toast }) {
  const [data, reload] = useLoad(() => api<Row>(`/clients/${id}`), [id], toast);
  const [edit, setEdit] = useState(false);
  const [receipt, setReceipt] = useState<Row | null>(null);
  if (!data) return <div className="empty">جارٍ التحميل…</div>;
  const c = data.client;
  const balance = data.fees.reduce((s: number, f: Row) => s + f.balanceMinor, 0);
  return (
    <div className="grid">
      <div className="row spread">
        <div>
          <h1>{c.name}</h1>
          <p className="muted">{c.kind === 'company' ? 'شركة' : 'فرد'} · <span dir="ltr">{c.phone_norm || c.phone}</span>
            {c.id_last4 && <> · هوية ••••{c.id_last4}</>} · رمز بوابة الموكل: <strong dir="ltr">{c.code}</strong></p>
          <p className="muted">رابط البوابة: <span dir="ltr">{window.location.origin}/client/{firm.slug}</span>
            {' '}(يُدخل الموكل هاتفه ورمزه)</p>
        </div>
        <div className="row">
          <span className="badge navy">المتبقي {fmtMoney(balance, firm.currency)}</span>
          <button className="btn ghost small" onClick={() => setEdit(true)}>تعديل</button>
        </div>
      </div>
      <div className="card">
        <h2>قضايا الموكل</h2>
        {data.cases.length === 0 && <div className="empty">لا قضايا بعد</div>}
        {data.cases.map((k: Row) => (
          <div key={k.id} className="row spread" style={{ padding: '7px 0', borderBottom: '1px solid var(--line)' }}>
            <a href="#" onClick={(e) => { e.preventDefault(); go({ name: 'case', id: k.id }); }}>
              <strong>{k.title}</strong></a>
            <span className="muted">{k.number} · {TYPE_AR[k.type]} · {k.lawyer_name || ''}</span>
            <span className="badge navy">{STAGE_AR[k.stage]}</span>
          </div>
        ))}
      </div>
      {data.fees.map((f: Row) => (
        <FeeCard key={f.id} fee={f} firm={firm} toast={toast} reload={reload} onReceipt={setReceipt} />
      ))}
      {edit && <ClientForm existing={c} toast={toast} onClose={() => setEdit(false)}
        onSaved={() => { setEdit(false); reload(); }} />}
      {receipt && <ReceiptModal receipt={receipt} firm={firm} onClose={() => setReceipt(null)} />}
      <button className="btn ghost small" style={{ justifySelf: 'start' }} onClick={() => go({ name: 'clients' })}>
        ← كل الموكلين
      </button>
    </div>
  );
}

function Fees({ firm, go, toast }: { firm: Row; go: (v: View) => void; toast: Toast }) {
  const [data, reload] = useLoad(() => api<Row>('/fees'), [], toast);
  const [receipt, setReceipt] = useState<Row | null>(null);
  if (!data) return <div className="empty">جارٍ التحميل…</div>;
  const fees: Row[] = data.fees;
  const aging = fees.reduce((acc: Row, f: Row) => {
    for (const k of ['current', 'd1_30', 'd31_60', 'd61_90', 'over90', 'totalOverdue']) acc[k] += f.aging[k];
    return acc;
  }, { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over90: 0, totalOverdue: 0 });
  return (
    <div className="grid">
      <div><h1>الأتعاب والتحصيل</h1>
        <p className="muted">كل اتفاقيات المكتب — تُوزع الدفعات على الأقساط الأقدم أولًا</p></div>
      <div className="grid cols-4">
        <div className="card stat"><div className="num">{fmtMoney(fees.reduce((s, f) => s + f.totalMinor, 0), firm.currency)}</div><div className="lbl">إجمالي الأتعاب</div></div>
        <div className="card stat"><div className="num" style={{ color: 'var(--green)' }}>{fmtMoney(fees.reduce((s, f) => s + f.paidMinor, 0), firm.currency)}</div><div className="lbl">المُحصّل</div></div>
        <div className="card stat"><div className="num">{fmtMoney(fees.reduce((s, f) => s + f.balanceMinor, 0), firm.currency)}</div><div className="lbl">المتبقي</div></div>
        <div className="card stat"><div className="num" style={{ color: 'var(--red)' }}>{fmtMoney(aging.totalOverdue, firm.currency)}</div><div className="lbl">المتأخر</div></div>
      </div>
      <div className="card">
        <h2>تقادم المتأخرات (Aging)</h2>
        <div className="row">
          <span className="badge green">جارٍ {fmtMoney(aging.current, firm.currency)}</span>
          <span className="badge amber">1–30 يوم {fmtMoney(aging.d1_30, firm.currency)}</span>
          <span className="badge amber">31–60 {fmtMoney(aging.d31_60, firm.currency)}</span>
          <span className="badge red">61–90 {fmtMoney(aging.d61_90, firm.currency)}</span>
          <span className="badge red">أكثر من 90 {fmtMoney(aging.over90, firm.currency)}</span>
        </div>
      </div>
      {fees.length === 0 && <div className="card empty">لا اتفاقيات أتعاب — افتح قضية وأضف اتفاقية من تبويب الأتعاب</div>}
      {fees.map((f) => (
        <div key={f.id}>
          <FeeCard fee={f} firm={firm} toast={toast} reload={reload} onReceipt={setReceipt} />
          <button className="btn ghost small" style={{ marginTop: 6 }} onClick={() => go({ name: 'case', id: f.caseId })}>
            فتح القضية ←
          </button>
        </div>
      ))}
      {receipt && <ReceiptModal receipt={receipt} firm={firm} onClose={() => setReceipt(null)} />}
    </div>
  );
}

function Reports({ toast }: { toast: Toast }) {
  const [auditData] = useLoad(() => api<Row>('/audit'), [], toast);
  const [notifications] = useLoad(() => api<Row>('/notifications'), [], toast);
  const dl = async (path: string, name: string) => {
    try { await downloadCsv(path, name); toast('نُزّل التقرير'); }
    catch (err) { toast((err as Error).message, true); }
  };
  return (
    <div className="grid">
      <div><h1>التقارير</h1><p className="muted">ملفات CSV بترميز UTF-8 مع BOM — تفتح في Excel بالعربية مباشرة</p></div>
      <div className="grid cols-3">
        <div className="card feature"><h3>تقرير القضايا</h3>
          <p className="muted">كل القضايا بمراحلها وأعمارها ونتائجها وتواريخ تقادمها.</p>
          <button className="btn gold small" onClick={() => void dl('/reports/cases.csv', 'qanun-cases.csv')}>تنزيل CSV</button></div>
        <div className="card feature"><h3>تقرير التحصيل</h3>
          <p className="muted">الأتعاب والمدفوع والمتبقي والمتأخر لكل اتفاقية.</p>
          <button className="btn gold small" onClick={() => void dl('/reports/collections.csv', 'qanun-collections.csv')}>تنزيل CSV</button></div>
        <div className="card feature"><h3>إحصاءات مجهولة 🔒</h3>
          <p className="muted">مجاميع فقط — بلا أسماء موكلين أو عناوين قضايا. آمن للمشاركة والتسويق.</p>
          <button className="btn gold small" onClick={() => void dl('/reports/stats.csv', 'qanun-stats-anonymized.csv')}>تنزيل CSV</button></div>
      </div>
      <div className="grid cols-2">
        <div className="card">
          <h2>سجل التدقيق</h2>
          {(auditData?.audit ?? []).slice(0, 20).map((a: Row) => (
            <div key={a.id} className="row spread" style={{ padding: '4px 0', borderBottom: '1px solid var(--line)' }}>
              <span>{a.action} <span className="muted">{a.detail}</span></span>
              <span className="muted">{a.created_at}</span>
            </div>
          ))}
          {(auditData?.audit ?? []).length === 0 && <div className="empty">لا سجلات بعد</div>}
        </div>
        <div className="card">
          <h2>سجل الإشعارات</h2>
          <p className="muted">قناة «log» فقط في هذه النسخة — واتساب/SMS قابلة للتوصيل لاحقًا وغير موصلة حاليًا.</p>
          {(notifications?.notifications ?? []).slice(0, 20).map((n: Row) => (
            <div key={n.id} className="row spread" style={{ padding: '4px 0', borderBottom: '1px solid var(--line)' }}>
              <span>{n.message}</span><span className="muted">{n.created_at}</span>
            </div>
          ))}
          {(notifications?.notifications ?? []).length === 0 && <div className="empty">لا إشعارات بعد</div>}
        </div>
      </div>
    </div>
  );
}

function Settings({ firm, setFirm, toast }: { firm: Row; setFirm: (f: Row) => void; toast: Toast }) {
  const [form, setForm] = useState({
    name: firm.name, city: firm.city || '', currency: firm.currency,
    weekendDays: (firm.weekendDays ?? [5, 6]) as number[],
    holidays: ((firm.holidays ?? []) as string[]).join('\n'),
    appealPresets: ((firm.appealPresets ?? [15, 30, 60]) as number[]).join(', '),
  });
  const [lawyers, reloadLawyers] = useLoad(() => api<Row>('/lawyers'), [], toast);
  const [lawyerForm, setLawyerForm] = useState<Row | null>(null);
  const [calc, setCalc] = useState({ from: todayIso(), days: '30', mode: 'court' });
  const [calcResult, setCalcResult] = useState<Row | null>(null);
  const toggleDay = (d: number) => setForm({
    ...form,
    weekendDays: form.weekendDays.includes(d)
      ? form.weekendDays.filter((x) => x !== d) : [...form.weekendDays, d].sort(),
  });
  return (
    <div className="grid">
      <div><h1>الإعدادات</h1><p className="muted">بيانات المكتب وقواعد حساب المواعيد والمحامون</p></div>
      <div className="grid cols-2">
        <form className="card" onSubmit={async (e) => {
          e.preventDefault();
          try {
            const r = await put<Row>('/me', {
              name: form.name, city: form.city, currency: form.currency,
              weekendDays: form.weekendDays,
              holidays: form.holidays.split('\n').map((s) => s.trim()).filter(Boolean),
              appealPresets: form.appealPresets.split(',').map((s) => Number(s.trim())).filter((n) => n > 0),
            });
            setFirm(r.firm);
            toast('حُفظت إعدادات المكتب');
          } catch (err) { toast((err as Error).message, true); }
        }}>
          <h2>المكتب وقواعد المواعيد</h2>
          <label>اسم المكتب</label>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <div className="grid cols-2">
            <div><label>المدينة</label>
              <input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></div>
            <div><label>العملة</label>
              <select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                <option value="ILS">شيكل ₪</option><option value="JOD">دينار د.أ</option>
                <option value="USD">دولار $</option><option value="EGP">جنيه ج.م</option>
                <option value="SAR">ريال ر.س</option><option value="AED">درهم د.إ</option>
              </select></div>
          </div>
          <label>أيام العطلة الأسبوعية (لا تُحسب أيام محكمة)</label>
          <div className="row">
            {DAY_AR.map((label, d) => (
              <button type="button" key={d} className={`btn small ${form.weekendDays.includes(d) ? 'gold' : 'ghost'}`}
                onClick={() => toggleDay(d)}>{label}</button>
            ))}
          </div>
          <label>عطل المكتب/المحكمة (تاريخ بكل سطر yyyy-mm-dd)</label>
          <textarea rows={3} dir="ltr" value={form.holidays} onChange={(e) => setForm({ ...form, holidays: e.target.value })} />
          <label>مهل الاستئناف الجاهزة (أيام، مفصولة بفواصل)</label>
          <input dir="ltr" value={form.appealPresets} onChange={(e) => setForm({ ...form, appealPresets: e.target.value })} />
          <p className="muted">رابط بوابة الموكلين: <span dir="ltr">{window.location.origin}/client/{firm.slug}</span></p>
          <button className="btn gold" style={{ width: '100%', marginTop: 10 }}>حفظ الإعدادات</button>
        </form>

        <div className="card">
          <h2>حاسبة المواعيد النهائية</h2>
          <label>من تاريخ</label>
          <input type="date" value={calc.from} onChange={(e) => setCalc({ ...calc, from: e.target.value })} />
          <div className="grid cols-2">
            <div><label>عدد الأيام</label>
              <input type="number" min="1" value={calc.days} onChange={(e) => setCalc({ ...calc, days: e.target.value })} /></div>
            <div><label>الطريقة</label>
              <select value={calc.mode} onChange={(e) => setCalc({ ...calc, mode: e.target.value })}>
                <option value="court">أيام محكمة</option>
                <option value="calendar">أيام تقويمية + ترحيل عن العطلة</option>
              </select></div>
          </div>
          <button className="btn gold" style={{ width: '100%', marginTop: 12 }} onClick={async () => {
            try {
              setCalcResult(await post<Row>('/deadline/calc', {
                from: calc.from, days: Number(calc.days), mode: calc.mode,
              }));
            } catch (err) { toast((err as Error).message, true); }
          }}>احسب الموعد</button>
          {calcResult && (
            <div style={{ textAlign: 'center', marginTop: 14 }}>
              الموعد النهائي: <strong style={{ fontSize: 22 }}>{calcResult.deadline}</strong>
              <div>{urgencyBadge(calcResult.band, calcResult.daysRemaining)}</div>
              {calcResult.rolled && <p className="muted">رُحّل من {calcResult.rawDeadline} لوقوعه في عطلة</p>}
            </div>
          )}
          <div className="disclaimer" style={{ marginTop: 14 }}>{DISCLAIMER}</div>
        </div>
      </div>

      <div className="card">
        <div className="row spread"><h2>المحامون</h2>
          <button className="btn gold small" onClick={() => setLawyerForm({})}>+ محامٍ جديد</button></div>
        {(lawyers?.lawyers ?? []).length === 0 && <div className="empty">لا محامين بعد — أضف فريق المكتب</div>}
        <table>
          <thead><tr><th>الاسم</th><th>التخصص</th><th>رقم النقابة</th><th>سعر الساعة</th><th>قضايا مفتوحة</th><th>جلسات قادمة</th><th></th></tr></thead>
          <tbody>
            {(lawyers?.lawyers ?? []).map((l: Row) => (
              <tr key={l.id} style={{ opacity: l.active ? 1 : .5 }}>
                <td><span style={{ color: l.color }}>●</span> <strong>{l.name}</strong></td>
                <td>{l.specialty || '—'}</td><td>{l.bar_number || '—'}</td>
                <td>{fmtMoney(l.hourly_rate_minor, firm.currency)}</td>
                <td>{l.open_cases}</td><td>{l.upcoming_hearings}</td>
                <td><div className="row">
                  <button className="btn ghost small" onClick={() => setLawyerForm(l)}>تعديل</button>
                  <button className="btn ghost small" onClick={async () => {
                    const r = await del<Row>(`/lawyers/${l.id}`);
                    toast(r.deactivated ? 'عُطّل المحامي (لديه قضايا)' : 'حُذف المحامي');
                    reloadLawyers();
                  }}>حذف/تعطيل</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lawyerForm && (
        <LawyerForm firm={firm} existing={lawyerForm.id ? lawyerForm : undefined} toast={toast}
          onClose={() => setLawyerForm(null)} onSaved={() => { setLawyerForm(null); reloadLawyers(); }} />
      )}
    </div>
  );
}

function LawyerForm({ firm, existing, toast, onClose, onSaved }: {
  firm: Row; existing?: Row; toast: Toast; onClose: () => void; onSaved: () => void;
}) {
  const [form, setForm] = useState({
    name: existing?.name ?? '', specialty: existing?.specialty ?? '',
    barNumber: existing?.bar_number ?? '',
    hourlyRate: existing ? String(existing.hourly_rate_minor / 100) : '',
    color: existing?.color ?? '#c9a227', phone: existing?.phone ?? '',
    active: existing ? existing.active === 1 : true,
  });
  return (
    <Modal title={existing ? 'تعديل محامٍ' : 'محامٍ جديد'} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        try {
          const body = { ...form, hourlyRateMinor: toMinor(form.hourlyRate) };
          if (existing) await put(`/lawyers/${existing.id}`, body);
          else await post('/lawyers', body);
          toast('حُفظ المحامي');
          onSaved();
        } catch (err) { toast((err as Error).message, true); }
      }}>
        <label>الاسم *</label>
        <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <div className="grid cols-2">
          <div><label>التخصص</label>
            <input value={form.specialty} onChange={(e) => setForm({ ...form, specialty: e.target.value })} /></div>
          <div><label>رقم النقابة</label>
            <input value={form.barNumber} onChange={(e) => setForm({ ...form, barNumber: e.target.value })} /></div>
          <div><label>سعر الساعة ({firm.currency})</label>
            <input type="number" min="0" step="0.01" value={form.hourlyRate} onChange={(e) => setForm({ ...form, hourlyRate: e.target.value })} /></div>
          <div><label>الهاتف</label>
            <input dir="ltr" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
          <div><label>لون التقويم</label>
            <input type="color" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} /></div>
        </div>
        <label className="row" style={{ color: 'var(--ink)', fontSize: 15 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={form.active}
            onChange={(e) => setForm({ ...form, active: e.target.checked })} /> نشط
        </label>
        <button className="btn gold" style={{ width: '100%', marginTop: 12 }}>حفظ المحامي</button>
      </form>
    </Modal>
  );
}
