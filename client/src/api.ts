const KEY = 'qanun-token';
export const getToken = () => localStorage.getItem(KEY) || '';
export const setToken = (t: string) => (t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY));

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(message: string, status: number, data: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
}
export async function api<T = Record<string, unknown>>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch('/api' + path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(getToken() ? { Authorization: 'Bearer ' + getToken() } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
  if (!res.ok) throw new ApiError(String(data.error || 'حدث خطأ غير متوقع'), res.status, data);
  return data as T;
}
export const post = <T = Record<string, unknown>>(path: string, body: unknown) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(body) });
export const put = <T = Record<string, unknown>>(path: string, body: unknown) =>
  api<T>(path, { method: 'PUT', body: JSON.stringify(body) });
export const patch = <T = Record<string, unknown>>(path: string, body: unknown) =>
  api<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
export const del = <T = Record<string, unknown>>(path: string) => api<T>(path, { method: 'DELETE' });
export async function downloadCsv(path: string, filename: string) {
  const res = await fetch('/api' + path, { headers: { Authorization: 'Bearer ' + getToken() } });
  if (!res.ok) throw new Error('تعذّر تنزيل التقرير');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}
export const fmtMoney = (minor: number, currency = 'ILS') => {
  const sym: Record<string, string> = { ILS: '₪', JOD: 'د.أ', USD: '$', EGP: 'ج.م', SAR: 'ر.س', AED: 'د.إ' };
  return `${(minor / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${sym[currency] || currency}`;
};
export const toMinor = (v: string) => Math.round((parseFloat(v) || 0) * 100);
export const fmtTime = (startMin: number) =>
  `${String(Math.floor(startMin / 60)).padStart(2, '0')}:${String(startMin % 60).padStart(2, '0')}`;
export const timeToMin = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
