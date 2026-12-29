// Connexion à l'espace salon : mots de passe chiffrés et jetons de session.
// Uniquement le module "crypto" intégré à Node.js, aucune dépendance en plus.

const crypto = require('crypto');

const SUPER_ADMIN_NAME = 'admin';
const SESSION_HOURS = 12;
const REMEMBER_HOURS = 30 * 24; // avec « Rester connecté » : 30 jours après la dernière ouverture

// ---------- Mots de passe ----------

// Empreinte "sel:hash" avec scrypt : le mot de passe lui-même n'est jamais stocké.
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function checkPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(String(password), salt, 64);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}

// Compare deux textes en temps constant (pour ADMIN_PASSWORD).
function sameText(a, b) {
  const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

// ---------- Jetons de session ----------
// Un jeton contient le rôle, l'identifiant, l'empreinte du compte et la date d'expiration, signé
// avec une clé dérivée d'ADMIN_PASSWORD. Changer ADMIN_PASSWORD déconnecte donc tout le monde.

function secret() {
  return crypto.createHash('sha256').update(`session:${process.env.ADMIN_PASSWORD}`).digest();
}

function sign(data) {
  return crypto.createHmac('sha256', secret()).update(data).digest('base64url');
}

// Empreinte d'un compte (`barber`, ou null pour le super admin). Elle change avec le mot de passe :
// en changer déconnecte les téléphones du membre et arrête leurs notifications.
function accountKey(barber) {
  return sign(barber ? `account:${barber.id}:${barber.password_hash}` : 'account:super');
}

// `barber` : le membre qui se connecte, ou null pour le super admin.
function createToken(barber, remember = false) {
  const hours = remember ? REMEMBER_HOURS : SESSION_HOURS;
  const payload = Buffer.from(JSON.stringify({
    role: barber ? 'admin' : 'super',
    id: barber ? barber.id : null,
    key: accountKey(barber),
    remember,
    exp: Date.now() + hours * 3600 * 1000,
  })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

// Renvoie { role, id, key, remember } si le jeton est valide, sinon null.
function readToken(token) {
  const [payload, signature] = String(token || '').split('.');
  if (!payload || !signature) return null;
  const expected = sign(payload);
  if (signature.length !== expected.length
    || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp > Date.now() ? { role: data.role, id: data.id, key: data.key, remember: Boolean(data.remember) } : null;
  } catch {
    return null;
  }
}

// ---------- Protection contre les essais de mots de passe ----------
// Au-delà de 10 échecs en 15 minutes depuis la même adresse, la connexion est bloquée.

const failures = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;

function isBlocked(ip) {
  const entry = failures.get(ip);
  if (!entry || Date.now() - entry.first > WINDOW_MS) return false;
  return entry.count >= MAX_FAILURES;
}

function recordFailure(ip) {
  const entry = failures.get(ip);
  if (!entry || Date.now() - entry.first > WINDOW_MS) failures.set(ip, { count: 1, first: Date.now() });
  else entry.count += 1;
}

// Oublie les adresses dont le délai est passé, pour ne pas les garder sans raison.
setInterval(() => {
  for (const [ip, entry] of failures) if (Date.now() - entry.first > WINDOW_MS) failures.delete(ip);
}, WINDOW_MS).unref();

function clearFailures(ip) {
  failures.delete(ip);
}

module.exports = {
  SUPER_ADMIN_NAME,
  hashPassword, checkPassword, sameText,
  createToken, readToken, accountKey,
  isBlocked, recordFailure, clearFailures,
};
