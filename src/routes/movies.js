import { Router } from 'express';
import { transaction } from '../db.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { int, intArray, idParam, str, url } from '../lib/validate.js';
import { MOVIE_SELECT, SHOWTIME_SELECT, movieOut, showtimeOut } from '../lib/format.js';
import { nowIso } from '../lib/time.js';

export function movieRoutes({ db, auth, requireAdmin }) {
  const router = Router();

  const getMovie = (id) => db.prepare(`${MOVIE_SELECT} WHERE m.id = ? AND m.deleted_at IS NULL`).get(id);

  function setGenres(movieId, genreIds) {
    if (genreIds.length) {
      const placeholders = genreIds.map(() => '?').join(',');
      const found = db.prepare(`SELECT id FROM genres WHERE id IN (${placeholders})`).all(...genreIds);
      if (found.length !== genreIds.length) {
        const ok = new Set(found.map((g) => g.id));
        throw badRequest('Algún género no existe', { unknownGenreIds: genreIds.filter((g) => !ok.has(g)) });
      }
    }
    db.prepare('DELETE FROM movie_genres WHERE movie_id = ?').run(movieId);
    const insert = db.prepare('INSERT INTO movie_genres (movie_id, genre_id) VALUES (?, ?)');
    for (const g of genreIds) insert.run(movieId, g);
  }

  // Listado público con filtro por género (id o nombre), búsqueda por título y paginación.
  router.get('/', (req, res) => {
    const page = int(req.query, 'page', { min: 1, optional: true }) ?? 1;
    const limit = int(req.query, 'limit', { min: 1, max: 100, optional: true }) ?? 20;
    const where = ['m.deleted_at IS NULL'];
    const params = {};
    if (req.query.genre) {
      const g = String(req.query.genre);
      where.push(`EXISTS (SELECT 1 FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id
                          WHERE mg.movie_id = m.id AND ${/^\d+$/.test(g) ? 'g.id = $genre' : 'g.name = $genre'})`);
      params.genre = /^\d+$/.test(g) ? Number(g) : g;
    }
    if (req.query.search) {
      where.push(`m.title LIKE $search ESCAPE '\\'`);
      params.search = `%${String(req.query.search).replace(/[\\%_]/g, '\\$&')}%`;
    }
    const whereSql = where.join(' AND ');
    const { total } = db.prepare(`SELECT COUNT(*) AS total FROM movies m WHERE ${whereSql}`).get(params);
    const movies = db
      .prepare(`${MOVIE_SELECT} WHERE ${whereSql} ORDER BY m.title LIMIT $limit OFFSET $offset`)
      .all({ ...params, limit, offset: (page - 1) * limit });
    res.json({ page, limit, total, movies: movies.map(movieOut) });
  });

  // Detalle con las próximas funciones.
  router.get('/:id', (req, res) => {
    const movie = getMovie(idParam(req));
    if (!movie) throw notFound('Película no encontrada');
    const showtimes = db
      .prepare(
        `${SHOWTIME_SELECT}
          WHERE s.movie_id = ? AND s.cancelled_at IS NULL AND s.starts_at > ?
          ORDER BY s.starts_at`,
      )
      .all(movie.id, nowIso());
    res.json({ movie: { ...movieOut(movie), upcomingShowtimes: showtimes.map(showtimeOut) } });
  });

  router.post('/', auth, requireAdmin, (req, res) => {
    const data = {
      title: str(req.body, 'title', { max: 200 }),
      description: str(req.body, 'description', { max: 5000 }),
      posterUrl: url(req.body, 'posterUrl'),
      durationMinutes: int(req.body, 'durationMinutes', { min: 1, max: 600 }),
      genreIds: intArray(req.body, 'genreIds', { minLength: 1, maxLength: 10 }),
    };
    const movie = transaction(db, () => {
      const id = Number(
        db
          .prepare(`INSERT INTO movies (title, description, poster_url, duration_minutes) VALUES (?, ?, ?, ?)`)
          .run(data.title, data.description, data.posterUrl, data.durationMinutes).lastInsertRowid,
      );
      setGenres(id, data.genreIds);
      return getMovie(id);
    });
    res.status(201).json({ movie: movieOut(movie) });
  });

  // Actualización parcial: solo se cambian los campos enviados.
  router.patch('/:id', auth, requireAdmin, (req, res) => {
    const id = idParam(req);
    const fields = {
      title: str(req.body, 'title', { max: 200, optional: true }),
      description: str(req.body, 'description', { max: 5000, optional: true }),
      poster_url: url(req.body, 'posterUrl', { optional: true }),
      duration_minutes: int(req.body, 'durationMinutes', { min: 1, max: 600, optional: true }),
    };
    const genreIds = intArray(req.body, 'genreIds', { minLength: 1, maxLength: 10, optional: true });
    const movie = transaction(db, () => {
      if (!getMovie(id)) throw notFound('Película no encontrada');
      const sets = Object.entries(fields).filter(([, v]) => v !== undefined);
      if (sets.length) {
        db.prepare(
          `UPDATE movies SET ${sets.map(([k]) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
        ).run(...sets.map(([, v]) => v), nowIso(), id);
      }
      if (genreIds) setGenres(id, genreIds);
      return getMovie(id);
    });
    res.json({ movie: movieOut(movie) });
  });

  // Borrado lógico. No se permite si hay funciones futuras con entradas vendidas;
  // las funciones futuras sin ventas se cancelan junto con la película.
  router.delete('/:id', auth, requireAdmin, (req, res) => {
    const id = idParam(req);
    transaction(db, () => {
      if (!getMovie(id)) throw notFound('Película no encontrada');
      const now = nowIso();
      const sold = db
        .prepare(
          `SELECT s.id FROM showtimes s
            WHERE s.movie_id = ? AND s.cancelled_at IS NULL AND s.starts_at > ?
              AND EXISTS (SELECT 1 FROM reservation_seats rs WHERE rs.showtime_id = s.id AND rs.active = 1)`,
        )
        .all(id, now);
      if (sold.length) {
        throw conflict('La película tiene funciones futuras con reservas; cancélalas primero', {
          showtimeIds: sold.map((s) => s.id),
        });
      }
      db.prepare(
        `UPDATE showtimes SET cancelled_at = ? WHERE movie_id = ? AND cancelled_at IS NULL AND starts_at > ?`,
      ).run(now, id, now);
      db.prepare('UPDATE movies SET deleted_at = ? WHERE id = ?').run(now, id);
    });
    res.status(204).end();
  });

  return router;
}
