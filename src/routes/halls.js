import { Router } from 'express';
import { isUniqueViolation, transaction } from '../db.js';
import { conflict, notFound } from '../lib/http.js';
import { idParam, int, str } from '../lib/validate.js';

const ROW_LABELS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const hallOut = (h) => ({
  id: h.id,
  name: h.name,
  rows: h.rows,
  seatsPerRow: h.seats_per_row,
  capacity: h.capacity,
});

/** Salas (solo admin). Al crear una sala se generan sus asientos: filas A, B, C… y números 1..N. */
export function hallRoutes({ db }) {
  const router = Router();
  const HALL_SELECT = `SELECT h.*, (SELECT COUNT(*) FROM seats s WHERE s.hall_id = h.id) AS capacity FROM halls h`;

  router.get('/', (_req, res) => {
    res.json({ halls: db.prepare(`${HALL_SELECT} ORDER BY h.name`).all().map(hallOut) });
  });

  router.get('/:id', (req, res) => {
    const hall = db.prepare(`${HALL_SELECT} WHERE h.id = ?`).get(idParam(req));
    if (!hall) throw notFound('Sala no encontrada');
    res.json({ hall: hallOut(hall) });
  });

  router.post('/', (req, res) => {
    const name = str(req.body, 'name', { max: 50 });
    const rows = int(req.body, 'rows', { min: 1, max: 26 });
    const seatsPerRow = int(req.body, 'seatsPerRow', { min: 1, max: 50 });
    const hall = transaction(db, () => {
      let id;
      try {
        id = db
          .prepare('INSERT INTO halls (name, rows, seats_per_row) VALUES (?, ?, ?)')
          .run(name, rows, seatsPerRow).lastInsertRowid;
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('Ya existe una sala con ese nombre');
        throw err;
      }
      const insertSeat = db.prepare('INSERT INTO seats (hall_id, row_label, seat_number) VALUES (?, ?, ?)');
      for (let r = 0; r < rows; r++) {
        for (let n = 1; n <= seatsPerRow; n++) insertSeat.run(id, ROW_LABELS[r], n);
      }
      return db.prepare(`${HALL_SELECT} WHERE h.id = ?`).get(id);
    });
    res.status(201).json({ hall: hallOut(hall) });
  });

  return router;
}
