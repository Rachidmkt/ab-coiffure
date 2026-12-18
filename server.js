const express = require('express');
const crypto = require('crypto');
const path = require('path');
const db = require('./db');

// ---------- Réglages du salon (modifiez ici les prix, durées, horaires) ----------
const SALON = {
  name: 'A.B Coiffure',
  phone: '07 58 01 54 20',
  openingMinutes: 9 * 60, // 9h00
  closingMinutes: 20 * 60, // 20h00 : un rendez-vous doit être terminé à cette heure
  slotStep: 15, // un créneau de départ toutes les 15 minutes
  daysAhead: 14, // réservation possible sur les 14 prochains jours
  timeZone: 'Europe/Paris',
};

const SERVICES = [
  { id: 'adulte', name: 'Adulte', price: 13, duration: 30 },
  { id: 'enfants', name: 'Enfants', price: 10, duration: 20 },
  { id: 'barbe', name: 'Barbe', price: 7, duration: 15 },
  { id: 'defrisage', name: 'Défrisage', price: 10, duration: 45 },
  { id: 'masque', name: 'Masque', price: 5, duration: 15 },
];

const BARBERS = [
  { id: 'atmane', name: 'Atmane' },
  { id: 'bilel', name: 'Bilel' },
];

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

// ---------- Logique de réservation ----------

// Transforme une liste d'identifiants en prestations, avec durée et prix totaux.
function pickServices(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return null;
  const unique = [...new Set(ids)];
  const chosen = unique.map((id) => SERVICES.find((s) => s.id === id));
  if (chosen.some((s) => !s)) return null;
  return {
    list: chosen,
    duration: chosen.reduce((sum, s) => sum + s.duration, 0),
    price: chosen.reduce((sum, s) => sum + s.price, 0),
  };
}

// Coiffeurs libres entre start et end, selon les réservations existantes.
function freeBarbers(bookings, start, end) {
  return BARBERS.filter((barber) =>
    !bookings.some((b) => b.barber === barber.id && b.start_min < end && start < b.end_min)
  );
}

// Heures de début possibles pour une durée et un coiffeur ("any" = peu importe).
function availableStarts(day, bookings, duration, barberId) {
  const now = parisNow();
  const starts = [];
  for (let start = SALON.openingMinutes; start + duration <= SALON.closingMinutes; start += SALON.slotStep) {
    if (day === now.day && start <= now.minutes) continue; // pas de créneau déjà passé
    const free = freeBarbers(bookings, start, start + duration);
    const ok = barberId === 'any' ? free.length > 0 : free.some((b) => b.id === barberId);
    if (ok) starts.push(start);
  }
  return starts;
}

function isValidBarber(id) {
  return id === 'any' || BARBERS.some((b) => b.id === id);
}

// ---------- Application Express ----------

const app = express();
app.use(express.json({ limit: '10kb' }));
// `extensions` permet d'ouvrir /admin au lieu de /admin.html
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// Informations du salon pour le site (prix, coiffeurs, jours réservables).
app.get('/api/config', (req, res) => {
  res.json({ salon: SALON, services: SERVICES, barbers: BARBERS, days: bookableDays() });
});

// Créneaux libres : /api/slots?day=2026-12-20&services=adulte,barbe&barber=any
app.get('/api/slots', async (req, res) => {
  const { day, barber } = req.query;
  const services = pickServices(String(req.query.services || '').split(','));
  if (!bookableDays().includes(day)) return res.status(400).json({ error: 'Jour invalide.' });
  if (!services) return res.status(400).json({ error: 'Choisissez au moins une prestation.' });
  if (!isValidBarber(barber)) return res.status(400).json({ error: 'Coiffeur invalide.' });

  const bookings = await db.getBookingsForDay(day);
  const slots = availableStarts(day, bookings, services.duration, barber).map(toTime);
  res.json({ slots, duration: services.duration, price: services.price });
});

// Création d'une réservation.
app.post('/api/bookings', async (req, res) => {
  const { day, time, barber } = req.body || {};
  const name = String(req.body?.name || '').trim();
  const phone = String(req.body?.phone || '').replace(/[\s.-]/g, '');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const comment = String(req.body?.comment || '').trim();
  const services = pickServices(req.body?.services);
  const start = toMinutes(time);

  if (!bookableDays().includes(day)) return res.status(400).json({ error: 'Jour invalide.' });
  if (!services) return res.status(400).json({ error: 'Choisissez au moins une prestation.' });
  if (!isValidBarber(barber)) return res.status(400).json({ error: 'Coiffeur invalide.' });
  if (start === null) return res.status(400).json({ error: 'Heure invalide.' });
  if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'Indiquez votre nom (2 à 60 caractères).' });
  if (!/^(\+33|0)[1-9]\d{8}$/.test(phone)) return res.status(400).json({ error: 'Numéro de téléphone invalide (ex. 06 12 34 56 78).' });
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Adresse e-mail invalide.' });
  if (comment.length > 500) return res.status(400).json({ error: 'Le commentaire est limité à 500 caractères.' });

  const end = start + services.duration;

  const booking = await db.bookSlot(day, (existing) => {
    // On revérifie ici, sous verrou, que le créneau est toujours libre.
    if (!availableStarts(day, existing, services.duration, barber).includes(start)) return null;
    const free = freeBarbers(existing, start, end);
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
    return res.status(409).json({ error: 'Ce créneau vient d\'être pris. Choisissez-en un autre.' });
  }

  res.status(201).json({
    day: booking.day,
    time: toTime(booking.start_min),
    endTime: toTime(booking.end_min),
    barber: BARBERS.find((b) => b.id === booking.barber).name,
    services: booking.services,
    price: booking.price,
    name: booking.client_name,
  });
});

// ---------- Espace admin (protégé par ADMIN_PASSWORD) ----------

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function requireAdmin(req, res, next) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return res.status(503).json({ error: 'ADMIN_PASSWORD n\'est pas configuré sur le serveur.' });
  const given = req.get('x-admin-password') || '';
  // Comparaison en temps constant pour ne pas laisser deviner le mot de passe.
  if (!crypto.timingSafeEqual(hash(given), hash(expected))) {
    return res.status(401).json({ error: 'Mot de passe incorrect.' });
  }
  next();
}

app.get('/api/admin/bookings', requireAdmin, async (req, res) => {
  const bookings = await db.getBookingsFrom(parisNow().day);
  res.json(bookings.map((b) => ({
    id: b.id,
    day: b.day,
    time: toTime(b.start_min),
    endTime: toTime(b.end_min),
    barber: BARBERS.find((x) => x.id === b.barber)?.name || b.barber,
    services: b.services,
    price: b.price,
    name: b.client_name,
    phone: b.phone,
    email: b.email,
    comment: b.comment,
  })));
});

app.delete('/api/admin/bookings/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Identifiant invalide.' });
  const deleted = await db.deleteBooking(id);
  if (!deleted) return res.status(404).json({ error: 'Réservation introuvable.' });
  res.json({ ok: true });
});

// Gestion des erreurs inattendues (ex. base de données injoignable).
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Erreur du serveur. Réessayez dans un instant.' });
});

const PORT = process.env.PORT || 3000;

db.init()
  .then(() => {
    app.listen(PORT, () => console.log(`${SALON.name} en ligne sur http://localhost:${PORT}`));
  })
  .catch((err) => {
    console.error('Impossible de se connecter à la base de données :', err.message);
    process.exit(1);
  });
