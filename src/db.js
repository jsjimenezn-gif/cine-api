import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import bcrypt from 'bcryptjs';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(schema);
  return db;
}

/**
 * Ejecuta fn dentro de una transacción. BEGIN IMMEDIATE toma el bloqueo de escritura desde el inicio,
 * así que dos procesos no pueden leer "asiento libre" a la vez y ambos insertarlo.
 */
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* la transacción ya se había deshecho */
    }
    throw err;
  }
}

export function isUniqueViolation(err) {
  return /UNIQUE constraint failed/i.test(err?.message ?? '');
}

/** Crea el administrador inicial si todavía no existe ninguno. */
export function ensureInitialAdmin(db, { name, email, password }) {
  const existing = db.prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`).get();
  if (existing) return { created: false };
  const hash = bcrypt.hashSync(password, 10);
  const byEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (byEmail) {
    db.prepare(`UPDATE users SET role = 'admin' WHERE id = ?`).run(byEmail.id);
  } else {
    db.prepare(`INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'admin')`).run(
      name,
      email,
      hash,
    );
  }
  return { created: true };
}

const DEFAULT_GENRES = ['Acción', 'Animación', 'Ciencia ficción', 'Comedia', 'Drama', 'Terror', 'Thriller'];

export function ensureDefaultGenres(db) {
  const insert = db.prepare('INSERT OR IGNORE INTO genres (name) VALUES (?)');
  for (const g of DEFAULT_GENRES) insert.run(g);
}
