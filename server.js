const express = require('express');
const path = require('path');
const db = require('./db');
const auth = require('./auth');
const mailer = require('./mailer');
const push = require('./push');

// ---------- Réglages du salon ----------
// Les prestations et l'équipe se gèrent depuis l'espace super admin (/admin).
const SALON = {
  name: 'A.B Coiffure',
  phone: '07 58 01 54 20',
  openingMinutes: 9 * 60, // 9h00
  closingMinutes: 20 * 60, // 20h00 : un rendez-vous doit être terminé à cette heure
  slotStep: 15, // un créneau de départ toutes les 15 minutes
  daysAhead: 14, // réservation possible sur les 14 prochains jours
  minNoticeMinutes: 120, // un client réserve au moins 2 h à l'avance (à 15h, à partir de 17h)
  adminDaysAhead: 60, // le salon peut ajouter un rendez-vous jusqu'à 60 jours à l'avance
  timeZone: 'Europe/Paris',
};

// Les données des clients sont effacées ce nombre de jours après le rendez-vous.
// Si vous changez ce nombre, changez-le aussi dans les textes de index.html, admin.html et confidentialite.html.
const KEEP_DAYS = 30;

// ---------- Outils pour les dates et heures (toujours à l'heure de Paris) ----------

// Date du jour ("AAAA-MM-JJ") et minutes écoulées depuis minuit, à Paris.
function parisNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SALON.timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type).value;
  return {
    day: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

function addDays(day, count) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

function toTime(minutes) {
  const h = String(Math.floor(minutes / 60)).padStart(2, '0');
  const m = String(minutes % 60).padStart(2, '0');
  return `${h}:${m}`;
}

function toMinutes(time) {
  const match = /^(\d{2}):(\d{2})$/.exec(time || '');
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

// Jours réservables : aujourd'hui + les 13 suivants.
function bookableDays() {
  const today = parisNow().day;
  return Array.from({ length: SALON.daysAhead }, (_, i) => addDays(today, i));
}

// "Défrisage Pro" -> "defrisage-pro", rendu unique parmi les identifiants existants.
function makeId(name, existingIds) {
  const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'element';
  let id = base;
  for (let i = 2; existingIds.includes(id); i += 1) id = `${base}-${i}`;
  return id;
}

// Membre de l'équipe tel qu'on peut l'envoyer au navigateur (sans mot de passe).
// L'adresse de la photo change à chaque nouvelle photo, pour que le navigateur ne garde pas l'ancienne.
function publicBarber(b) {
  const photo = b.photo_version ? `/api/barbers/${encodeURIComponent(b.id)}/photo?v=${b.photo_version}` : null;
  return { id: b.id, name: b.name, description: b.description, photo };
}

function isEmail(text) {
  return text.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
}

// ---------- Logique de réservation ----------

// Transforme une liste d'identifiants en prestations, avec durée et prix totaux.
function pickServices(allServices, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return null;
  const unique = [...new Set(ids)];
  const chosen = unique.map((id) => allServices.find((s) => s.id === id));
  if (chosen.some((s) => !s)) return null;
  return {
    list: chosen,
    duration: chosen.reduce((sum, s) => sum + s.duration, 0),
    price: chosen.reduce((sum, s) => sum + s.price, 0),
  };
}

// Coiffeurs libres entre start et end, selon les réservations existantes.
function freeBarbers(barbers, bookings, start, end) {
  return barbers.filter((barber) =>
    !bookings.some((b) => b.barber === barber.id && b.start_min < end && start < b.end_min)
  );
}

// Vrai si cette heure est déjà passée ou, pour un client, trop proche de l'heure actuelle.
// `notice` : délai minimum en minutes avant le rendez-vous (0 pour le salon).
function isTooSoon(day, start, notice) {
  const now = parisNow();
  return day === now.day && (start <= now.minutes || start < now.minutes + notice);
}

// Heures de début possibles pour une durée et un coiffeur ("any" = peu importe).
function availableStarts(day, barbers, bookings, duration, barberId, notice) {
  const starts = [];
  for (let start = SALON.openingMinutes; start + duration <= SALON.closingMinutes; start += SALON.slotStep) {
    if (isTooSoon(day, start, notice)) continue;
    const free = freeBarbers(barbers, bookings, start, start + duration);
    const ok = barberId === 'any' ? free.length > 0 : free.some((b) => b.id === barberId);
    if (ok) starts.push(start);
  }
  return starts;
}

function isValidBarber(barbers, id) {
  return id === 'any' || barbers.some((b) => b.id === id);
}

// ---------- Application Express ----------

const app = express();
app.set('trust proxy', 1); // Render passe par un proxy : nécessaire pour connaître l'adresse du visiteur
// Les données envoyées sont limitées à 10 Ko, sauf pour les photos de l'équipe (300 Ko).
const smallJson = express.json({ limit: '10kb' });
const photoJson = express.json({ limit: '300kb' });
app.use((req, res, next) => (req.path.endsWith('/photo') ? photoJson : smallJson)(req, res, next));
// `extensions` permet d'ouvrir /admin au lieu de /admin.html
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// Informations du salon pour le site (prix, équipe, jours réservables).
app.get('/api/config', async (req, res) => {
  const [services, barbers] = await Promise.all([db.getServices(), db.getBarbers()]);
  res.json({ salon: SALON, services, barbers: barbers.map(publicBarber), days: bookableDays() });
});

// ---------- Créneaux et création de rendez-vous (site public et espace salon) ----------

// Calcule les créneaux libres pour l'espace salon (sans délai minimum). Renvoie { error } ou { slots, duration, price }.
async function findSlots({ day, serviceIds, barber, days }) {
  const [allServices, barbers] = await Promise.all([db.getServices(), db.getBarbers()]);
  const services = pickServices(allServices, serviceIds);
  if (!days.includes(day)) return { error: 'Jour invalide.' };
  if (!services) return { error: 'Choisissez au moins une prestation.' };
  if (!isValidBarber(barbers, barber)) return { error: 'Coiffeur invalide.' };

  const bookings = await db.getBookingsForDay(day);
  const slots = availableStarts(day, barbers, bookings, services.duration, barber, 0).map(toTime);
  return { slots, duration: services.duration, price: services.price };
}

// Adresse du site, pour les liens dans les e-mails (ex. https://ab-coiffure.onrender.com).
function siteUrl(req) {
  return `${req.protocol}://${req.get('host')}`;
}

// Vérifie et enregistre un rendez-vous, puis envoie l'e-mail de confirmation s'il y a une adresse.
// Renvoie { status, body } pour la réponse HTTP.
// `emailRequired` : obligatoire sur le site, facultatif quand le salon ajoute un rendez-vous.
// `notice` : délai minimum en minutes avant le rendez-vous (aucun quand le salon l'ajoute).
// `notify` : prévenir le salon sur ses téléphones (réservation faite par un client).
async function createBooking(input, { days, emailRequired, url, notice = 0, notify = false }) {
  const { day, time, barber } = input;
  const name = String(input.name || '').trim();
  const phone = String(input.phone || '').replace(/[\s.-]/g, '');
  const email = String(input.email || '').trim().toLowerCase();
  const comment = String(input.comment || '').trim();
  const [allServices, barbers] = await Promise.all([db.getServices(), db.getBarbers()]);
  const services = pickServices(allServices, input.services);
  const start = toMinutes(time);
  const fail = (error) => ({ status: 400, body: { error } });

  if (!days.includes(day)) return fail('Jour invalide.');
  if (!services) return fail('Choisissez au moins une prestation.');
  if (!isValidBarber(barbers, barber)) return fail('Coiffeur invalide.');
  if (start === null) return fail('Heure invalide.');
  if (name.length < 2 || name.length > 60) return fail('Indiquez le nom (2 à 60 caractères).');
  if (!/^(\+33|0)[1-9]\d{8}$/.test(phone)) return fail('Numéro de téléphone invalide (ex. 06 12 34 56 78).');
  if ((email || emailRequired) && !isEmail(email)) {
    return fail('Adresse e-mail invalide.');
  }
  if (comment.length > 500) return fail('Le commentaire est limité à 500 caractères.');

  if (notice && isTooSoon(day, start, notice)) {
    // 409 : le site recharge le planning, l'heure a pu devenir trop proche pendant la saisie.
    return { status: 409, body: { error: `Réservez au moins ${notice / 60} h à l'avance. Choisissez une heure plus tard ou appelez le salon.` } };
  }

  const end = start + services.duration;

  const booking = await db.bookSlot(day, (existing) => {
    // On revérifie ici, sous verrou, que le créneau est toujours libre.
    if (!availableStarts(day, barbers, existing, services.duration, barber, notice).includes(start)) return null;
    const free = freeBarbers(barbers, existing, start, end);
    const assigned = barber === 'any' ? free[0] : free.find((b) => b.id === barber);
    return {
      day,
      start_min: start,
      end_min: end,
      barber: assigned.id,
      services: services.list.map((s) => s.name).join(' + '),
      price: services.price,
      client_name: name,
      phone,
      email,
      comment,
    };
  });

  if (!booking) {
    return { status: 409, body: { error: 'Ce créneau vient d\'être pris. Choisissez-en un autre.' } };
  }
  const summary = {
    day: booking.day,
    time: toTime(booking.start_min),
    endTime: toTime(booking.end_min),
    barber: barbers.find((b) => b.id === booking.barber).name,
    services: booking.services,
    price: booking.price,
    name: booking.client_name,
  };
  if (booking.email) {
    await rememberMail(booking.email, booking.day);
    mailer.sendConfirmation({ ...summary, email: booking.email }, url);
  }
  if (notify) {
    const now = parisNow();
    const daysLeft = Math.round((Date.parse(booking.day) - Date.parse(now.day)) / 86_400_000);
    push.notifyBooking({
      ...summary,
      id: booking.id,
      barberId: booking.barber,
      minutesLeft: daysLeft * 1440 + booking.start_min - now.minutes,
    });
  }
  return { status: 201, body: summary };
}

// Retient qu'un e-mail part vers cette adresse, pour effacer plus tard l'historique d'envoi chez Brevo.
// Le rendez-vous est déjà enregistré : une erreur ici ne doit pas le faire échouer.
async function rememberMail(email, day) {
  if (!mailer.isConfigured()) return;
  try {
    await db.rememberMail(email, addDays(day, KEEP_DAYS));
  } catch (err) {
    console.error('Historique d\'envoi non noté :', err.message);
  }
}

// Photo d'un membre de l'équipe.
app.get('/api/barbers/:id/photo', async (req, res) => {
  const photo = await db.getBarberPhoto(req.params.id);
  if (!photo) return res.status(404).end();
  // Une heure seulement : une photo retirée doit disparaître vite, y compris chez les visiteurs.
  res.set('Cache-Control', 'public, max-age=3600');
  res.type('image/jpeg').send(photo);
});

// Planning de tous les jours réservables : /api/availability?services=adulte,barbe&barber=any
// `times` = toutes les heures de début du salon, `days[].free` = celles encore libres ce jour-là.
app.get('/api/availability', async (req, res) => {
  const days = bookableDays();
  const { barber } = req.query;
  const [allServices, barbers, bookings] = await Promise.all([
    db.getServices(), db.getBarbers(), db.getBookingsFrom(days[0]),
  ]);
  const services = pickServices(allServices, String(req.query.services || '').split(','));
  if (!services) return res.status(400).json({ error: 'Choisissez au moins une prestation.' });
  if (!isValidBarber(barbers, barber)) return res.status(400).json({ error: 'Coiffeur invalide.' });

  const times = [];
  for (let start = SALON.openingMinutes; start + services.duration <= SALON.closingMinutes; start += SALON.slotStep) {
    times.push(toTime(start));
  }
  res.json({
    duration: services.duration,
    times,
    days: days.map((day) => ({
      day,
      free: availableStarts(
        day, barbers, bookings.filter((b) => b.day === day), services.duration, barber, SALON.minNoticeMinutes,
      ).map(toTime),
    })),
  });
});

// Réservation par un client sur le site.
app.post('/api/bookings', async (req, res) => {
  const { status, body } = await createBooking(req.body || {}, {
    days: bookableDays(), emailRequired: true, url: siteUrl(req), notice: SALON.minNoticeMinutes, notify: true,
  });
  res.status(status).json(body);
});

// ---------- Espace salon : connexion ----------
// Super admin : nom "admin" + ADMIN_PASSWORD (défini sur Render).
// Membres de l'équipe : leur prénom + le mot de passe choisi par le super admin.

app.post('/api/admin/login', async (req, res) => {
  if (!process.env.ADMIN_PASSWORD) {
    return res.status(503).json({ error: 'ADMIN_PASSWORD n\'est pas configuré sur le serveur.' });
  }
  if (auth.isBlocked(req.ip)) {
    return res.status(429).json({ error: 'Trop d\'essais. Réessayez dans 15 minutes.' });
  }
  const name = String(req.body?.name || '').trim();
  const password = String(req.body?.password || '');
  const remember = req.body?.remember === true; // « Rester connecté »

  if (name.toLowerCase() === auth.SUPER_ADMIN_NAME) {
    if (auth.sameText(password, process.env.ADMIN_PASSWORD)) {
      auth.clearFailures(req.ip);
      return res.json({ token: auth.createToken(null, remember), role: 'super', name: 'Super admin' });
    }
  } else {
    const barbers = await db.getBarbers();
    const barber = barbers.find((b) => b.name.toLowerCase() === name.toLowerCase());
    if (barber && auth.checkPassword(password, barber.password_hash)) {
      auth.clearFailures(req.ip);
      return res.json({ token: auth.createToken(barber, remember), role: 'admin', name: barber.name });
    }
  }
  auth.recordFailure(req.ip);
  res.status(401).json({ error: 'Nom ou mot de passe incorrect.' });
});

// Vérifie le jeton envoyé dans l'en-tête "Authorization: Bearer ...".
// `superOnly` réserve la route au super admin.
function requireLogin(superOnly = false) {
  return async (req, res, next) => {
    if (!process.env.ADMIN_PASSWORD) return res.status(503).json({ error: 'ADMIN_PASSWORD n\'est pas configuré sur le serveur.' });
    const session = auth.readToken((req.get('authorization') || '').replace(/^Bearer /, ''));
    if (!session) return res.status(401).json({ error: 'Session expirée, reconnectez-vous.' });
    if (session.role === 'admin') {
      // Un membre supprimé ou dont le mot de passe a changé perd l'accès immédiatement.
      const barber = (await db.getBarbers()).find((b) => b.id === session.id);
      if (!barber || !barber.password_hash) return res.status(401).json({ error: 'Ce compte n\'existe plus.' });
      if (session.key !== auth.accountKey(barber)) return res.status(401).json({ error: 'Mot de passe modifié, reconnectez-vous.' });
      req.user = { role: 'admin', id: barber.id, name: barber.name, key: session.key };
      if (session.remember) req.newToken = () => auth.createToken(barber, true);
    } else {
      if (session.key !== auth.accountKey(null)) return res.status(401).json({ error: 'Session expirée, reconnectez-vous.' });
      req.user = { role: 'super', id: null, name: 'Super admin', key: session.key };
      if (session.remember) req.newToken = () => auth.createToken(null, true);
    }
    if (superOnly && req.user.role !== 'super') return res.status(403).json({ error: 'Réservé au super admin.' });
    next();
  };
}

// Avec « Rester connecté », chaque ouverture de l'application prolonge la connexion (nouveau jeton).
app.get('/api/admin/me', requireLogin(), (req, res) => {
  const { role, id, name } = req.user;
  res.json({ role, id, name, token: req.newToken?.() });
});

// ---------- Notifications sur le téléphone ----------
// Un membre est prévenu de ses propres rendez-vous ; le super admin de tous.

app.get('/api/admin/push', requireLogin(), (req, res) => res.json({ publicKey: push.getPublicKey() }));

app.post('/api/admin/push', requireLogin(), async (req, res) => {
  const subscription = push.readSubscription(req.body);
  if (!subscription) return res.status(400).json({ error: 'Ce navigateur ne permet pas les notifications.' });
  await push.subscribe(req.user, subscription);
  res.status(201).json({ ok: true });
});

// L'adresse d'inscription est secrète et propre au téléphone : la connaître suffit pour l'arrêter.
// Ainsi, un téléphone dont la connexion a expiré peut quand même couper ses notifications.
app.delete('/api/admin/push', async (req, res) => {
  await db.deletePushSubscription(String(req.body?.endpoint || ''));
  res.json({ ok: true });
});

app.post('/api/admin/push/test', requireLogin(), async (req, res) => {
  const sent = await push.sendTest(req.user, String(req.body?.endpoint || ''));
  if (!sent) return res.status(502).json({ error: 'L\'essai n\'est pas parti. Désactivez puis réactivez les notifications.' });
  res.json({ ok: true });
});

// ---------- Rendez-vous ----------
// Le super admin voit tous les rendez-vous ; un membre de l'équipe seulement les siens.

app.get('/api/admin/bookings', requireLogin(), async (req, res) => {
  const [bookings, barbers] = await Promise.all([db.getBookingsFrom(parisNow().day, req.user.id), db.getBarbers()]);
  res.json(bookings.map((b) => ({
    id: b.id,
    kind: b.kind,
    day: b.day,
    time: toTime(b.start_min),
    endTime: toTime(b.end_min),
    barber: barbers.find((x) => x.id === b.barber)?.name || b.barber,
    barberId: b.barber,
    services: b.services,
    price: b.price,
    name: b.client_name,
    phone: b.phone,
    email: b.email,
    comment: b.comment,
  })));
});

app.delete('/api/admin/bookings/:id', requireLogin(), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Identifiant invalide.' });
  const deleted = await db.deleteBooking(id, req.user.id);
  if (!deleted) return res.status(404).json({ error: 'Réservation introuvable.' });
  // On prévient le client par e-mail, seulement si le rendez-vous n'est pas déjà passé.
  const now = parisNow();
  const upcoming = deleted.day > now.day || (deleted.day === now.day && deleted.start_min > now.minutes);
  if (deleted.email && upcoming) {
    const barbers = await db.getBarbers();
    await rememberMail(deleted.email, deleted.day);
    mailer.sendCancellation({
      day: deleted.day,
      time: toTime(deleted.start_min),
      barber: barbers.find((b) => b.id === deleted.barber)?.name || deleted.barber,
      services: deleted.services,
      name: deleted.client_name,
      email: deleted.email,
    }, siteUrl(req));
  }
  res.json({ ok: true, emailSent: Boolean(deleted.email && upcoming && mailer.isConfigured()) });
});

// Ajout d'un rendez-vous par le salon (ex. client au téléphone), jusqu'à 60 jours à l'avance.
// Un membre de l'équipe ne peut ajouter que pour lui-même ; le super admin pour n'importe qui.
function adminDays() {
  const today = parisNow().day;
  return Array.from({ length: SALON.adminDaysAhead }, (_, i) => addDays(today, i));
}

function barberFor(req, requested) {
  return req.user.role === 'super' ? requested : req.user.id;
}

// ---------- Déplacer un rendez-vous ----------
// Le client appelle, le salon change la date, l'heure ou (super admin) le coiffeur.
// Les prestations, la durée et le prix ne changent pas. Pas de délai minimum, comme pour un ajout par le salon.

// Heures où ce rendez-vous peut aller. Son propre créneau ne le gêne pas, mais son heure actuelle n'est pas proposée.
function moveStarts(booking, others, day, barbers, barberId) {
  return availableStarts(day, barbers, others, booking.end_min - booking.start_min, barberId, 0)
    .filter((start) => day !== booking.day || barberId !== booking.barber || start !== booking.start_min);
}

// Lit le jour et le coiffeur demandés. Renvoie { error } ou { id, day, barberId, barbers }.
async function readMove(req, input) {
  const id = Number(req.params.id);
  const barbers = await db.getBarbers();
  const barberId = barberFor(req, input?.barber);
  if (!Number.isInteger(id)) return { error: 'Identifiant invalide.' };
  if (!adminDays().includes(input?.day)) return { error: `Date invalide (${SALON.adminDaysAhead} jours maximum).` };
  if (!barbers.some((b) => b.id === barberId)) return { error: 'Choisissez un coiffeur.' };
  return { id, day: input.day, barberId, barbers };
}

app.get('/api/admin/bookings/:id/slots', requireLogin(), async (req, res) => {
  const { error, id, day, barberId, barbers } = await readMove(req, req.query);
  if (error) return res.status(400).json({ error });
  const booking = (await db.getBookingsFrom(parisNow().day, req.user.id)).find((b) => b.id === id && b.kind === 'booking');
  if (!booking) return res.status(404).json({ error: 'Réservation introuvable.' });
  const others = (await db.getBookingsForDay(day)).filter((b) => b.id !== id);
  res.json({ slots: moveStarts(booking, others, day, barbers, barberId).map(toTime) });
});

app.put('/api/admin/bookings/:id', requireLogin(), async (req, res) => {
  const { error, id, day, barberId, barbers } = await readMove(req, req.body);
  const start = toMinutes(req.body?.time);
  if (error) return res.status(400).json({ error });
  if (start === null) return res.status(400).json({ error: 'Heure invalide.' });

  let found = false;
  const moved = await db.moveBooking(id, day, req.user.id, (booking, others) => {
    found = true;
    // On revérifie ici, sous verrou, que le créneau est toujours libre.
    if (!moveStarts(booking, others, day, barbers, barberId).includes(start)) return null;
    return { start_min: start, end_min: start + booking.end_min - booking.start_min, barber: barberId };
  });
  if (!found) return res.status(404).json({ error: 'Réservation introuvable.' });
  if (!moved) return res.status(409).json({ error: 'Ce créneau n\'est pas libre. Choisissez-en un autre.' });

  const { before, after } = moved;
  const barberName = (wanted) => barbers.find((b) => b.id === wanted)?.name || wanted;
  if (after.email) {
    await rememberMail(after.email, after.day);
    mailer.sendMove({
      day: after.day,
      time: toTime(after.start_min),
      endTime: toTime(after.end_min),
      barber: barberName(after.barber),
      oldDay: before.day,
      oldTime: toTime(before.start_min),
      oldBarber: barberName(before.barber),
      services: after.services,
      price: after.price,
      name: after.client_name,
      email: after.email,
    }, siteUrl(req));
  }
  res.json({ ok: true, emailSent: Boolean(after.email && mailer.isConfigured()) });
});

// ---------- Créneaux bloqués (coiffeur indisponible) ----------
// Un créneau bloqué est enregistré comme une réservation de type "block" : il occupe le coiffeur,
// donc il disparaît automatiquement de la réservation en ligne.
// Un membre de l'équipe bloque seulement ses créneaux ; le super admin ceux de tout le monde.

app.post('/api/admin/blocks', requireLogin(), async (req, res) => {
  const barbers = await db.getBarbers();
  const barberId = barberFor(req, req.body?.barber);
  const { day } = req.body || {};
  const start = toMinutes(req.body?.start);
  const end = toMinutes(req.body?.end);
  const reason = String(req.body?.reason || '').trim();

  if (!barbers.some((b) => b.id === barberId)) return res.status(400).json({ error: 'Choisissez un coiffeur.' });
  if (!adminDays().includes(day)) return res.status(400).json({ error: 'Date invalide (60 jours maximum).' });
  if (start === null || end === null || start % SALON.slotStep || end % SALON.slotStep
    || start < SALON.openingMinutes || end > SALON.closingMinutes || start >= end) {
    return res.status(400).json({ error: 'Horaires invalides.' });
  }
  if (reason.length > 100) return res.status(400).json({ error: 'Le motif est limité à 100 caractères.' });

  let conflicts = [];
  const block = await db.bookSlot(day, (existing) => {
    conflicts = existing.filter((b) => b.barber === barberId && b.start_min < end && start < b.end_min);
    if (conflicts.length > 0) return null;
    return {
      kind: 'block',
      day,
      start_min: start,
      end_min: end,
      barber: barberId,
      services: '',
      price: 0,
      client_name: '',
      phone: '',
      email: '',
      comment: reason,
    };
  });

  if (!block) {
    const clients = conflicts.filter((b) => b.kind === 'booking');
    const error = clients.length
      ? `Il y a déjà ${clients.length} rendez-vous sur cette période (${clients.map((b) => toTime(b.start_min)).join(', ')}). `
        + `${clients.length > 1 ? 'Annulez-les' : 'Annulez-le'} d'abord.`
      : 'Cette période chevauche un créneau déjà bloqué.';
    return res.status(409).json({ error });
  }
  res.status(201).json({ ok: true });
});

app.delete('/api/admin/blocks/:id', requireLogin(), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Identifiant invalide.' });
  const deleted = await db.deleteBooking(id, req.user.id, 'block');
  if (!deleted) return res.status(404).json({ error: 'Créneau bloqué introuvable.' });
  res.json({ ok: true });
});

app.get('/api/admin/slots', requireLogin(), async (req, res) => {
  const result = await findSlots({
    day: req.query.day,
    serviceIds: String(req.query.services || '').split(','),
    barber: barberFor(req, req.query.barber),
    days: adminDays(),
  });
  res.status(result.error ? 400 : 200).json(result);
});

app.post('/api/admin/bookings', requireLogin(), async (req, res) => {
  const input = { ...req.body, barber: barberFor(req, req.body?.barber) };
  const { status, body } = await createBooking(input, { days: adminDays(), emailRequired: false, url: siteUrl(req) });
  res.status(status).json(body);
});

// ---------- Prestations (super admin) ----------

// Vérifie les champs d'une prestation et renvoie { error } ou { value }.
function readService(body) {
  const name = String(body?.name || '').trim();
  const price = Number(body?.price);
  const duration = Number(body?.duration);
  if (name.length < 2 || name.length > 40) return { error: 'Le nom doit faire entre 2 et 40 caractères.' };
  if (!Number.isInteger(price) || price < 0 || price > 500) return { error: 'Le prix doit être un nombre entier d\'euros (0 à 500).' };
  if (!Number.isInteger(duration) || duration < 5 || duration > 240 || duration % 5 !== 0) {
    return { error: 'La durée doit être un multiple de 5 minutes, entre 5 et 240.' };
  }
  return { value: { name, price, duration } };
}

app.post('/api/admin/services', requireLogin(true), async (req, res) => {
  const { error, value } = readService(req.body);
  if (error) return res.status(400).json({ error });
  const services = await db.getServices();
  const service = await db.addService({ id: makeId(value.name, services.map((s) => s.id)), ...value });
  res.status(201).json(service);
});

app.put('/api/admin/services/:id', requireLogin(true), async (req, res) => {
  const { error, value } = readService(req.body);
  if (error) return res.status(400).json({ error });
  const service = await db.updateService(req.params.id, value);
  if (!service) return res.status(404).json({ error: 'Prestation introuvable.' });
  res.json(service);
});

app.delete('/api/admin/services/:id', requireLogin(true), async (req, res) => {
  const services = await db.getServices();
  if (services.length <= 1) return res.status(400).json({ error: 'Gardez au moins une prestation.' });
  const deleted = await db.deleteService(req.params.id);
  if (!deleted) return res.status(404).json({ error: 'Prestation introuvable.' });
  res.json({ ok: true });
});

// ---------- Équipe et comptes admin (super admin) ----------

app.get('/api/admin/barbers', requireLogin(true), async (req, res) => {
  const barbers = await db.getBarbers();
  res.json(barbers.map((b) => ({ ...publicBarber(b), hasPassword: Boolean(b.password_hash) })));
});

app.post('/api/admin/barbers', requireLogin(true), async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const description = String(req.body?.description || '').trim();
  const password = String(req.body?.password || '');
  const barbers = await db.getBarbers();

  if (name.length < 2 || name.length > 30) return res.status(400).json({ error: 'Le prénom doit faire entre 2 et 30 caractères.' });
  if (name.toLowerCase() === auth.SUPER_ADMIN_NAME) return res.status(400).json({ error: '« admin » est réservé au super admin.' });
  if (barbers.some((b) => b.name.toLowerCase() === name.toLowerCase())) return res.status(400).json({ error: 'Ce prénom est déjà utilisé.' });
  if (description.length > 80) return res.status(400).json({ error: 'La description est limitée à 80 caractères.' });
  if (password.length < 6) return res.status(400).json({ error: 'Le mot de passe doit faire au moins 6 caractères.' });

  const barber = await db.addBarber({
    id: makeId(name, barbers.map((b) => b.id)),
    name,
    description,
    password_hash: auth.hashPassword(password),
  });
  res.status(201).json(publicBarber(barber));
});

// Modifie la description et/ou le mot de passe (le prénom sert d'identifiant de connexion).
app.put('/api/admin/barbers/:id', requireLogin(true), async (req, res) => {
  const changes = {};
  if (req.body?.description !== undefined) {
    const description = String(req.body.description).trim();
    if (description.length > 80) return res.status(400).json({ error: 'La description est limitée à 80 caractères.' });
    changes.description = description;
  }
  if (req.body?.password) {
    const password = String(req.body.password);
    if (password.length < 6) return res.status(400).json({ error: 'Le mot de passe doit faire au moins 6 caractères.' });
    changes.password_hash = auth.hashPassword(password);
  }
  const updated = await db.updateBarber(req.params.id, changes);
  if (!updated) return res.status(404).json({ error: 'Membre introuvable.' });
  if (changes.password_hash) await push.prune(); // les téléphones connectés avec l'ancien mot de passe
  res.json({ ok: true });
});

// Ajoute ou remplace la photo. Le navigateur l'envoie déjà recadrée et réduite en JPEG.
app.put('/api/admin/barbers/:id/photo', requireLogin(true), async (req, res) => {
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.image || ''));
  const photo = match ? Buffer.from(match[1], 'base64') : null;
  // Une image JPEG commence toujours par les octets FF D8 FF.
  if (!photo || photo.length < 3 || photo[0] !== 0xff || photo[1] !== 0xd8 || photo[2] !== 0xff) {
    return res.status(400).json({ error: 'Image invalide.' });
  }
  if (photo.length > 200 * 1024) return res.status(400).json({ error: 'Image trop lourde (200 Ko maximum).' });
  const saved = await db.setBarberPhoto(req.params.id, photo);
  if (!saved) return res.status(404).json({ error: 'Membre introuvable.' });
  res.json({ ok: true });
});

app.delete('/api/admin/barbers/:id/photo', requireLogin(true), async (req, res) => {
  const saved = await db.setBarberPhoto(req.params.id, null);
  if (!saved) return res.status(404).json({ error: 'Membre introuvable.' });
  res.json({ ok: true });
});

app.delete('/api/admin/barbers/:id', requireLogin(true), async (req, res) => {
  const barbers = await db.getBarbers();
  const barber = barbers.find((b) => b.id === req.params.id);
  if (!barber) return res.status(404).json({ error: 'Membre introuvable.' });
  if (barbers.length <= 1) return res.status(400).json({ error: 'Gardez au moins un membre dans l\'équipe.' });
  const upcoming = (await db.getBookingsFrom(parisNow().day))
    .filter((b) => b.barber === barber.id && b.kind === 'booking');
  if (upcoming.length > 0) {
    return res.status(409).json({
      error: `${barber.name} a encore ${upcoming.length} rendez-vous à venir. Annulez-les d'abord.`,
    });
  }
  await db.deleteBarber(barber.id);
  await push.prune();
  res.json({ ok: true });
});

// ---------- Données personnelles (super admin) ----------
// Pour répondre à un client qui demande « effacez mes données ».

// Lit l'e-mail et/ou le téléphone. Renvoie { error } ou { email, phones }.
function readClient(body) {
  const email = String(body?.email || '').trim().toLowerCase();
  const phone = String(body?.phone || '').replace(/[\s.-]/g, '').replace(/^(\+33|0033)/, '0');
  if (!email && !phone) return { error: 'Indiquez un e-mail ou un téléphone.' };
  if (email && !isEmail(email)) return { error: 'Adresse e-mail invalide.' };
  if (phone && !/^0[1-9]\d{8}$/.test(phone)) return { error: 'Numéro de téléphone invalide.' };
  // Le même numéro a pu être enregistré sous la forme 06… ou +336…
  return { email, phones: phone ? [phone, `+33${phone.slice(1)}`] : [] };
}

app.post('/api/admin/client-data/search', requireLogin(true), async (req, res) => {
  const { error, email, phones } = readClient(req.body);
  if (error) return res.status(400).json({ error });
  const found = await db.findClientBookings(email, phones);
  res.json(found.map((b) => ({
    day: b.day, time: toTime(b.start_min), services: b.services,
    name: b.client_name, phone: b.phone, email: b.email, comment: b.comment,
  })));
});

app.post('/api/admin/client-data/erase', requireLogin(true), async (req, res) => {
  const { error, email, phones } = readClient(req.body);
  if (error) return res.status(400).json({ error });
  const deleted = await db.deleteClientBookings(email, phones);
  const emails = [...new Set([email, ...deleted.map((b) => b.email)].filter(Boolean))];
  let mailErased = true;
  for (const address of emails) mailErased = (await eraseMailHistory(address)) && mailErased;
  res.json({ deleted: deleted.length, mailErased });
});

// Efface l'historique d'envoi chez Brevo. En cas d'échec, le nettoyage automatique réessaiera.
async function eraseMailHistory(email) {
  if (await mailer.deleteHistory(email)) {
    await db.forgetMail(email);
    return true;
  }
  await db.expireMail(email);
  return false;
}

// Nettoyage automatique : au démarrage, puis toutes les 12 heures.
async function cleanOldData() {
  try {
    const today = parisNow().day;
    const count = await db.deleteBookingsBefore(addDays(today, -KEEP_DAYS));
    if (count) console.log(`Nettoyage : ${count} ancien(s) rendez-vous effacé(s).`);
    if (!mailer.isConfigured()) return;
    for (const email of await db.getExpiredMails(today)) await eraseMailHistory(email);
  } catch (err) {
    console.error('Nettoyage impossible :', err.message);
  }
}

// Gestion des erreurs inattendues (ex. base de données injoignable).
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Erreur du serveur. Réessayez dans un instant.' });
});

const PORT = process.env.PORT || 3000;

db.init()
  // Un souci avec les notifications ne doit pas empêcher de réserver.
  .then(() => push.init().catch((err) => console.error('Notifications indisponibles :', err.message)))
  .then(() => {
    app.listen(PORT, () => console.log(`${SALON.name} en ligne sur http://localhost:${PORT}`));
    if (!mailer.isConfigured()) console.warn('ℹ️  BREVO_API_KEY ou MAIL_SENDER absent : aucun e-mail ne sera envoyé.');
    cleanOldData();
    setInterval(cleanOldData, 12 * 3600 * 1000);
  })
  .catch((err) => {
    console.error('Impossible de se connecter à la base de données :', err.message);
    process.exit(1);
  });
