import { Router } from 'express';
import { isUniqueViolation } from '../db.js';
import { conflict, notFound } from '../lib/http.js';
import { idParam, str } from '../lib/validate.js';

export function genreRoutes({ db, auth, requireAdmin }) {
  const router = Router();

  router.get('/', (_req, res) => {
    const genres = db
      .prepare(
        `SELECT g.id, g.name,
                (SELECT COUNT(*) FROM movie_genres mg JOIN movies m ON m.id = mg.movie_id
                  WHERE mg.genre_id = g.id AND m.deleted_at IS NULL) AS movie_count
           FROM genres g ORDER BY g.name`,
      )
      .all()
      .map((g) => ({ id: g.id, name: g.name, movieCount: g.movie_count }));
    res.json({ genres });
  });

  router.post('/', auth, requireAdmin, (req, res) => {
    const name = str(req.body, 'name', { max: 50 });
    try {
      const id = db.prepare('INSERT INTO genres (name) VALUES (?)').run(name).lastInsertRowid;
      res.status(201).json({ genre: { id: Number(id), name } });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('Ese género ya existe');
      throw err;
    }
  });

  router.delete('/:id', auth, requireAdmin, (req, res) => {
    const { changes } = db.prepare('DELETE FROM genres WHERE id = ?').run(idParam(req));
    if (!changes) throw notFound('Género no encontrado');
    res.status(204).end();
  });

  return router;
}
