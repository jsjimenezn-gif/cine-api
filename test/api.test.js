import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, ensureDefaultGenres, ensureInitialAdmin } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';

const config = loadConfig({ DB_FILE: ':memory:', JWT_SECRET: 'test-secret' });
const db = openDb(':memory:');
ensureDefaultGenres(db);
ensureInitialAdmin(db, config.admin);

let server;
let base;

before(async () => {
  server = createApp({ db, config }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function api(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const inDays = (d, hhmm) => {
  const date = new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
  return `${date}T${hhmm}:00Z`;
};

// Estado compartido entre pasos (los tests de node:test en un fichero se ejecutan en orden).
const s = {};

test('registro, login y roles', async () => {
  const admin = await api('POST', '/auth/login', { body: { email: config.admin.email, password: config.admin.password } });
  assert.equal(admin.status, 200);
  assert.equal(admin.body.user.role, 'admin');
  s.admin = admin.body.token;

  const reg = await api('POST', '/auth/register', { body: { name: 'Ana', email: 'ana@test.com', password: 'secreto123' } });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.user.role, 'user');
  s.ana = reg.body.token;
  s.anaId = reg.body.user.id;

  const dup = await api('POST', '/auth/register', { body: { name: 'Ana', email: 'ANA@test.com', password: 'secreto123' } });
  assert.equal(dup.status, 409);

  const bad = await api('POST', '/auth/login', { body: { email: 'ana@test.com', password: 'incorrecta' } });
  assert.equal(bad.status, 401);

  const bob = await api('POST', '/auth/register', { body: { name: 'Bob', email: 'bob@test.com', password: 'secreto123' } });
  s.bob = bob.body.token;
  s.bobId = bob.body.user.id;

  assert.equal((await api('GET', '/auth/me')).status, 401);
  assert.equal((await api('GET', '/auth/me', { token: s.ana })).body.user.email, 'ana@test.com');
});

test('un usuario normal no puede administrar', async () => {
  const r = await api('POST', '/movies', { token: s.ana, body: {} });
  assert.equal(r.status, 403);
  assert.equal((await api('GET', '/admin/reports/summary', { token: s.ana })).status, 403);
  assert.equal((await api('PATCH', `/admin/users/${s.bobId}/role`, { token: s.ana, body: { role: 'admin' } })).status, 403);
});

test('el admin crea sala, película y funciones; no se permiten solapes', async () => {
  const hall = await api('POST', '/admin/halls', { token: s.admin, body: { name: 'Sala Test', rows: 3, seatsPerRow: 4 } });
  assert.equal(hall.status, 201);
  assert.equal(hall.body.hall.capacity, 12);
  s.hallId = hall.body.hall.id;

  const { body: g } = await api('GET', '/genres');
  const drama = g.genres.find((x) => x.name === 'Drama').id;

  const movie = await api('POST', '/movies', {
    token: s.admin,
    body: { title: 'Película Test', description: 'Desc', posterUrl: 'https://img.test/p.jpg', durationMinutes: 100, genreIds: [drama] },
  });
  assert.equal(movie.status, 201);
  assert.deepEqual(movie.body.movie.genres.map((x) => x.name), ['Drama']);
  s.movieId = movie.body.movie.id;

  const st = await api('POST', '/showtimes', {
    token: s.admin,
    body: { movieId: s.movieId, hallId: s.hallId, startsAt: inDays(2, '18:00'), priceCents: 900 },
  });
  assert.equal(st.status, 201);
  s.showtimeId = st.body.showtime.id;
  // 100 min de película + 15 de limpieza
  assert.equal(st.body.showtime.endsAt, new Date(new Date(inDays(2, '18:00')).getTime() + 115 * 60_000).toISOString());

  const clash = await api('POST', '/showtimes', {
    token: s.admin,
    body: { movieId: s.movieId, hallId: s.hallId, startsAt: inDays(2, '19:30'), priceCents: 900 },
  });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.details.conflictingShowtime.id, s.showtimeId);

  const ok = await api('POST', '/showtimes', {
    token: s.admin,
    body: { movieId: s.movieId, hallId: s.hallId, startsAt: inDays(2, '19:55'), priceCents: 1000 },
  });
  assert.equal(ok.status, 201, 'empieza justo cuando la anterior deja la sala libre');

  const past = await api('POST', '/showtimes', {
    token: s.admin,
    body: { movieId: s.movieId, hallId: s.hallId, startsAt: '2020-01-01T10:00:00Z', priceCents: 900 },
  });
  assert.equal(past.status, 400);
});

test('cartelera por fecha y filtro por género', async () => {
  const date = inDays(2, '00:00').slice(0, 10);
  const r = await api('GET', `/showtimes?date=${date}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.movies.length, 1);
  assert.equal(r.body.movies[0].showtimes.length, 2);
  assert.equal(r.body.movies[0].showtimes[0].availableSeats, 12);

  const other = await api('GET', `/showtimes?date=${date}&genre=Comedia`);
  assert.equal(other.body.movies.length, 0);

  const list = await api('GET', '/movies?genre=drama&search=test');
  assert.equal(list.body.total, 1);
});

test('reservar asientos sin overbooking', async () => {
  const map = await api('GET', `/showtimes/${s.showtimeId}/seats`);
  assert.equal(map.body.rows.length, 3);
  const [a1, a2, a3] = map.body.rows[0].seats.map((x) => x.id);
  s.seats = { a1, a2, a3 };

  const r = await api('POST', '/reservations', { token: s.ana, body: { showtimeId: s.showtimeId, seatIds: [a1, a2] } });
  assert.equal(r.status, 201);
  assert.equal(r.body.reservation.totalCents, 1800);
  assert.deepEqual(r.body.reservation.seats.map((x) => x.label), ['A1', 'A2']);
  s.anaReservation = r.body.reservation.id;

  const dup = await api('POST', '/reservations', { token: s.bob, body: { showtimeId: s.showtimeId, seatIds: [a2, a3] } });
  assert.equal(dup.status, 409);
  assert.deepEqual(dup.body.details.takenSeats.map((x) => x.label), ['A2']);

  const after = await api('GET', `/showtimes/${s.showtimeId}/seats`);
  assert.equal(after.body.availableSeats, 10);
  assert.equal(after.body.rows[0].seats[2].available, true, 'A3 sigue libre porque la reserva fallida se deshizo');

  // Asiento de otra sala
  const foreign = await api('POST', '/reservations', { token: s.bob, body: { showtimeId: s.showtimeId, seatIds: [999999] } });
  assert.equal(foreign.status, 400);
});

test('peticiones concurrentes por el mismo asiento: solo una gana', async () => {
  const seat = (await api('GET', `/showtimes/${s.showtimeId}/seats`)).body.rows[2].seats[0].id;
  const tokens = [s.ana, s.bob, s.ana, s.bob, s.ana, s.bob];
  const results = await Promise.all(
    tokens.map((token) => api('POST', '/reservations', { token, body: { showtimeId: s.showtimeId, seatIds: [seat] } })),
  );
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, tokens.length - 1);
  // Garantía de la base de datos: el índice único parcial impide duplicados aunque se salte la lógica de la API.
  assert.throws(
    () => db.prepare('INSERT INTO reservation_seats (reservation_id, showtime_id, seat_id, price_cents) VALUES (?, ?, ?, 0)').run(s.anaReservation, s.showtimeId, seat),
    /UNIQUE constraint failed/,
  );
});

test('ver y cancelar mis reservas; el asiento vuelve a estar libre', async () => {
  const mine = await api('GET', '/reservations', { token: s.ana });
  assert.ok(mine.body.reservations.some((r) => r.id === s.anaReservation));

  assert.equal((await api('GET', `/reservations/${s.anaReservation}`, { token: s.bob })).status, 404);
  assert.equal((await api('DELETE', `/reservations/${s.anaReservation}`, { token: s.bob })).status, 404);

  const c = await api('DELETE', `/reservations/${s.anaReservation}`, { token: s.ana });
  assert.equal(c.status, 200);
  assert.equal(c.body.reservation.status, 'cancelled');
  assert.equal((await api('DELETE', `/reservations/${s.anaReservation}`, { token: s.ana })).status, 409);

  const rebook = await api('POST', '/reservations', { token: s.bob, body: { showtimeId: s.showtimeId, seatIds: [s.seats.a1, s.seats.a2] } });
  assert.equal(rebook.status, 201, 'los asientos cancelados se pueden volver a reservar');
  s.bobReservation = rebook.body.reservation.id;
});

test('no se puede reservar ni cancelar una función pasada', async () => {
  // Se inserta directamente una función que ya ocurrió, con una reserva.
  const past = db
    .prepare(`INSERT INTO showtimes (movie_id, hall_id, starts_at, ends_at, price_cents) VALUES (?, ?, '2025-01-01T18:00:00.000Z', '2025-01-01T20:00:00.000Z', 500)`)
    .run(s.movieId, s.hallId).lastInsertRowid;
  const resId = db.prepare(`INSERT INTO reservations (user_id, showtime_id, total_cents) VALUES (?, ?, 500)`).run(s.anaId, past).lastInsertRowid;
  db.prepare(`INSERT INTO reservation_seats (reservation_id, showtime_id, seat_id, price_cents) VALUES (?, ?, ?, 500)`).run(resId, past, s.seats.a3);

  assert.equal((await api('POST', '/reservations', { token: s.ana, body: { showtimeId: past, seatIds: [s.seats.a1] } })).status, 409);
  assert.equal((await api('DELETE', `/reservations/${resId}`, { token: s.ana })).status, 409);

  const pastList = await api('GET', '/reservations?scope=past', { token: s.ana });
  assert.deepEqual(pastList.body.reservations.map((r) => r.id), [Number(resId)]);
  s.pastShowtime = past;
});

test('informes del admin: reservas, capacidad e ingresos', async () => {
  const sum = await api('GET', '/admin/reports/summary', { token: s.admin });
  assert.equal(sum.status, 200);
  // Función 1: 2 (Bob) + 1 (concurrente) = 3 asientos a 9 €; función pasada: 1 a 5 €; función 2: 0
  assert.equal(sum.body.totals.seatsSold, 4);
  assert.equal(sum.body.totals.revenueCents, 3 * 900 + 500);
  assert.equal(sum.body.totals.capacity, 36);
  assert.equal(sum.body.totals.cancelledReservations, 1);
  assert.equal(sum.body.byMovie[0].movie.id, s.movieId);

  const shows = await api('GET', `/admin/reports/showtimes?movieId=${s.movieId}`, { token: s.admin });
  const first = shows.body.showtimes.find((x) => x.id === s.showtimeId);
  assert.equal(first.seatsSold, 3);
  assert.equal(first.occupancyPct, 25);

  const all = await api('GET', '/admin/reservations?status=confirmed', { token: s.admin });
  assert.equal(all.body.total, 3);
  assert.ok(all.body.reservations.every((r) => r.user.email));
});

test('cancelar una función cancela sus reservas; no se puede mover si hay ventas', async () => {
  const move = await api('PATCH', `/showtimes/${s.showtimeId}`, { token: s.admin, body: { startsAt: inDays(3, '10:00') } });
  assert.equal(move.status, 409);
  const price = await api('PATCH', `/showtimes/${s.showtimeId}`, { token: s.admin, body: { priceCents: 1200 } });
  assert.equal(price.status, 200);

  const delMovie = await api('DELETE', `/movies/${s.movieId}`, { token: s.admin });
  assert.equal(delMovie.status, 409, 'no se borra una película con funciones futuras vendidas');

  const c = await api('DELETE', `/showtimes/${s.showtimeId}`, { token: s.admin });
  assert.equal(c.status, 200);
  assert.equal(c.body.cancelledReservations, 2);
  const bobs = await api('GET', `/reservations/${s.bobReservation}`, { token: s.bob });
  assert.equal(bobs.body.reservation.status, 'cancelled');

  assert.equal((await api('DELETE', `/movies/${s.movieId}`, { token: s.admin })).status, 204);
  assert.equal((await api('GET', `/movies/${s.movieId}`)).status, 404);
});

test('solo un admin promueve a otros y no se puede quitar el último admin', async () => {
  const p = await api('PATCH', `/admin/users/${s.bobId}/role`, { token: s.admin, body: { role: 'admin' } });
  assert.equal(p.status, 200);
  assert.equal((await api('GET', '/admin/reports/summary', { token: s.bob })).status, 200, 'el cambio de rol aplica al instante');

  const admins = (await api('GET', '/admin/users?role=admin', { token: s.admin })).body.users;
  const initialId = admins.find((u) => u.email === config.admin.email).id;
  assert.equal((await api('PATCH', `/admin/users/${s.bobId}/role`, { token: s.admin, body: { role: 'user' } })).status, 200);
  const last = await api('PATCH', `/admin/users/${initialId}/role`, { token: s.admin, body: { role: 'user' } });
  assert.equal(last.status, 409);
});
