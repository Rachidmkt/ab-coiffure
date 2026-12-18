// Stockage des réservations.
// - Avec DATABASE_URL (Neon en production) : base PostgreSQL.
// - Sans DATABASE_URL : mode test en mémoire, pratique en local
//   (tout est perdu quand le serveur s'arrête).

const { Pool } = require('pg');

let pool = null;
const memory = [];
let nextMemoryId = 1;

async function init() {
  if (!process.env.DATABASE_URL) {
    console.warn('⚠️  DATABASE_URL absent : réservations stockées en mémoire (mode test).');
    return;
  }
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  // Crée la table au premier démarrage si elle n'existe pas encore.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bookings (
      id          SERIAL PRIMARY KEY,
      day         TEXT        NOT NULL,  -- format AAAA-MM-JJ (heure de Paris)
      start_min   INTEGER     NOT NULL,  -- minutes depuis minuit, ex. 9h30 = 570
      end_min     INTEGER     NOT NULL,
      barber      TEXT        NOT NULL,
      services    TEXT        NOT NULL,
      price       INTEGER     NOT NULL,
      client_name TEXT        NOT NULL,
      phone       TEXT        NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS bookings_day_idx ON bookings (day);
    -- Colonnes ajoutées après la première version : ajoutées si elles manquent.
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS email   TEXT NOT NULL DEFAULT '';
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS comment TEXT NOT NULL DEFAULT '';
  `);
  console.log('Base de données connectée.');
}

// Réservations d'une journée.
async function getBookingsForDay(day) {
  if (!pool) return memory.filter((b) => b.day === day);
  const { rows } = await pool.query('SELECT * FROM bookings WHERE day = $1', [day]);
  return rows;
}

// Toutes les réservations à partir d'une date (pour la page admin).
async function getBookingsFrom(day) {
  if (!pool) {
    return memory
      .filter((b) => b.day >= day)
      .sort((a, b) => a.day.localeCompare(b.day) || a.start_min - b.start_min);
  }
  const { rows } = await pool.query(
    'SELECT * FROM bookings WHERE day >= $1 ORDER BY day, start_min',
    [day]
  );
  return rows;
}

// Réserve un créneau sans risque de double réservation.
// `decide(existing)` reçoit les réservations du jour et renvoie la nouvelle
// réservation à enregistrer, ou null si le créneau n'est plus libre.
// Un verrou par jour garantit que deux clients ne peuvent pas passer en même temps.
async function bookSlot(day, decide) {
  if (!pool) {
    const booking = decide(memory.filter((b) => b.day === day));
    if (!booking) return null;
    const saved = { id: nextMemoryId++, ...booking, created_at: new Date() };
    memory.push(saved);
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
      `INSERT INTO bookings (day, start_min, end_min, barber, services, price, client_name, phone, email, comment)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [booking.day, booking.start_min, booking.end_min, booking.barber,
        booking.services, booking.price, booking.client_name, booking.phone,
        booking.email, booking.comment]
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

// Supprime une réservation. Renvoie true si elle existait.
async function deleteBooking(id) {
  if (!pool) {
    const index = memory.findIndex((b) => b.id === id);
    if (index === -1) return false;
    memory.splice(index, 1);
    return true;
  }
  const { rowCount } = await pool.query('DELETE FROM bookings WHERE id = $1', [id]);
  return rowCount > 0;
}

module.exports = { init, getBookingsForDay, getBookingsFrom, bookSlot, deleteBooking };
