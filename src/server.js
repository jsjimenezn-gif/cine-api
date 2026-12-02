import { loadConfig } from './config.js';
import { ensureDefaultGenres, ensureInitialAdmin, openDb } from './db.js';
import { createApp } from './app.js';

const config = loadConfig();
const db = openDb(config.dbFile);
ensureDefaultGenres(db);
if (ensureInitialAdmin(db, config.admin).created) {
  console.log(`Administrador inicial creado: ${config.admin.email} (cambia ADMIN_PASSWORD en producción)`);
}

createApp({ db, config }).listen(config.port, () => {
  console.log(`API de reservas escuchando en http://localhost:${config.port}`);
});
