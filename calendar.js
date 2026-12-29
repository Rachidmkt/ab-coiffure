// Google Agenda : chaque rendez-vous apparaît dans l'agenda du coiffeur, et en disparaît s'il est annulé.
// Variable à définir sur Render :
//   GOOGLE_SERVICE_ACCOUNT : contenu complet du fichier de clé JSON d'un compte de service Google (voir README)
// Chaque coiffeur doit aussi partager son agenda avec l'adresse de ce compte de service.
// Sans cette variable, rien n'est ajouté dans les agendas et le site fonctionne normalement.

const crypto = require('crypto');
const db = require('./db');

const API = 'https://www.googleapis.com/calendar/v3/calendars';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TIME_ZONE = 'Europe/Paris';
// Droits Google qui permettent d'écrire dans un agenda partagé.
const WRITE_ROLES = ['owner', 'writer', 'writerWithoutPrivateAccess'];

const account = readAccount();

function readAccount() {
  if (!process.env.GOOGLE_SERVICE_ACCOUNT) return null;
  try {
    const { client_email: email, private_key: key } = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT);
    return { email, key: crypto.createPrivateKey(key) };
  } catch {
    // On n'affiche pas l'erreur d'origine : elle pourrait contenir un morceau de la clé.
    console.error('GOOGLE_SERVICE_ACCOUNT illisible : collez tout le contenu du fichier JSON.');
    return null;
  }
}

function isConfigured() {
  return Boolean(account);
}

// Adresse avec laquelle les coiffeurs partagent leur agenda (null si non configuré).
function accountEmail() {
  return account ? account.email : null;
}

// ---------- Appels à Google ----------

let token = { value: '', expires: 0 };

// Le site prouve son identité avec sa clé, et Google lui donne un jeton valable une heure.
async function getToken() {
  if (Date.now() < token.expires) return token.value;
  const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: account.email,
    scope: 'https://www.googleapis.com/auth/calendar.events',
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  })}`;
  const signature = crypto.sign('sha256', Buffer.from(unsigned), account.key).toString('base64url');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`connexion à Google refusée (${res.status})`);
  const data = await res.json();
  token = { value: data.access_token, expires: Date.now() + (data.expires_in - 60) * 1000 };
  return token.value;
}

async function call(calendarId, path, { method = 'GET', body } = {}) {
  return fetch(`${API}/${encodeURIComponent(calendarId)}/events${path}`, {
    method,
    headers: { Authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
}

// Le site peut-il écrire dans cet agenda ? On demande seulement notre droit d'accès, aucun événement n'est lu.
async function canWrite(calendarId) {
  const res = await call(calendarId, '?maxResults=1&fields=accessRole');
  if (res.status === 403 || res.status === 404) return false;
  if (!res.ok) throw new Error(`Google a répondu ${res.status}`);
  return WRITE_ROLES.includes((await res.json()).accessRole);
}

function toDateTime(day, minutes) {
  const h = String(Math.floor(minutes / 60)).padStart(2, '0');
  const m = String(minutes % 60).padStart(2, '0');
  return { dateTime: `${day}T${h}:${m}:00`, timeZone: TIME_ZONE };
}

async function insertEvent(event, booking) {
  const res = await call(event.calendar_id, '', {
    method: 'POST',
    body: {
      id: event.id,
      summary: `${booking.client_name} · ${booking.services}`,
      // Google affiche la description comme du HTML : on retire les chevrons du commentaire.
      description: [
        `Téléphone : ${booking.phone}`,
        `Prix : ${booking.price} €`,
        booking.comment && `Commentaire : ${booking.comment.replace(/[<>]/g, '')}`,
        'Pour annuler, passez par l\'espace salon du site : supprimer cet événement ne prévient pas le client.',
      ].filter(Boolean).join('\n'),
      start: toDateTime(booking.day, booking.start_min),
      end: toDateTime(booking.day, booking.end_min),
    },
  });
  // 409 : l'événement existe déjà (une réponse de Google s'était perdue).
  if (!res.ok && res.status !== 409) throw new Error(`Google a répondu ${res.status}`);
}

async function removeEvent(event) {
  const res = await call(event.calendar_id, `/${event.id}`, { method: 'DELETE' });
  if (res.ok || res.status === 410) return; // 410 : déjà supprimé
  // 404 : l'événement n'existe pas, ou l'agenda n'est plus partagé. Dans le second cas il faudra réessayer.
  if (res.status === 404 && (!event.created || await canWrite(event.calendar_id))) return;
  throw new Error(`Google a répondu ${res.status}`);
}

// ---------- Synchronisation ----------
// On compare les rendez-vous du site aux événements déjà créés, puis on ajoute ou retire ce qu'il faut.
// Tout passe par là : réservation, annulation, effacement des données, adresse ajoutée ou changée.
// Ce qui échoue (ex. agenda pas encore partagé) est réessayé à la synchronisation suivante.

async function run(today) {
  const [barbers, all, events] = await Promise.all([
    db.getBarbers(), db.getBookingsFrom(''), db.getCalendarEvents(),
  ]);
  const bookings = new Map(all.filter((b) => b.kind === 'booking').map((b) => [b.id, b]));
  const calendarOf = (booking) => barbers.find((b) => b.id === booking.barber)?.calendar_email || '';

  // Après un échec sur un agenda, on n'insiste pas avant la prochaine synchronisation.
  const failed = new Set();
  const attempt = async (calendarId, action) => {
    if (failed.has(calendarId)) return;
    try {
      await action();
    } catch (err) {
      failed.add(calendarId);
      console.error(`Agenda non mis à jour, nouvel essai plus tard : ${err.message}`);
    }
  };

  const kept = new Map();
  for (const event of events) {
    const booking = bookings.get(event.booking_id);
    if (booking && calendarOf(booking) === event.calendar_id) {
      kept.set(event.booking_id, event);
      continue;
    }
    await attempt(event.calendar_id, async () => {
      await removeEvent(event);
      await db.deleteCalendarEvent(event.id);
    });
  }

  for (const booking of bookings.values()) {
    const calendarId = calendarOf(booking);
    if (!calendarId || booking.day < today || kept.get(booking.id)?.created) continue;
    await attempt(calendarId, async () => {
      let event = kept.get(booking.id);
      if (!event) {
        // Noté avant l'appel à Google : même si le site s'arrête au milieu, on saura retirer l'événement.
        event = { id: crypto.randomUUID().replace(/-/g, ''), calendar_id: calendarId, booking_id: booking.id, created: false };
        await db.addCalendarEvent(event);
      }
      await insertEvent(event, booking);
      await db.markCalendarEventCreated(event.id);
    });
  }
}

let queue = Promise.resolve();

// Une seule synchronisation à la fois : une annulation ne peut pas doubler l'ajout du même rendez-vous.
function sync(today) {
  if (!isConfigured()) return Promise.resolve();
  queue = queue.then(() => run(today)).catch((err) => console.error('Agendas non synchronisés :', err.message));
  return queue;
}

module.exports = { isConfigured, accountEmail, canWrite, sync };
