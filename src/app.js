import express from 'express';
import { authenticate, requireAdmin } from './middleware/auth.js';
import { HttpError } from './lib/http.js';
import { authRoutes } from './routes/auth.js';
import { genreRoutes } from './routes/genres.js';
import { movieRoutes } from './routes/movies.js';
import { showtimeRoutes } from './routes/showtimes.js';
import { reservationRoutes } from './routes/reservations.js';
import { adminRoutes } from './routes/admin.js';

export function createApp({ db, config }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const auth = authenticate({ db, config });
  const ctx = { db, config, auth, requireAdmin };

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use('/auth', authRoutes(ctx));
  app.use('/genres', genreRoutes(ctx));
  app.use('/movies', movieRoutes(ctx));
  app.use('/showtimes', showtimeRoutes(ctx));
  app.use('/reservations', auth, reservationRoutes(ctx));
  app.use('/admin', auth, requireAdmin, adminRoutes(ctx));

  app.use((_req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message, ...(err.details ? { details: err.details } : {}) });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
    console.error(err);
    res.status(500).json({ error: 'Error interno' });
  });

  return app;
}
