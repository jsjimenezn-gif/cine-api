import { Router } from 'express';
import { isUniqueViolation, transaction } from '../db.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { idParam, int, intArray, oneOf } from '../lib/validate.js';
import { RESERVATION_SELECT, reservationOut } from '../lib/format.js';
import { nowIso } from '../lib/time.js';

/** Reservas del usuario autenticado. Montado en /reservations (todas las rutas exigen login). */
export function reservationRoutes({ db, config }) {
  const router = Router();
  const getReservation = (id) => db.prepare(`${RESERVATION_SELECT} WHERE r.id = ?`).get(id);

  /**
   * Reservar asientos. Defensa contra el overbooking en tres capas:
   *  1. Transacción BEGIN IMMEDIATE: toma el bloqueo de escritura antes de leer, así que la comprobación
   *     "¿están libres?" y la inserción son atómicas respecto a cualquier otra escritura.
   *  2. Comprobación explícita de asientos ocupados para devolver un 409 claro con los asientos en conflicto.
   *  3. Índice único parcial (showtime_id, seat_id) WHERE active = 1: aunque fallaran 1 y 2, la base de datos
   *     rechaza el segundo INSERT del mismo asiento.
   */
  router.post('/', (req, res) => {
    const showtimeId = int(req.body, 'showtimeId', { min: 1 });
    const seatIds = intArray(req.body, 'seatIds', { minLength: 1, maxLength: config.maxSeatsPerReservation });

    const reservationId = transaction(db, () => {
      const s = db.prepare('SELECT * FROM showtimes WHERE id = ?').get(showtimeId);
      if (!s) throw notFound('Función no encontrada');
      if (s.cancelled_at) throw conflict('La función está cancelada');
      if (s.starts_at <= nowIso()) throw conflict('La función ya empezó; no se puede reservar');

      const placeholders = seatIds.map(() => '?').join(',');
      const valid = db
        .prepare(`SELECT id FROM seats WHERE hall_id = ? AND id IN (${placeholders})`)
        .all(s.hall_id, ...seatIds);
      if (valid.length !== seatIds.length) {
        const ok = new Set(valid.map((v) => v.id));
        throw badRequest('Algún asiento no pertenece a la sala de esta función', {
          invalidSeatIds: seatIds.filter((id) => !ok.has(id)),
        });
      }

      const taken = db
        .prepare(
          `SELECT se.id, se.row_label || se.seat_number AS label
             FROM reservation_seats rs JOIN seats se ON se.id = rs.seat_id
            WHERE rs.showtime_id = ? AND rs.active = 1 AND rs.seat_id IN (${placeholders})`,
        )
        .all(showtimeId, ...seatIds);
      if (taken.length) {
        throw conflict('Algunos asientos ya están reservados', { takenSeats: taken });
      }

      const total = s.price_cents * seatIds.length;
      const id = db
        .prepare('INSERT INTO reservations (user_id, showtime_id, total_cents) VALUES (?, ?, ?)')
        .run(req.user.id, showtimeId, total).lastInsertRowid;
      const insertSeat = db.prepare(
        'INSERT INTO reservation_seats (reservation_id, showtime_id, seat_id, price_cents) VALUES (?, ?, ?, ?)',
      );
      try {
        for (const seatId of seatIds) insertSeat.run(id, showtimeId, seatId, s.price_cents);
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('Algunos asientos ya están reservados');
        throw err;
      }
      return id;
    });

    res.status(201).json({ reservation: reservationOut(getReservation(reservationId)) });
  });

  // Mis reservas. scope=upcoming (por defecto) | past | all.
  router.get('/', (req, res) => {
    const scope = oneOf(req.query, 'scope', ['upcoming', 'past', 'all'], { optional: true }) ?? 'upcoming';
    const now = nowIso();
    const cond = { upcoming: 'AND s.starts_at > $now', past: 'AND s.starts_at <= $now', all: '' }[scope];
    const rows = db
      .prepare(
        `${RESERVATION_SELECT} WHERE r.user_id = $userId ${cond}
         ORDER BY s.starts_at ${scope === 'upcoming' ? 'ASC' : 'DESC'}`,
      )
      .all(scope === 'all' ? { userId: req.user.id } : { userId: req.user.id, now });
    res.json({ scope, reservations: rows.map((r) => reservationOut(r)) });
  });

  router.get('/:id', (req, res) => {
    const r = getReservation(idParam(req));
    // Un 404 (y no 403) para no revelar qué ids de reserva existen.
    if (!r || (r.user_id !== req.user.id && req.user.role !== 'admin')) throw notFound('Reserva no encontrada');
    res.json({ reservation: reservationOut(r, { includeUser: req.user.role === 'admin' }) });
  });

  // Cancelar: solo reservas confirmadas de funciones que todavía no han empezado. Libera los asientos.
  router.delete('/:id', (req, res) => {
    const id = idParam(req);
    transaction(db, () => {
      const r = getReservation(id);
      if (!r || (r.user_id !== req.user.id && req.user.role !== 'admin')) throw notFound('Reserva no encontrada');
      if (r.status === 'cancelled') throw conflict('La reserva ya está cancelada');
      const now = nowIso();
      if (r.starts_at <= now) throw conflict('Solo se pueden cancelar reservas de funciones futuras');
      db.prepare(`UPDATE reservations SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(now, id);
      db.prepare('UPDATE reservation_seats SET active = 0 WHERE reservation_id = ?').run(id);
    });
    res.json({ reservation: reservationOut(getReservation(id)) });
  });

  return router;
}
