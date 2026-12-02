import { badRequest } from './http.js';

export const nowIso = () => new Date().toISOString();

export const addMinutes = (iso, minutes) => new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();

/** Convierte "-05:00" en -300 minutos. */
export function parseTzOffset(value) {
  if (value === undefined || value === '') return 0;
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(String(value).replace(' ', '+'));
  if (!m) throw badRequest(`'tz' debe tener el formato ±HH:MM, p. ej. -05:00`);
  const minutes = Number(m[2]) * 60 + Number(m[3]);
  if (minutes > 14 * 60) throw badRequest(`'tz' fuera de rango`);
  return (m[1] === '-' ? -1 : 1) * minutes;
}

function parseDateOnly(value, key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!m) throw badRequest(`'${key}' debe tener el formato YYYY-MM-DD`);
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== value) throw badRequest(`'${key}' no es una fecha válida`);
  return ms;
}

/** Rango [inicio, fin) en UTC que corresponde a un día local con el desfase indicado. */
export function dayRange(date, tzOffsetMinutes = 0) {
  const start = parseDateOnly(date, 'date') - tzOffsetMinutes * 60_000;
  return { from: new Date(start).toISOString(), to: new Date(start + 86_400_000).toISOString() };
}

/** Rango para informes: from y to son fechas inclusivas (YYYY-MM-DD). Sin ellas no hay límite. */
export function reportRange(query) {
  const tz = parseTzOffset(query.tz);
  const from = query.from ? dayRange(query.from, tz).from : '0000-01-01T00:00:00.000Z';
  const to = query.to ? dayRange(query.to, tz).to : '9999-12-31T23:59:59.999Z';
  if (from >= to) throw badRequest(`'from' debe ser anterior o igual a 'to'`);
  return { from, to };
}

export function todayIn(tzOffsetMinutes) {
  return new Date(Date.now() + tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
}
