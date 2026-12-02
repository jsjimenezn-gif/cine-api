import { Router } from 'express';
import { transaction } from '../db.js';
import { conflict, notFound } from '../lib/http.js';
import { idParam, oneOf } from '../lib/validate.js';
import { publicUser } from '../lib/format.js';

/** Gestión de usuarios (solo admin). Montado en /admin/users. */
export function userRoutes({ db }) {
  const router = Router();

  router.get('/', (req, res) => {
    const role = oneOf(req.query, 'role', ['user', 'admin'], { optional: true });
    const rows = role
      ? db.prepare('SELECT * FROM users WHERE role = ? ORDER BY id').all(role)
      : db.prepare('SELECT * FROM users ORDER BY id').all();
    res.json({ users: rows.map(publicUser) });
  });

  router.patch('/:id/role', (req, res) => {
    const id = idParam(req);
    const role = oneOf(req.body, 'role', ['user', 'admin']);
    const user = transaction(db, () => {
      const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      if (!target) throw notFound('Usuario no encontrado');
      if (target.role === 'admin' && role === 'user') {
        const { n } = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`).get();
        if (n <= 1) throw conflict('No se puede quitar el rol al último administrador');
      }
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    });
    res.json({ user: publicUser(user) });
  });

  return router;
}
