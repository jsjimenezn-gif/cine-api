export const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  createdAt: u.created_at,
});

export const movieOut = (m) => ({
  id: m.id,
  title: m.title,
  description: m.description,
  posterUrl: m.poster_url,
  durationMinutes: m.duration_minutes,
  genres: JSON.parse(m.genres_json ?? '[]').sort((a, b) => a.name.localeCompare(b.name)),
  createdAt: m.created_at,
  updatedAt: m.updated_at,
});

/** SELECT común para películas con sus géneros agregados como JSON. */
export const MOVIE_SELECT = `
  SELECT m.*,
         (SELECT json_group_array(json_object('id', g.id, 'name', g.name))
            FROM movie_genres mg JOIN genres g ON g.id = mg.genre_id
           WHERE mg.movie_id = m.id) AS genres_json
    FROM movies m`;

/** SELECT común para funciones con capacidad y asientos vendidos. */
export const SHOWTIME_SELECT = `
  SELECT s.*, h.name AS hall_name,
         (SELECT COUNT(*) FROM seats se WHERE se.hall_id = s.hall_id) AS capacity,
         (SELECT COUNT(*) FROM reservation_seats rs WHERE rs.showtime_id = s.id AND rs.active = 1) AS seats_sold
    FROM showtimes s
    JOIN halls h ON h.id = s.hall_id`;

export const showtimeOut = (s) => ({
  id: s.id,
  movieId: s.movie_id,
  hall: { id: s.hall_id, name: s.hall_name },
  startsAt: s.starts_at,
  endsAt: s.ends_at,
  priceCents: s.price_cents,
  capacity: s.capacity,
  availableSeats: s.capacity - s.seats_sold,
  cancelled: s.cancelled_at !== null,
});

/** SELECT común para reservas con película, función, sala, usuario y asientos. */
export const RESERVATION_SELECT = `
  SELECT r.id, r.status, r.total_cents, r.created_at, r.cancelled_at,
         u.id AS user_id, u.name AS user_name, u.email AS user_email,
         s.id AS showtime_id, s.starts_at, s.cancelled_at AS showtime_cancelled_at,
         h.id AS hall_id, h.name AS hall_name,
         m.id AS movie_id, m.title AS movie_title,
         (SELECT json_group_array(json_object('id', se.id, 'row', se.row_label, 'number', se.seat_number))
            FROM reservation_seats rs JOIN seats se ON se.id = rs.seat_id
           WHERE rs.reservation_id = r.id) AS seats_json
    FROM reservations r
    JOIN users u     ON u.id = r.user_id
    JOIN showtimes s ON s.id = r.showtime_id
    JOIN halls h     ON h.id = s.hall_id
    JOIN movies m    ON m.id = s.movie_id`;

const seatSort = (a, b) => a.row.localeCompare(b.row) || a.number - b.number;

export const reservationOut = (r, { includeUser = false } = {}) => ({
  id: r.id,
  status: r.status,
  totalCents: r.total_cents,
  createdAt: r.created_at,
  cancelledAt: r.cancelled_at,
  ...(includeUser ? { user: { id: r.user_id, name: r.user_name, email: r.user_email } } : {}),
  movie: { id: r.movie_id, title: r.movie_title },
  showtime: { id: r.showtime_id, startsAt: r.starts_at, hall: { id: r.hall_id, name: r.hall_name } },
  seats: JSON.parse(r.seats_json)
    .sort(seatSort)
    .map((s) => ({ ...s, label: `${s.row}${s.number}` })),
});
