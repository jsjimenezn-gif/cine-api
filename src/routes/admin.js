import { Router } from 'express';
import { int, oneOf } from '../lib/validate.js';
import { RESERVATION_SELECT, reservationOut } from '../lib/format.js';
import { reportRange } from '../lib/time.js';
import { hallRoutes } from './halls.js';
import { userRoutes } from './users.js';

const pct = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

/**
 * Estadísticas por función (no canceladas) dentro del rango, filtrado por la hora de inicio.
 * Ingresos = suma del precio pagado por los asientos activos (las reservas canceladas no cuentan).
 */
const SHOWTIME_STATS = `
  WITH sold AS (
    SELECT showtime_id, COUNT(*) AS seats_sold, SUM(price_cents) AS revenue_cents
      FROM reservation_seats WHERE active = 1 GROUP BY showtime_id
  ),
  capacity AS (SELECT hall_id, COUNT(*) AS capacity FROM seats GROUP BY hall_id)
  SELECT s.id, s.starts_at, s.price_cents, s.movie_id, m.title, s.hall_id, h.name AS hall_name,
         c.capacity, COALESCE(sold.seats_sold, 0) AS seats_sold, COALESCE(sold.revenue_cents, 0) AS revenue_cents
    FROM showtimes s
    JOIN movies m   ON m.id = s.movie_id
    JOIN halls h    ON h.id = s.hall_id
    JOIN capacity c ON c.hall_id = s.hall_id
    LEFT JOIN sold  ON sold.showtime_id = s.id
   WHERE s.cancelled_at IS NULL AND s.starts_at >= $from AND s.starts_at < $to`;

/** Rutas de administración. Todo lo montado aquí exige rol admin. */
export function adminRoutes(ctx) {
  const { db } = ctx;
  const router = Router();

  router.use('/users', userRoutes(ctx));
  router.use('/halls', hallRoutes(ctx));

  // Todas las reservas, con filtros por rango de fechas de la función, estado, película y usuario.
  router.get('/reservations', (req, res) => {
    const params = reportRange(req.query);
    const where = ['s.starts_at >= $from', 's.starts_at < $to'];
    const status = oneOf(req.query, 'status', ['confirmed', 'cancelled'], { optional: true });
    const movieId = int(req.query, 'movieId', { min: 1, optional: true });
    const userId = int(req.query, 'userId', { min: 1, optional: true });
    if (status) {
      where.push('r.status = $status');
      params.status = status;
    }
    if (movieId) {
      where.push('m.id = $movieId');
      params.movieId = movieId;
    }
    if (userId) {
      where.push('u.id = $userId');
      params.userId = userId;
    }
    const page = int(req.query, 'page', { min: 1, optional: true }) ?? 1;
    const limit = int(req.query, 'limit', { min: 1, max: 200, optional: true }) ?? 50;

    const base = `${RESERVATION_SELECT} WHERE ${where.join(' AND ')}`;
    const { total } = db.prepare(`SELECT COUNT(*) AS total FROM (${base})`).get(params);
    const rows = db
      .prepare(`${base} ORDER BY s.starts_at DESC, r.id DESC LIMIT $limit OFFSET $offset`)
      .all({ ...params, limit, offset: (page - 1) * limit });
    res.json({ page, limit, total, reservations: rows.map((r) => reservationOut(r, { includeUser: true })) });
  });

  // Capacidad, ocupación e ingresos por función.
  router.get('/reports/showtimes', (req, res) => {
    const params = reportRange(req.query);
    let sql = SHOWTIME_STATS;
    const movieId = int(req.query, 'movieId', { min: 1, optional: true });
    if (movieId) {
      sql += ' AND s.movie_id = $movieId';
      params.movieId = movieId;
    }
    const rows = db.prepare(`${sql} ORDER BY s.starts_at`).all(params);
    res.json({
      range: { from: params.from, to: params.to },
      showtimes: rows.map((r) => ({
        id: r.id,
        startsAt: r.starts_at,
        movie: { id: r.movie_id, title: r.title },
        hall: { id: r.hall_id, name: r.hall_name },
        priceCents: r.price_cents,
        capacity: r.capacity,
        seatsSold: r.seats_sold,
        availableSeats: r.capacity - r.seats_sold,
        occupancyPct: pct(r.seats_sold, r.capacity),
        revenueCents: r.revenue_cents,
      })),
    });
  });

  // Resumen global y por película.
  router.get('/reports/summary', (req, res) => {
    const params = reportRange(req.query);
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS showtimes, COALESCE(SUM(capacity), 0) AS capacity,
                COALESCE(SUM(seats_sold), 0) AS seats_sold, COALESCE(SUM(revenue_cents), 0) AS revenue_cents
           FROM (${SHOWTIME_STATS})`,
      )
      .get(params);
    const byMovie = db
      .prepare(
        `SELECT movie_id, title, COUNT(*) AS showtimes, SUM(capacity) AS capacity,
                SUM(seats_sold) AS seats_sold, SUM(revenue_cents) AS revenue_cents
           FROM (${SHOWTIME_STATS})
          GROUP BY movie_id, title
          ORDER BY revenue_cents DESC, title`,
      )
      .all(params);
    const reservationCounts = Object.fromEntries(
      db
        .prepare(
          `SELECT r.status, COUNT(*) AS n FROM reservations r JOIN showtimes s ON s.id = r.showtime_id
            WHERE s.starts_at >= $from AND s.starts_at < $to GROUP BY r.status`,
        )
        .all(params)
        .map((r) => [r.status, r.n]),
    );

    res.json({
      range: { from: params.from, to: params.to },
      totals: {
        showtimes: totals.showtimes,
        capacity: totals.capacity,
        seatsSold: totals.seats_sold,
        occupancyPct: pct(totals.seats_sold, totals.capacity),
        revenueCents: totals.revenue_cents,
        confirmedReservations: reservationCounts.confirmed ?? 0,
        cancelledReservations: reservationCounts.cancelled ?? 0,
      },
      byMovie: byMovie.map((m) => ({
        movie: { id: m.movie_id, title: m.title },
        showtimes: m.showtimes,
        capacity: m.capacity,
        seatsSold: m.seats_sold,
        occupancyPct: pct(m.seats_sold, m.capacity),
        revenueCents: m.revenue_cents,
      })),
    });
  });

  return router;
}
