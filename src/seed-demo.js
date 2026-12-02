// Datos de ejemplo: salas, películas y funciones para los próximos 3 días. Idempotente.
import { loadConfig } from './config.js';
import { ensureDefaultGenres, ensureInitialAdmin, openDb, transaction } from './db.js';

const config = loadConfig();
const db = openDb(config.dbFile);
ensureDefaultGenres(db);
ensureInitialAdmin(db, config.admin);

if (db.prepare('SELECT COUNT(*) AS n FROM movies').get().n > 0) {
  console.log('Ya hay películas; no se cargan datos de ejemplo.');
  process.exit(0);
}

const genreId = (name) => db.prepare('SELECT id FROM genres WHERE name = ?').get(name).id;

const halls = [
  { name: 'Sala 1', rows: 8, seatsPerRow: 12 },
  { name: 'Sala 2', rows: 6, seatsPerRow: 10 },
];
const movies = [
  { title: 'El último horizonte', description: 'Una tripulación busca un planeta habitable.', duration: 128, genres: ['Ciencia ficción', 'Drama'] },
  { title: 'Risas en la oficina', description: 'Comedia sobre un equipo que no se soporta.', duration: 95, genres: ['Comedia'] },
  { title: 'La casa del fondo', description: 'Algo vive en la última casa de la calle.', duration: 104, genres: ['Terror', 'Thriller'] },
];
// Horas de inicio (UTC) por sala; con margen de limpieza no se solapan.
const schedule = [
  { hall: 0, movie: 0, times: ['15:00', '19:00'] },
  { hall: 1, movie: 1, times: ['14:00', '16:30'] },
  { hall: 1, movie: 2, times: ['20:00'] },
];

transaction(db, () => {
  const hallIds = halls.map((h) => {
    const id = db.prepare('INSERT INTO halls (name, rows, seats_per_row) VALUES (?, ?, ?)').run(h.name, h.rows, h.seatsPerRow).lastInsertRowid;
    const seat = db.prepare('INSERT INTO seats (hall_id, row_label, seat_number) VALUES (?, ?, ?)');
    for (let r = 0; r < h.rows; r++) for (let n = 1; n <= h.seatsPerRow; n++) seat.run(id, String.fromCharCode(65 + r), n);
    return id;
  });
  const movieRows = movies.map((m, i) => {
    const id = db
      .prepare('INSERT INTO movies (title, description, poster_url, duration_minutes) VALUES (?, ?, ?, ?)')
      .run(m.title, m.description, `https://picsum.photos/seed/movie${i + 1}/400/600`, m.duration).lastInsertRowid;
    for (const g of m.genres) db.prepare('INSERT INTO movie_genres VALUES (?, ?)').run(id, genreId(g));
    return { id, duration: m.duration };
  });
  for (let day = 1; day <= 3; day++) {
    const date = new Date(Date.now() + day * 86_400_000).toISOString().slice(0, 10);
    for (const s of schedule) {
      for (const t of s.times) {
        const start = new Date(`${date}T${t}:00Z`);
        const end = new Date(start.getTime() + (movieRows[s.movie].duration + config.cleaningBufferMinutes) * 60_000);
        db.prepare('INSERT INTO showtimes (movie_id, hall_id, starts_at, ends_at, price_cents) VALUES (?, ?, ?, ?, ?)').run(
          movieRows[s.movie].id,
          hallIds[s.hall],
          start.toISOString(),
          end.toISOString(),
          850,
        );
      }
    }
  }
});

console.log('Datos de ejemplo cargados: 2 salas, 3 películas y funciones para los próximos 3 días.');
