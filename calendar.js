// Google Agenda : chaque rendez-vous apparaît dans l'agenda du coiffeur, et en disparaît s'il est annulé.
// Le site passe par un petit script Google gratuit (google/agenda.gs, installation dans le README).
// Variables à définir sur Render :
//   AGENDA_URL : adresse de l'application web du script (https://script.google.com/macros/s/.../exec)
//   AGENDA_KEY : clé secrète affichée par le script
// Chaque coiffeur doit aussi partager son agenda avec le compte Google qui a installé le script.
// Sans ces variables, rien n'est ajouté dans les agendas et le site fonctionne normalement.

const crypto = require('crypto');
const db = require('./db');

function isConfigured() {
  return Boolean(process.env.AGENDA_URL && process.env.AGENDA_KEY);
}

// ---------- Appels au script Google ----------

// Renvoie la réponse du script : { ok: true, ... } ou { error }.
async function call(action, calendarId, data) {
  const res = await fetch(process.env.AGENDA_URL.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: process.env.AGENDA_KEY.trim(), action, calendar: calendarId, ...data }),
    signal: AbortSignal.timeout(30_000), // le script met parfois plusieurs secondes à répondre
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    // Une page web au lieu d'une réponse : adresse fausse, script supprimé ou accès mal réglé.
    throw new Error(`le script Google n'a pas répondu correctement (${res.status})`);
  }
}

const ERRORS = {
  key: 'AGENDA_KEY ne correspond pas à la clé du script',
  access: 'agenda pas partagé avec le site',
};

async function callOrThrow(action, calendarId, data) {
  const answer = await call(action, calendarId, data);
  if (!answer.ok) throw new Error(ERRORS[answer.error] || answer.error);
  return answer;
}

// Agendas où l'on a déjà vérifié le droit d'écrire, pour ne pas refaire l'essai à chaque affichage.
const writable = new Set();

// État d'un agenda : "ok", "waiting" (pas encore partagé) ou "key" (mauvaise clé).
// `account` est l'adresse avec laquelle le coiffeur doit partager son agenda.
async function check(calendarId) {
  const { ok, error, account } = await call('check', calendarId, { write: !writable.has(calendarId) });
  if (ok) {
    writable.add(calendarId);
    return { state: 'ok', account };
  }
  writable.delete(calendarId);
  if (error === 'access') return { state: 'waiting', account };
  if (error === 'key') return { state: 'key' };
  throw new Error(error);
}

function toTime(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

async function insertEvent(event, booking) {
  const { id } = await callOrThrow('add', event.calendar_id, {
    event: {
      ref: event.id,
      day: booking.day,
      start: toTime(booking.start_min),
      end: toTime(booking.end_min),
      title: `${booking.client_name} · ${booking.services}`,
      // Google affiche la description comme du HTML : on retire les chevrons du commentaire.
      description: [
        `Téléphone : ${booking.phone}`,
        `Prix : ${booking.price} €`,
        booking.comment && `Commentaire : ${booking.comment.replace(/[<>]/g, '')}`,
        'Pour annuler, passez par l\'espace salon du site : supprimer cet événement ne prévient pas le client.',
        `Réf. ${event.id}`,
      ].filter(Boolean).join('\n'),
    },
  });
  return id;
}

async function removeEvent(event) {
  const answer = await call('remove', event.calendar_id, {
    event: { ref: event.id, id: event.google_id, day: event.day, start: toTime(event.start_min), end: toTime(event.end_min) },
  });
  if (answer.ok) return;
  // Agenda jamais partagé : l'événement n'a pas pu être ajouté, il n'y a rien à retirer.
  if (answer.error === 'access' && !event.created) return;
  throw new Error(ERRORS[answer.error] || answer.error);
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
        event = {
          id: crypto.randomBytes(6).toString('hex'),
          calendar_id: calendarId,
          booking_id: booking.id,
          day: booking.day,
          start_min: booking.start_min,
          end_min: booking.end_min,
          created: false,
        };
        await db.addCalendarEvent(event);
      }
      await db.markCalendarEventCreated(event.id, await insertEvent(event, booking));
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

module.exports = { isConfigured, check, sync };
