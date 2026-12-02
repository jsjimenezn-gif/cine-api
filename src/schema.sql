-- Esquema de la base de datos (SQLite). Todas las fechas se guardan como texto ISO-8601 en UTC
-- con el mismo formato que Date.prototype.toISOString(), de modo que se comparan lexicográficamente.

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  name          TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS genres (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

-- Las películas se borran de forma lógica (deleted_at) para no perder el historial de reservas e ingresos.
CREATE TABLE IF NOT EXISTS movies (
  id               INTEGER PRIMARY KEY,
  title            TEXT    NOT NULL,
  description      TEXT    NOT NULL,
  poster_url       TEXT    NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at       TEXT
);

CREATE TABLE IF NOT EXISTS movie_genres (
  movie_id INTEGER NOT NULL REFERENCES movies (id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genres (id) ON DELETE CASCADE,
  PRIMARY KEY (movie_id, genre_id)
);
CREATE INDEX IF NOT EXISTS idx_movie_genres_genre ON movie_genres (genre_id);

-- Una sala tiene una cuadrícula de asientos; cada asiento es una fila propia para poder reservarlo.
CREATE TABLE IF NOT EXISTS halls (
  id            INTEGER PRIMARY KEY,
  name          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  rows          INTEGER NOT NULL CHECK (rows BETWEEN 1 AND 26),
  seats_per_row INTEGER NOT NULL CHECK (seats_per_row BETWEEN 1 AND 50),
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS seats (
  id          INTEGER PRIMARY KEY,
  hall_id     INTEGER NOT NULL REFERENCES halls (id) ON DELETE CASCADE,
  row_label   TEXT    NOT NULL,
  seat_number INTEGER NOT NULL,
  UNIQUE (hall_id, row_label, seat_number)
);

-- ends_at = starts_at + duración de la película + margen de limpieza. Se usa para evitar solapes en la sala.
CREATE TABLE IF NOT EXISTS showtimes (
  id           INTEGER PRIMARY KEY,
  movie_id     INTEGER NOT NULL REFERENCES movies (id),
  hall_id      INTEGER NOT NULL REFERENCES halls (id),
  starts_at    TEXT    NOT NULL,
  ends_at      TEXT    NOT NULL,
  price_cents  INTEGER NOT NULL CHECK (price_cents >= 0),
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  cancelled_at TEXT,
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_showtimes_hall_time ON showtimes (hall_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_showtimes_starts    ON showtimes (starts_at);
CREATE INDEX IF NOT EXISTS idx_showtimes_movie     ON showtimes (movie_id);

CREATE TABLE IF NOT EXISTS reservations (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users (id),
  showtime_id  INTEGER NOT NULL REFERENCES showtimes (id),
  status       TEXT    NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled')),
  total_cents  INTEGER NOT NULL CHECK (total_cents >= 0),
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_reservations_user     ON reservations (user_id);
CREATE INDEX IF NOT EXISTS idx_reservations_showtime ON reservations (showtime_id);

-- Un asiento por fila. price_cents guarda el precio pagado (si el precio de la función cambia, no afecta al histórico).
-- active = 1 mientras la reserva está confirmada; al cancelar pasa a 0 y el asiento queda libre.
CREATE TABLE IF NOT EXISTS reservation_seats (
  id             INTEGER PRIMARY KEY,
  reservation_id INTEGER NOT NULL REFERENCES reservations (id) ON DELETE CASCADE,
  showtime_id    INTEGER NOT NULL REFERENCES showtimes (id),
  seat_id        INTEGER NOT NULL REFERENCES seats (id),
  price_cents    INTEGER NOT NULL CHECK (price_cents >= 0),
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

-- Garantía final contra el overbooking: un asiento solo puede estar ocupado una vez por función.
-- Es un índice parcial: las reservas canceladas (active = 0) no bloquean el asiento.
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_seat_per_showtime
  ON reservation_seats (showtime_id, seat_id) WHERE active = 1;
CREATE INDEX IF NOT EXISTS idx_reservation_seats_reservation ON reservation_seats (reservation_id);

-- El asiento debe pertenecer a la sala de la función.
CREATE TRIGGER IF NOT EXISTS trg_reservation_seat_hall
BEFORE INSERT ON reservation_seats
WHEN (SELECT hall_id FROM seats WHERE id = NEW.seat_id)
     IS NOT (SELECT hall_id FROM showtimes WHERE id = NEW.showtime_id)
BEGIN
  SELECT RAISE(ABORT, 'seat does not belong to the showtime hall');
END;
