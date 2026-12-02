import { badRequest, notFound } from './http.js';

const isMissing = (v) => v === undefined || v === null || v === '';

export function str(body, key, { min = 1, max = 500, optional = false } = {}) {
  const v = body?.[key];
  if (isMissing(v)) {
    if (optional) return undefined;
    throw badRequest(`'${key}' es obligatorio`);
  }
  if (typeof v !== 'string') throw badRequest(`'${key}' debe ser texto`);
  const t = v.trim();
  if (t.length < min || t.length > max) {
    throw badRequest(`'${key}' debe tener entre ${min} y ${max} caracteres`);
  }
  return t;
}

export function int(body, key, { min = -Infinity, max = Infinity, optional = false } = {}) {
  const v = body?.[key];
  if (isMissing(v)) {
    if (optional) return undefined;
    throw badRequest(`'${key}' es obligatorio`);
  }
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isInteger(n)) throw badRequest(`'${key}' debe ser un número entero`);
  if (n < min || n > max) throw badRequest(`'${key}' debe estar entre ${min} y ${max}`);
  return n;
}

export function intArray(body, key, { minLength = 1, maxLength = 100, optional = false } = {}) {
  const v = body?.[key];
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw badRequest(`'${key}' es obligatorio`);
  }
  if (!Array.isArray(v) || !v.every((x) => Number.isInteger(x) && x > 0)) {
    throw badRequest(`'${key}' debe ser una lista de ids enteros`);
  }
  const unique = [...new Set(v)];
  if (unique.length !== v.length) throw badRequest(`'${key}' contiene ids repetidos`);
  if (unique.length < minLength || unique.length > maxLength) {
    throw badRequest(`'${key}' debe tener entre ${minLength} y ${maxLength} elementos`);
  }
  return unique;
}

export function email(body, key = 'email') {
  const v = str(body, key, { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw badRequest(`'${key}' no es un email válido`);
  return v;
}

export function url(body, key, { optional = false } = {}) {
  const v = str(body, key, { max: 2000, optional });
  if (v === undefined) return undefined;
  let parsed;
  try {
    parsed = new URL(v);
  } catch {
    throw badRequest(`'${key}' debe ser una URL válida`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw badRequest(`'${key}' debe ser http(s)`);
  return v;
}

/** Fecha y hora con zona explícita (Z o ±HH:MM) para no depender de la zona del servidor. Devuelve ISO UTC. */
export function dateTime(body, key, { optional = false } = {}) {
  const v = str(body, key, { max: 40, optional });
  if (v === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) {
    throw badRequest(`'${key}' debe ser una fecha ISO-8601 con zona horaria, p. ej. 2026-12-05T20:30:00-05:00`);
  }
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw badRequest(`'${key}' no es una fecha válida`);
  return d.toISOString();
}

export function oneOf(body, key, values, { optional = false } = {}) {
  const v = body?.[key];
  if (isMissing(v)) {
    if (optional) return undefined;
    throw badRequest(`'${key}' es obligatorio`);
  }
  if (!values.includes(v)) throw badRequest(`'${key}' debe ser uno de: ${values.join(', ')}`);
  return v;
}

export function idParam(req, name = 'id') {
  const n = Number(req.params[name]);
  if (!Number.isInteger(n) || n <= 0) throw notFound();
  return n;
}
