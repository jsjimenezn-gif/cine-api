import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { signToken } from '../middleware/auth.js';
import { isUniqueViolation } from '../db.js';
import { conflict, unauthorized } from '../lib/http.js';
import { email, str } from '../lib/validate.js';
import { publicUser } from '../lib/format.js';

export function authRoutes(ctx) {
  const { db, config, auth } = ctx;
  const router = Router();

  router.post('/register', (req, res) => {
    const name = str(req.body, 'name', { max: 100 });
    const mail = email(req.body);
    const password = str(req.body, 'password', { min: 8, max: 128 });
    const hash = bcrypt.hashSync(password, 10);
    let id;
    try {
      // Registrarse siempre crea un usuario normal: solo un admin puede promover a otros.
      id = db
        .prepare(`INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'user')`)
        .run(name, mail, hash).lastInsertRowid;
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('Ese email ya está registrado');
      throw err;
    }
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    res.status(201).json({ user: publicUser(user), token: signToken(user, config) });
  });

  router.post('/login', (req, res) => {
    const mail = email(req.body);
    const password = str(req.body, 'password', { max: 128 });
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(mail);
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      throw unauthorized('Email o contraseña incorrectos');
    }
    res.json({ user: publicUser(user), token: signToken(user, config) });
  });

  router.get('/me', auth, (req, res) => {
    res.json({ user: publicUser(req.user) });
  });

  return router;
}
