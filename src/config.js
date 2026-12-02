const DEV_SECRET = 'dev-secret-change-me';

export function loadConfig(env = process.env) {
  const config = {
    port: Number(env.PORT ?? 3000),
    dbFile: env.DB_FILE ?? 'data/cinema.db',
    jwtSecret: env.JWT_SECRET ?? DEV_SECRET,
    jwtExpiresIn: env.JWT_EXPIRES_IN ?? '2h',
    cleaningBufferMinutes: Number(env.CLEANING_BUFFER_MINUTES ?? 15),
    maxSeatsPerReservation: Number(env.MAX_SEATS_PER_RESERVATION ?? 10),
    admin: {
      name: env.ADMIN_NAME ?? 'Administrador',
      email: (env.ADMIN_EMAIL ?? 'admin@cine.local').toLowerCase(),
      password: env.ADMIN_PASSWORD ?? 'Admin12345',
    },
  };
  if (config.jwtSecret === DEV_SECRET && env.NODE_ENV === 'production') {
    throw new Error('Define JWT_SECRET en producción');
  }
  return config;
}
