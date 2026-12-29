// Stockage des données : réservations, prestations et membres de l'équipe.
// - Avec DATABASE_URL (Neon en production) : base PostgreSQL.
// - Sans DATABASE_URL : mode test en mémoire, pratique en local
//   (tout est perdu quand le serveur s'arrête).

const { Pool } = require('pg');

// Valeurs de départ, utilisées seulement si les tables sont vides.
const DEFAULT_SERVICES = [
  { id: 'adulte', name: 'Adulte', price: 13, duration: 30 },
  { id: 'enfants', name: 'Enfants', price: 10, duration: 20 },
  { id: 'barbe', name: 'Barbe', price: 7, duration: 15 },
  { id: 'defrisage', name: 'Défrisage', price: 10, duration: 45 },
  { id: 'masque', name: 'Masque', price: 5, duration: 15 },
];
const DEFAULT_BARBERS = [
  { id: 'atmane', name: 'Atmane', description: 'Coupes, dégradés et barbe.' },
  { id: 'bilel', name: 'Bilel', description: 'Coupes adultes et enfants.' },
];

let pool = null;
const memory = { bookings: [], services: [], barbers: [], mailHistory: new Map(), calendarEvents: [], pushSubscriptions: [], nextBookingId: 1, nextPosition: 1 };

async function init() {
  if (!process.env.DATABASE_URL) {
    console.warn('⚠️  DATABASE_URL absent : données stockées en mémoire (mode test).');
    DEFAULT_SERVICES.forEach((s) => memory.services.push({ ...s, position: memory.nextPosition++ }));
    DEFAULT_BARBERS.forEach((b) => memory.barbers.push({ ...b, password_hash: '', calendar_email: '', position: memory.nextPosition++ }));
    return;
  }
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  // Crée les tables au premier démarrage, et ajoute les colonnes manquantes
  // quand le site est mis à jour. Les données existantes sont conservées.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bookings (
      id          SERIAL PRIMARY KEY,
      day         TEXT        NOT NULL,  -- format AAAA-MM-JJ (heure de Paris)
      start_min   INTEGER     NOT NULL,  -- minutes depuis minuit, ex. 9h30 = 570
      end_min     INTEGER     NOT NULL,
      barber      TEXT        NOT NULL,  -- identifiant du coiffeur (ex. "atmane")
      services    TEXT        NOT NULL,
      price       INTEGER     NOT NULL,
      client_name TEXT        NOT NULL,
      phone       TEXT        NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS bookings_day_idx ON bookings (day);
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS email   TEXT NOT NULL DEFAULT '';
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS comment TEXT NOT NULL DEFAULT '';
    -- "booking" = rendez-vous d'un client, "block" = créneau bloqué (coiffeur indisponible).
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS kind    TEXT NOT NULL DEFAULT 'booking';

    CREATE TABLE IF NOT EXISTS services (
      id       TEXT    PRIMARY KEY,
      name     TEXT    NOT NULL,
      price    INTEGER NOT NULL,
      duration INTEGER NOT NULL,
      position SERIAL
    );

    CREATE TABLE IF NOT EXISTS barbers (
      id            TEXT PRIMARY KEY,
      name          TEXT NOT NULL,
      description   TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL DEFAULT '',  -- vide = pas encore de mot de passe
      position      SERIAL
    );
    -- Photo du membre, stockée dans la base (le disque de Render gratuit est effacé à chaque redémarrage).
    ALTER TABLE barbers ADD COLUMN IF NOT EXISTS photo         BYTEA;
    ALTER TABLE barbers ADD COLUMN IF NOT EXISTS photo_version INTEGER NOT NULL DEFAULT 0;
    -- Adresse Gmail du coiffeur, pour ajouter ses rendez-vous à son Google Agenda. Vide = pas d'agenda.
    ALTER TABLE barbers ADD COLUMN IF NOT EXISTS calendar_email  TEXT NOT NULL DEFAULT '';

    -- Adresses à qui Brevo a envoyé un e-mail, et jusqu'à quand garder l'historique d'envoi chez Brevo.
    CREATE TABLE IF NOT EXISTS mail_history (
      email      TEXT PRIMARY KEY,
      keep_until TEXT NOT NULL  -- format AAAA-MM-JJ
    );

    -- Événements ajoutés dans les Google Agenda des coiffeurs, pour pouvoir les retirer ensuite.
    CREATE TABLE IF NOT EXISTS calendar_events (
      id          TEXT    PRIMARY KEY,             -- référence écrite dans l'événement
      calendar_id TEXT    NOT NULL,                -- agenda (adresse Gmail du coiffeur)
      booking_id  INTEGER NOT NULL,
      created     BOOLEAN NOT NULL DEFAULT false   -- true quand Google a confirmé l'ajout
    );
    -- Identifiant donné par Google, et horaire : ils servent à retrouver l'événement une fois le rendez-vous annulé.
    ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS google_id TEXT    NOT NULL DEFAULT '';
    ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS day       TEXT    NOT NULL DEFAULT '';
    ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS start_min INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS end_min   INTEGER NOT NULL DEFAULT 0;

    -- Réglages créés par le site lui-même (clés des notifications).
    CREATE TABLE IF NOT EXISTS settings (
      name  TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Téléphones de l'équipe à prévenir quand un client réserve.
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint    TEXT PRIMARY KEY,  -- adresse donnée par Apple, Google, Mozilla ou Microsoft
      p256dh      TEXT NOT NULL,     -- clés de chiffrement du téléphone
      auth        TEXT NOT NULL,
      barber_id   TEXT NOT NULL,     -- vide = super admin
      account_key TEXT NOT NULL      -- empreinte du compte, change avec le mot de passe
    );
  `);

  const { rows: [{ count: serviceCount }] } = await pool.query('SELECT count(*)::int AS count FROM services');
  if (serviceCount === 0) {
    for (const s of DEFAULT_SERVICES) {
      await pool.query('INSERT INTO services (id, name, price, duration) VALUES ($1, $2, $3, $4)', [s.id, s.name, s.price, s.duration]);
    }
  }
  const { rows: [{ count: barberCount }] } = await pool.query('SELECT count(*)::int AS count FROM barbers');
  if (barberCount === 0) {
    for (const b of DEFAULT_BARBERS) {
      await pool.query('INSERT INTO barbers (id, name, description) VALUES ($1, $2, $3)', [b.id, b.name, b.description]);
    }
  }
  console.log('Base de données connectée.');
}

// ---------- Prestations ----------

async function getServices() {
  if (!pool) return [...memory.services].sort((a, b) => a.position - b.position);
  const { rows } = await pool.query('SELECT id, name, price, duration FROM services ORDER BY position');
  return rows;
}

async function addService(service) {
  if (!pool) {
    memory.services.push({ ...service, position: memory.nextPosition++ });
    return service;
  }
  await pool.query('INSERT INTO services (id, name, price, duration) VALUES ($1, $2, $3, $4)',
    [service.id, service.name, service.price, service.duration]);
  return service;
}

async function updateService(id, { name, price, duration }) {
  if (!pool) {
    const service = memory.services.find((s) => s.id === id);
    if (!service) return null;
    Object.assign(service, { name, price, duration });
    return service;
  }
  const { rows } = await pool.query(
    'UPDATE services SET name = $2, price = $3, duration = $4 WHERE id = $1 RETURNING id, name, price, duration',
    [id, name, price, duration]
  );
  return rows[0] || null;
}

async function deleteService(id) {
  if (!pool) {
    const index = memory.services.findIndex((s) => s.id === id);
    if (index === -1) return false;
    memory.services.splice(index, 1);
    return true;
  }
  const { rowCount } = await pool.query('DELETE FROM services WHERE id = $1', [id]);
  return rowCount > 0;
}

// ---------- Équipe (chaque membre a aussi un compte admin) ----------

// Renvoie les membres AVEC leur empreinte de mot de passe : ne jamais l'envoyer au navigateur.
// La photo elle-même n'est pas incluse (trop lourde) : seulement son numéro de version (0 = pas de photo).
async function getBarbers() {
  if (!pool) {
    return [...memory.barbers]
      .sort((a, b) => a.position - b.position)
      .map(({ photo, ...rest }) => ({ ...rest, photo_version: photo ? rest.photo_version : 0 }));
  }
  const { rows } = await pool.query(
    `SELECT id, name, description, password_hash, calendar_email,
            CASE WHEN photo IS NULL THEN 0 ELSE photo_version END AS photo_version
     FROM barbers ORDER BY position`
  );
  return rows;
}

// Photo d'un membre (image JPEG), ou null.
async function getBarberPhoto(id) {
  if (!pool) return memory.barbers.find((b) => b.id === id)?.photo || null;
  const { rows } = await pool.query('SELECT photo FROM barbers WHERE id = $1', [id]);
  return rows[0]?.photo || null;
}

// Remplace la photo (Buffer JPEG), ou la retire avec null.
async function setBarberPhoto(id, photo) {
  if (!pool) {
    const barber = memory.barbers.find((b) => b.id === id);
    if (!barber) return false;
    barber.photo = photo;
    barber.photo_version = (barber.photo_version || 0) + 1;
    return true;
  }
  const { rowCount } = await pool.query(
    'UPDATE barbers SET photo = $2, photo_version = photo_version + 1 WHERE id = $1',
    [id, photo]
  );
  return rowCount > 0;
}

async function addBarber(barber) {
  if (!pool) {
    memory.barbers.push({ ...barber, position: memory.nextPosition++ });
    return barber;
  }
  await pool.query('INSERT INTO barbers (id, name, description, password_hash, calendar_email) VALUES ($1, $2, $3, $4, $5)',
    [barber.id, barber.name, barber.description, barber.password_hash, barber.calendar_email]);
  return barber;
}

// `changes` peut contenir name, description, password_hash et/ou calendar_email.
async function updateBarber(id, changes) {
  if (!pool) {
    const barber = memory.barbers.find((b) => b.id === id);
    if (!barber) return null;
    Object.assign(barber, changes);
    return barber;
  }
  const { rows } = await pool.query(
    `UPDATE barbers SET
       name = COALESCE($2, name),
       description = COALESCE($3, description),
       password_hash = COALESCE($4, password_hash),
       calendar_email = COALESCE($5, calendar_email)
     WHERE id = $1 RETURNING id`,
    [id, changes.name ?? null, changes.description ?? null, changes.password_hash ?? null, changes.calendar_email ?? null]
  );
  return rows[0] || null;
}

async function deleteBarber(id) {
  if (!pool) {
    const index = memory.barbers.findIndex((b) => b.id === id);
    if (index === -1) return false;
    memory.barbers.splice(index, 1);
    return true;
  }
  const { rowCount } = await pool.query('DELETE FROM barbers WHERE id = $1', [id]);
  return rowCount > 0;
}

// ---------- Réservations ----------

async function getBookingsForDay(day) {
  if (!pool) return memory.bookings.filter((b) => b.day === day);
  const { rows } = await pool.query('SELECT * FROM bookings WHERE day = $1', [day]);
  return rows;
}

// Réservations à partir d'une date (page admin). Avec `barberId`, seulement celles de ce coiffeur.
async function getBookingsFrom(day, barberId = null) {
  if (!pool) {
    return memory.bookings
      .filter((b) => b.day >= day && (!barberId || b.barber === barberId))
      .sort((a, b) => a.day.localeCompare(b.day) || a.start_min - b.start_min);
  }
  const { rows } = await pool.query(
    'SELECT * FROM bookings WHERE day >= $1 AND ($2::text IS NULL OR barber = $2) ORDER BY day, start_min',
    [day, barberId]
  );
  return rows;
}

// Réserve un créneau sans risque de double réservation.
// `decide(existing)` reçoit les réservations du jour et renvoie la nouvelle
// réservation à enregistrer, ou null si le créneau n'est plus libre.
// Un verrou par jour garantit que deux clients ne peuvent pas passer en même temps.
async function bookSlot(day, decide) {
  if (!pool) {
    const booking = decide(memory.bookings.filter((b) => b.day === day));
    if (!booking) return null;
    const saved = { id: memory.nextBookingId++, kind: 'booking', ...booking, created_at: new Date() };
    memory.bookings.push(saved);
    return saved;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [day]);
    const { rows: existing } = await client.query('SELECT * FROM bookings WHERE day = $1', [day]);
    const booking = decide(existing);
    if (!booking) {
      await client.query('ROLLBACK');
      return null;
    }
    const { rows } = await client.query(
      `INSERT INTO bookings (day, start_min, end_min, barber, services, price, client_name, phone, email, comment, kind)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [booking.day, booking.start_min, booking.end_min, booking.barber,
        booking.services, booking.price, booking.client_name, booking.phone,
        booking.email, booking.comment, booking.kind || 'booking']
    );
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Supprime un rendez-vous ("booking") ou un créneau bloqué ("block") et le renvoie (null si introuvable).
// Avec `barberId`, seulement s'il appartient à ce coiffeur.
async function deleteBooking(id, barberId = null, kind = 'booking') {
  if (!pool) {
    const index = memory.bookings.findIndex((b) =>
      b.id === id && b.kind === kind && (!barberId || b.barber === barberId));
    if (index === -1) return null;
    return memory.bookings.splice(index, 1)[0];
  }
  const { rows } = await pool.query(
    'DELETE FROM bookings WHERE id = $1 AND kind = $3 AND ($2::text IS NULL OR barber = $2) RETURNING *',
    [id, barberId, kind]
  );
  return rows[0] || null;
}

// ---------- Données personnelles : effacement ----------

// Rendez-vous d'un client, retrouvés par e-mail ou par téléphone (`phones` : les écritures possibles du numéro).
async function findClientBookings(email, phones) {
  if (!pool) {
    return memory.bookings
      .filter((b) => b.kind === 'booking' && ((email && b.email === email) || phones.includes(b.phone)))
      .sort((a, b) => a.day.localeCompare(b.day) || a.start_min - b.start_min);
  }
  const { rows } = await pool.query(
    `SELECT * FROM bookings
     WHERE kind = 'booking' AND (($1 <> '' AND email = $1) OR phone = ANY($2::text[]))
     ORDER BY day, start_min`,
    [email, phones]
  );
  return rows;
}

// Efface les rendez-vous d'un client et renvoie les lignes effacées.
async function deleteClientBookings(email, phones) {
  if (!pool) {
    const found = await findClientBookings(email, phones);
    memory.bookings = memory.bookings.filter((b) => !found.includes(b));
    return found;
  }
  const { rows } = await pool.query(
    `DELETE FROM bookings
     WHERE kind = 'booking' AND (($1 <> '' AND email = $1) OR phone = ANY($2::text[])) RETURNING *`,
    [email, phones]
  );
  return rows;
}

// Efface tout ce qui date d'avant `day` : rendez-vous et créneaux bloqués (leur motif peut être personnel).
async function deleteBookingsBefore(day) {
  if (!pool) {
    const before = memory.bookings.length;
    memory.bookings = memory.bookings.filter((b) => b.day >= day);
    return before - memory.bookings.length;
  }
  const { rowCount } = await pool.query('DELETE FROM bookings WHERE day < $1', [day]);
  return rowCount;
}

// Note qu'un e-mail part vers cette adresse. On garde toujours la date la plus lointaine.
async function rememberMail(email, keepUntil) {
  if (!pool) {
    const known = memory.mailHistory.get(email) || '';
    memory.mailHistory.set(email, known > keepUntil ? known : keepUntil);
    return;
  }
  await pool.query(
    `INSERT INTO mail_history (email, keep_until) VALUES ($1, $2)
     ON CONFLICT (email) DO UPDATE SET keep_until = GREATEST(mail_history.keep_until, EXCLUDED.keep_until)`,
    [email, keepUntil]
  );
}

// Marque une adresse comme « à effacer dès que possible » (le nettoyage automatique réessaiera).
async function expireMail(email) {
  if (!pool) {
    memory.mailHistory.set(email, '');
    return;
  }
  await pool.query(
    `INSERT INTO mail_history (email, keep_until) VALUES ($1, '')
     ON CONFLICT (email) DO UPDATE SET keep_until = ''`,
    [email]
  );
}

async function getExpiredMails(day) {
  if (!pool) return [...memory.mailHistory].filter(([, until]) => until < day).map(([email]) => email);
  const { rows } = await pool.query('SELECT email FROM mail_history WHERE keep_until < $1', [day]);
  return rows.map((r) => r.email);
}

async function forgetMail(email) {
  if (!pool) return void memory.mailHistory.delete(email);
  await pool.query('DELETE FROM mail_history WHERE email = $1', [email]);
}

// ---------- Google Agenda ----------

async function getCalendarEvents() {
  if (!pool) return [...memory.calendarEvents];
  const { rows } = await pool.query('SELECT * FROM calendar_events');
  return rows;
}

async function addCalendarEvent(event) {
  if (!pool) return void memory.calendarEvents.push({ ...event, google_id: '' });
  await pool.query(
    'INSERT INTO calendar_events (id, calendar_id, booking_id, day, start_min, end_min) VALUES ($1, $2, $3, $4, $5, $6)',
    [event.id, event.calendar_id, event.booking_id, event.day, event.start_min, event.end_min]
  );
}

async function markCalendarEventCreated(id, googleId) {
  if (!pool) return void Object.assign(memory.calendarEvents.find((e) => e.id === id), { created: true, google_id: googleId });
  await pool.query('UPDATE calendar_events SET created = true, google_id = $2 WHERE id = $1', [id, googleId]);
}

async function deleteCalendarEvent(id) {
  if (!pool) return void (memory.calendarEvents = memory.calendarEvents.filter((e) => e.id !== id));
  await pool.query('DELETE FROM calendar_events WHERE id = $1', [id]);
}

// ---------- Notifications ----------

// Renvoie les réglages { nom: valeur }, en les créant avec `create()` la première fois.
async function initSettings(create) {
  if (!pool) return create();
  const read = async () => {
    const { rows } = await pool.query('SELECT name, value FROM settings');
    return rows.length ? Object.fromEntries(rows.map((r) => [r.name, r.value])) : null;
  };
  const known = await read();
  if (known) return known;
  // Une seule requête : si deux serveurs démarrent ensemble, un seul enregistre ses clés, l'autre les relit.
  const values = create();
  await pool.query(
    'INSERT INTO settings (name, value) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (name) DO NOTHING',
    [Object.keys(values), Object.values(values)]
  );
  return read();
}

async function getPushSubscriptions() {
  if (!pool) return [...memory.pushSubscriptions];
  const { rows } = await pool.query('SELECT * FROM push_subscriptions');
  return rows;
}

async function savePushSubscription(s) {
  if (!pool) {
    await deletePushSubscription(s.endpoint);
    return void memory.pushSubscriptions.push(s);
  }
  await pool.query(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, barber_id, account_key) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh = $2, auth = $3, barber_id = $4, account_key = $5`,
    [s.endpoint, s.p256dh, s.auth, s.barber_id, s.account_key]
  );
}

async function deletePushSubscription(endpoint) {
  if (!pool) return void (memory.pushSubscriptions = memory.pushSubscriptions.filter((s) => s.endpoint !== endpoint));
  await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
}

module.exports = {
  init,
  getServices, addService, updateService, deleteService,
  getBarbers, addBarber, updateBarber, deleteBarber, getBarberPhoto, setBarberPhoto,
  getBookingsForDay, getBookingsFrom, bookSlot, deleteBooking,
  findClientBookings, deleteClientBookings, deleteBookingsBefore,
  rememberMail, expireMail, getExpiredMails, forgetMail,
  getCalendarEvents, addCalendarEvent, markCalendarEventCreated, deleteCalendarEvent,
  initSettings, getPushSubscriptions, savePushSubscription, deletePushSubscription,
};
