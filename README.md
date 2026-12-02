# Cine API

Proyecto Backend desarrollado con Java y Spring Boot.

## URL del proyecto

https://roadmap.sh/projects/movie-reservation-system
 
# API de reserva de entradas de cine

[![CI](https://github.com/jsjimenezn-gif/cine-api/actions/workflows/ci.yml/badge.svg)](https://github.com/jsjimenezn-gif/cine-api/actions/workflows/ci.yml)

Backend REST con registro/login (JWT), roles `user` / `admin`, gestión de películas, géneros, salas y funciones,
reserva de asientos **sin overbooking** e informes de ocupación e ingresos.

**Stack:** Node.js ≥ 22.13 · Express 5 · SQLite (módulo nativo `node:sqlite`, sin dependencias nativas) · bcryptjs · jsonwebtoken.

## Puesta en marcha

```bash
npm install
npm run seed:demo   # opcional: 2 salas, 3 películas y funciones para los próximos 3 días
npm start           # http://localhost:3000
npm test            # 11 pruebas de extremo a extremo
```

Al arrancar se crea el **administrador inicial** si no hay ninguno (por defecto `admin@cine.local` / `Admin12345`).

| Variable | Por defecto | Uso |
|---|---|---|
| `PORT` | `3000` | Puerto HTTP |
| `DB_FILE` | `data/cinema.db` | Fichero SQLite (`:memory:` para pruebas) |
| `JWT_SECRET` | secreto de desarrollo | **Obligatorio** con `NODE_ENV=production` |
| `JWT_EXPIRES_IN` | `2h` | Caducidad del token |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | ver arriba | Administrador inicial |
| `CLEANING_BUFFER_MINUTES` | `15` | Margen de limpieza entre funciones de una sala |
| `MAX_SEATS_PER_RESERVATION` | `10` | Asientos máximos por reserva |

## Modelo de datos

```
users ─────────────┐
                   │1..n
genres ─n:m─ movies ──1..n── showtimes ──1..n── reservations ──1..n── reservation_seats
                              │n..1                                     │n..1
                             halls ──1..n── seats ──────────────────────┘
```

- **movies**: título, descripción, `poster_url`, duración. Borrado lógico (`deleted_at`) para conservar el histórico de ingresos.
- **movie_genres**: relación muchos a muchos con **genres**.
- **halls / seats**: cada sala genera su cuadrícula de asientos (filas A–Z × números). Un asiento es una fila propia para poder reservarlo.
- **showtimes**: película + sala + `starts_at` / `ends_at` + precio. `ends_at = inicio + duración + margen de limpieza`. Se cancelan (`cancelled_at`), no se borran.
- **reservations**: usuario + función + estado (`confirmed` / `cancelled`) + total.
- **reservation_seats**: un registro por asiento con el **precio pagado** (si el precio de la función cambia, el histórico no se altera) y `active` (1 mientras la reserva está confirmada).

El esquema completo está en [src/schema.sql](src/schema.sql). Las fechas se guardan en UTC con formato ISO-8601 uniforme, así que se comparan como texto.

## Decisiones de diseño

### Cómo se evita el overbooking
Tres capas, de más amigable a más estricta ([src/routes/reservations.js](src/routes/reservations.js)):
1. **Transacción `BEGIN IMMEDIATE`**: toma el bloqueo de escritura antes de leer, así “comprobar que el asiento está libre” e “insertarlo” son atómicos.
2. **Comprobación explícita** de los asientos ocupados → `409` con la lista exacta (`details.takenSeats`) para que el cliente pueda refrescar el mapa.
3. **Índice único parcial** `UNIQUE (showtime_id, seat_id) WHERE active = 1`: la propia base de datos rechaza un segundo asiento activo para la misma función, aunque un bug se saltara las capas anteriores. Al ser *parcial*, los asientos de reservas canceladas quedan libres para volver a venderse.

Además, un *trigger* impide reservar un asiento que no pertenece a la sala de la función. La prueba “peticiones concurrentes” lanza 6 reservas simultáneas del mismo asiento y verifica que solo una gana.

> Con PostgreSQL el equivalente sería el mismo índice único parcial más `SELECT … FOR UPDATE` sobre la función, o un nivel de aislamiento `SERIALIZABLE`.

### Programación de funciones
Una sala no puede tener dos funciones solapadas: dos intervalos `[a1, b1)` y `[a2, b2)` se solapan si `a1 < b2 AND a2 < b1`. La comprobación se hace dentro de la misma transacción que inserta, y devuelve `409` con la función en conflicto. Las funciones solo se programan en el futuro, y su hora o sala solo se puede cambiar mientras no tengan entradas vendidas (el precio sí, y solo afecta a ventas nuevas).

### Cancelaciones
- Un usuario solo cancela reservas **confirmadas** de funciones **que no han empezado**.
- Si el admin cancela una función, se cancelan todas sus reservas y se liberan los asientos.
- Una película no se puede borrar si tiene funciones futuras con ventas; las futuras sin ventas se cancelan con ella.

### Autenticación y autorización
- Contraseñas con bcrypt; JWT con `sub` = id de usuario.
- El usuario se **relee de la base de datos en cada petición**, así que promover o degradar a alguien tiene efecto inmediato sin esperar a que caduque el token.
- El registro siempre crea usuarios normales; solo un admin puede promover a otros, y no se puede quitar el rol al último admin.
- Las reservas ajenas devuelven `404` (no `403`) para no revelar qué ids existen.

### Informes
Calculados con SQL sobre `reservation_seats` activos: capacidad = asientos de la sala, ingresos = suma del precio pagado. Filtran por la fecha de inicio de la función (`from` / `to` inclusivos, `tz` opcional).

## Endpoints

Autenticación con cabecera `Authorization: Bearer <token>`. 🔓 público · 👤 usuario autenticado · 🛡️ admin.

| Método | Ruta | | Descripción |
|---|---|---|---|
| POST | `/auth/register` | 🔓 | `{name, email, password}` → `{user, token}` |
| POST | `/auth/login` | 🔓 | `{email, password}` → `{user, token}` |
| GET | `/auth/me` | 👤 | Usuario actual |
| GET | `/genres` | 🔓 | Géneros con nº de películas |
| POST / DELETE | `/genres`, `/genres/:id` | 🛡️ | Crear / borrar género |
| GET | `/movies?genre=&search=&page=&limit=` | 🔓 | Listado (género por id o nombre) |
| GET | `/movies/:id` | 🔓 | Detalle + próximas funciones |
| POST | `/movies` | 🛡️ | `{title, description, posterUrl, durationMinutes, genreIds[]}` |
| PATCH | `/movies/:id` | 🛡️ | Actualización parcial |
| DELETE | `/movies/:id` | 🛡️ | Borrado lógico |
| GET | `/showtimes?date=YYYY-MM-DD&tz=-05:00&genre=&movieId=` | 🔓 | **Películas y sus funciones para una fecha** (por defecto hoy) |
| GET | `/showtimes/:id` | 🔓 | Detalle de función |
| GET | `/showtimes/:id/seats` | 🔓 | Mapa de asientos con disponibilidad |
| POST | `/showtimes` | 🛡️ | `{movieId, hallId, startsAt, priceCents}` (`startsAt` con zona, p. ej. `2026-12-05T20:30:00-05:00`) |
| PATCH | `/showtimes/:id` | 🛡️ | `{startsAt?, hallId?, priceCents?}` |
| DELETE | `/showtimes/:id` | 🛡️ | Cancela la función y sus reservas |
| POST | `/reservations` | 👤 | `{showtimeId, seatIds[]}` |
| GET | `/reservations?scope=upcoming\|past\|all` | 👤 | Mis reservas |
| GET | `/reservations/:id` | 👤 | Detalle (propia, o cualquiera si admin) |
| DELETE | `/reservations/:id` | 👤 | Cancelar (solo próximas) |
| GET / POST | `/admin/halls` | 🛡️ | Listar / crear sala `{name, rows, seatsPerRow}` |
| GET | `/admin/users?role=` | 🛡️ | Usuarios |
| PATCH | `/admin/users/:id/role` | 🛡️ | `{role: "admin" \| "user"}` |
| GET | `/admin/reservations?from=&to=&status=&movieId=&userId=` | 🛡️ | Todas las reservas |
| GET | `/admin/reports/summary?from=&to=` | 🛡️ | Totales y desglose por película: capacidad, ocupación, ingresos |
| GET | `/admin/reports/showtimes?from=&to=&movieId=` | 🛡️ | Ocupación e ingresos por función |

Importes en céntimos (`priceCents`, `totalCents`, `revenueCents`). Errores: `{ "error": "...", "details"?: {...} }` con `400`, `401`, `403`, `404` o `409`.

### Ejemplo rápido

```bash
TOKEN=$(curl -s -X POST localhost:3000/auth/register -H 'content-type: application/json' \
  -d '{"name":"Ana","email":"ana@ej.com","password":"secreto123"}' | jq -r .token)
curl -s "localhost:3000/showtimes?date=2026-12-03"                 # cartelera del día
curl -s localhost:3000/showtimes/1/seats                            # asientos libres
curl -s -X POST localhost:3000/reservations -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"showtimeId":1,"seatIds":[5,6]}'
```

## Estructura

```
src/
  server.js          arranque + admin inicial
  app.js             montaje de rutas y gestor de errores
  config.js          variables de entorno
  db.js              conexión, transacciones, datos iniciales
  schema.sql         tablas, índices, índice único parcial y trigger
  seed-demo.js       datos de ejemplo
  middleware/auth.js JWT y control de rol
  routes/            auth, genres, movies, showtimes, reservations, admin (users, halls, informes)
  lib/               validación, fechas, formato de respuestas, errores HTTP
test/api.test.js     pruebas de extremo a extremo
```

## Posibles mejoras
- Bloqueo temporal de asientos (“hold” de 5–10 min) mientras el usuario paga, con caducidad.
- Precios por tipo de asiento (VIP, accesible) y salas con distribución irregular.
- Subida de pósters a almacenamiento de objetos en lugar de URL.
- Rate limiting en `/auth/login` y refresh tokens.
- Migrar a PostgreSQL si se escalan varias instancias de la API.
