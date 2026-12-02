import { Router } from 'express';
import { transaction } from '../db.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { dateTime, idParam, int } from '../lib/validate.js';
import { MOVIE_SELECT, SHOWTIME_SELECT, movieOut, showtimeOut } from '../lib/format.js';
import { addMinutes, dayRange, nowIso, parseTzOffset, todayIn } from '../lib/time.js';

export function showtimeRoutes({ db, auth, requireAdmin, config }) {
  const router = Router();

  const getShowtime = (id) => db.prepare(`${SHOWTIME_SELECT} WHERE s.id = ?`).get(id);
  const activeSeatCount = (showtimeId) =>
    db.prepare('SELECT COUNT(*) AS n FROM reservation_seats WHERE showtime_id = ? AND active = 1').get(showtimeId).n;

  /**
   * Programación: una sala no puede tener dos funciones que se solapen. Cada función ocupa la sala
   * desde starts_at hasta ends_at (duración + margen de limpieza). Dos intervalos [a1,b1) y [a2,b2)
   * se solapan si a1 < b2 y a2 < b1. Se ejecuta dentro de la transacción que inserta/actualiza.
   */
  function assertHallFree(hallId, startsAt, endsAt, excludeId = 0) {
    const clash = db
      .prepare(
        `SELECT s.id, s.starts_at, s.ends_at, m.title
           FROM showtimes s JOIN movies m ON m.id = s.movie_id
          WHERE s.hall_id = ? AND s.cancelled_at IS NULL AND s.id <> ?
            AND s.starts_at < ? AND s.ends_at > ?
          LIMIT 1`,
      )
      .get(hallId, excludeId, endsAt, startsAt);
    if (clash) {
      throw conflict('La sala ya tiene una función en ese horario', {
        conflictingShowtime: { id: clash.id, movie: clash.title, startsAt: clash.starts_at, endsAt: clash.ends_at },
      });
    }
  }

  const endFor = (startsAt, durationMinutes) =>
    addMinutes(startsAt, durationMinutes + config.cleaningBufferMinutes);

  // Películas y sus funciones para un día concreto (por defecto hoy). tz permite indicar la zona del cliente.
  router.get('/', (req, res) => {
    const tz = parseTzOffset(req.query.tz);
    const date = req.query.date ? String(req.query.date) : todayIn(tz);
    const { from, to } = dayRange(date, tz);
    const params = { from, to };
    let extra = '';
    if (req.query.movieId) {
      params.movieId = int(req.query, 'movieId', { min: 1 });
      extra += ' AND s.movie_id = $movieId';
    }
    if (req.query.genre) {
      const g = String(req.query.genre);
      extra += ` AND EXISTS (SELECT 1 FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id
                             WHERE mg.movie_id = s.movie_id AND ${/^\d+$/.test(g) ? 'g.id' : 'g.name'} = $genre)`;
      params.genre = /^\d+$/.test(g) ? Number(g) : g;
    }
    const showtimes = db
      .prepare(
        `${SHOWTIME_SELECT}
          JOIN movies mv ON mv.id = s.movie_id
         WHERE s.cancelled_at IS NULL AND mv.deleted_at IS NULL
           AND s.starts_at >= $from AND s.starts_at < $to ${extra}
         ORDER BY s.starts_at`,
      )
      .all(params);

    const movieIds = [...new Set(showtimes.map((s) => s.movie_id))];
    const movies = movieIds.length
      ? db.prepare(`${MOVIE_SELECT} WHERE m.id IN (${movieIds.map(() => '?').join(',')})`).all(...movieIds)
      : [];
    const now = nowIso();
    const result = movies
      .map((m) => ({
        ...movieOut(m),
        showtimes: showtimes
          .filter((s) => s.movie_id === m.id)
          .map((s) => ({ ...showtimeOut(s), bookable: s.starts_at > now })),
      }))
      .sort((a, b) => a.title.localeCompare(b.title));
    res.json({ date, range: { from, to }, movies: result });
  });

  router.get('/:id', (req, res) => {
    const s = getShowtime(idParam(req));
    if (!s) throw notFound('Función no encontrada');
    const movie = db.prepare(`${MOVIE_SELECT} WHERE m.id = ?`).get(s.movie_id);
    res.json({ showtime: { ...showtimeOut(s), movie: movieOut(movie), bookable: !s.cancelled_at && s.starts_at > nowIso() } });
  });

  // Mapa de asientos de la función con su disponibilidad.
  router.get('/:id/seats', (req, res) => {
    const s = getShowtime(idParam(req));
    if (!s) throw notFound('Función no encontrada');
    const seats = db
      .prepare(
        `SELECT se.id, se.row_label, se.seat_number, rs.id IS NULL AS available
           FROM seats se
           LEFT JOIN reservation_seats rs
                  ON rs.seat_id = se.id AND rs.showtime_id = ? AND rs.active = 1
          WHERE se.hall_id = ?
          ORDER BY se.row_label, se.seat_number`,
      )
      .all(s.id, s.hall_id);
    const rows = [];
    for (const seat of seats) {
      let row = rows.at(-1);
      if (row?.row !== seat.row_label) rows.push((row = { row: seat.row_label, seats: [] }));
      row.seats.push({
        id: seat.id,
        number: seat.seat_number,
        label: `${seat.row_label}${seat.seat_number}`,
        available: seat.available === 1,
      });
    }
    res.json({
      showtimeId: s.id,
      capacity: s.capacity,
      availableSeats: s.capacity - s.seats_sold,
      bookable: !s.cancelled_at && s.starts_at > nowIso(),
      rows,
    });
  });

  router.post('/', auth, requireAdmin, (req, res) => {
    const movieId = int(req.body, 'movieId', { min: 1 });
    const hallId = int(req.body, 'hallId', { min: 1 });
    const startsAt = dateTime(req.body, 'startsAt');
    const priceCents = int(req.body, 'priceCents', { min: 0, max: 1_000_000 });
    if (startsAt <= nowIso()) throw badRequest('La función debe programarse en el futuro');

    const showtime = transaction(db, () => {
      const movie = db.prepare('SELECT * FROM movies WHERE id = ? AND deleted_at IS NULL').get(movieId);
      if (!movie) throw notFound('Película no encontrada');
      if (!db.prepare('SELECT 1 FROM halls WHERE id = ?').get(hallId)) throw notFound('Sala no encontrada');
      const endsAt = endFor(startsAt, movie.duration_minutes);
      assertHallFree(hallId, startsAt, endsAt);
      const id = db
        .prepare('INSERT INTO showtimes (movie_id, hall_id, starts_at, ends_at, price_cents) VALUES (?, ?, ?, ?, ?)')
        .run(movieId, hallId, startsAt, endsAt, priceCents).lastInsertRowid;
      return getShowtime(id);
    });
    res.status(201).json({ showtime: showtimeOut(showtime) });
  });

  // Cambiar precio (solo afecta a ventas futuras), hora o sala. Hora y sala solo si no hay entradas vendidas.
  router.patch('/:id', auth, requireAdmin, (req, res) => {
    const id = idParam(req);
    const startsAtIn = dateTime(req.body, 'startsAt', { optional: true });
    const hallIdIn = int(req.body, 'hallId', { min: 1, optional: true });
    const priceIn = int(req.body, 'priceCents', { min: 0, max: 1_000_000, optional: true });

    const showtime = transaction(db, () => {
      const s = getShowtime(id);
      if (!s) throw notFound('Función no encontrada');
      const now = nowIso();
      if (s.cancelled_at) throw conflict('La función está cancelada');
      if (s.starts_at <= now) throw conflict('No se puede modificar una función que ya empezó');

      const startsAt = startsAtIn ?? s.starts_at;
      const hallId = hallIdIn ?? s.hall_id;
      const moving = startsAt !== s.starts_at || hallId !== s.hall_id;
      if (moving) {
        if (activeSeatCount(id) > 0) {
          throw conflict('No se puede cambiar la hora o la sala de una función con entradas vendidas');
        }
        if (startsAt <= now) throw badRequest('La función debe programarse en el futuro');
        if (!db.prepare('SELECT 1 FROM halls WHERE id = ?').get(hallId)) throw notFound('Sala no encontrada');
      }
      const { duration_minutes } = db.prepare('SELECT duration_minutes FROM movies WHERE id = ?').get(s.movie_id);
      const endsAt = moving ? endFor(startsAt, duration_minutes) : s.ends_at;
      if (moving) assertHallFree(hallId, startsAt, endsAt, id);
      db.prepare('UPDATE showtimes SET starts_at = ?, ends_at = ?, hall_id = ?, price_cents = ? WHERE id = ?').run(
        startsAt,
        endsAt,
        hallId,
        priceIn ?? s.price_cents,
        id,
      );
      return getShowtime(id);
    });
    res.json({ showtime: showtimeOut(showtime) });
  });

  // Cancelar una función futura: también se cancelan todas sus reservas y se liberan los asientos.
  router.delete('/:id', auth, requireAdmin, (req, res) => {
    const id = idParam(req);
    const cancelledReservations = transaction(db, () => {
      const s = getShowtime(id);
      if (!s) throw notFound('Función no encontrada');
      if (s.cancelled_at) throw conflict('La función ya está cancelada');
      const now = nowIso();
      if (s.starts_at <= now) throw conflict('No se puede cancelar una función que ya empezó');
      db.prepare('UPDATE showtimes SET cancelled_at = ? WHERE id = ?').run(now, id);
      db.prepare('UPDATE reservation_seats SET active = 0 WHERE showtime_id = ? AND active = 1').run(id);
      return db
        .prepare(
          `UPDATE reservations SET status = 'cancelled', cancelled_at = ? WHERE showtime_id = ? AND status = 'confirmed'`,
        )
        .run(now, id).changes;
    });
    res.json({ showtimeId: id, cancelled: true, cancelledReservations });
  });

  return router;
}
