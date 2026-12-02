import jwt from 'jsonwebtoken';
import { forbidden, unauthorized } from '../lib/http.js';

export function signToken(user, config) {
  return jwt.sign({ sub: String(user.id), role: user.role }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  });
}

/**
 * Exige un token Bearer válido. El usuario se vuelve a leer de la base de datos en cada petición,
 * así un cambio de rol (o un usuario eliminado) se aplica al instante y no depende del contenido del token.
 */
export function authenticate({ db, config }) {
  const findUser = db.prepare('SELECT * FROM users WHERE id = ?');
  return (req, _res, next) => {
    const header = req.get('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) throw unauthorized('Falta el token (Authorization: Bearer <token>)');
    let payload;
    try {
      payload = jwt.verify(token, config.jwtSecret);
    } catch {
      throw unauthorized('Token inválido o caducado');
    }
    const user = findUser.get(Number(payload.sub));
    if (!user) throw unauthorized('El usuario ya no existe');
    req.user = user;
    next();
  };
}

export const requireAdmin = (req, _res, next) => {
  if (req.user?.role !== 'admin') throw forbidden('Solo los administradores pueden hacer esto');
  next();
};
