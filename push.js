// Notifications sur les téléphones de l'équipe dès qu'un client réserve (« Web Push »).
// Gratuit et sans compte : le message passe par le service de notifications du téléphone
// (Apple, Google, Mozilla ou Microsoft), chiffré de bout en bout.
// Rien à régler sur Render : les clés sont créées au premier démarrage et gardées dans la base.

const auth = require('./auth');
const db = require('./db');

const FALLBACK_URL = 'https://ab-coiffure.onrender.com';
const MAX_TTL = 24 * 3600; // téléphone éteint : le message attend un jour au plus

let webpush = null;
let publicKey = '';

async function init() {
  webpush = await import('web-push');
  const { VAPID_PUBLIC: pub, VAPID_PRIVATE: priv } = await db.initSettings(() => {
    const keys = webpush.generateVAPIDKeys();
    return { VAPID_PUBLIC: keys.publicKey, VAPID_PRIVATE: keys.privateKey };
  });
  // Apple exige une adresse de contact valide. Render donne l'adresse du site dans RENDER_EXTERNAL_URL.
  webpush.setVapidDetails(process.env.RENDER_EXTERNAL_URL || FALLBACK_URL, pub, priv);
  publicKey = pub;
}

function getPublicKey() {
  return publicKey;
}

// ---------- Téléphones inscrits ----------

// Le serveur n'écrit qu'aux vrais services de notifications, jamais à une adresse quelconque.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;

// Vérifie l'inscription envoyée par le navigateur. Renvoie null si elle est invalide.
function readSubscription(body) {
  const endpoint = String(body?.endpoint || '');
  const p256dh = String(body?.keys?.p256dh || '');
  const secret = String(body?.keys?.auth || '');
  if (endpoint.length > 2000 || !URL.canParse(endpoint)) return null;
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.port || !PUSH_HOSTS.test(url.hostname)) return null;
  if (Buffer.from(p256dh, 'base64url').length !== 65 || Buffer.from(secret, 'base64url').length !== 16) return null;
  return { endpoint, p256dh, auth: secret };
}

// Un téléphone n'est lié qu'à un seul compte : le dernier qui s'y est connecté.
function subscribe(user, subscription) {
  return db.savePushSubscription({ ...subscription, barber_id: user.id || '', account_key: user.key });
}

// Un téléphone n'est plus prévenu si son compte est supprimé ou si le mot de passe a changé.
function isCurrent(subscription, barbers) {
  if (!subscription.barber_id) return subscription.account_key === auth.accountKey(null);
  const barber = barbers.find((b) => b.id === subscription.barber_id);
  return Boolean(barber && barber.password_hash) && subscription.account_key === auth.accountKey(barber);
}

async function prune() {
  const [subscriptions, barbers] = await Promise.all([db.getPushSubscriptions(), db.getBarbers()]);
  for (const s of subscriptions) if (!isCurrent(s, barbers)) await db.deletePushSubscription(s.endpoint);
}

// ---------- Envoi ----------

async function send(subscription, message, ttl = MAX_TTL) {
  try {
    await webpush.sendNotification(
      { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
      JSON.stringify(message),
      { TTL: ttl, urgency: 'high', timeout: 15_000 },
    );
    return true;
  } catch (err) {
    // 404 ou 410 : l'application a été retirée du téléphone, ou les notifications coupées.
    if (err.statusCode === 404 || err.statusCode === 410) await db.deletePushSubscription(subscription.endpoint);
    else console.error('Notification non envoyée :', err.statusCode || '', err.body || err.message);
    return false;
  }
}

function formatWhen(day, time) {
  const date = new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long',
  });
  return `${date} à ${time.replace(':', 'h')}`;
}

// Prévient le coiffeur concerné et le super admin. Une erreur ici ne bloque jamais la réservation.
// `booking` : { id, day, time, barberId, barber, services, name, minutesLeft }
async function notifyBooking(booking) {
  try {
    const [subscriptions, barbers] = await Promise.all([db.getPushSubscriptions(), db.getBarbers()]);
    const ttl = Math.min(MAX_TTL, Math.max(60, booking.minutesLeft * 60)); // inutile après le rendez-vous
    await Promise.all(subscriptions
      .filter((s) => (!s.barber_id || s.barber_id === booking.barberId) && isCurrent(s, barbers))
      .map((s) => send(s, {
        title: 'Nouveau rendez-vous',
        body: `${booking.name}, ${formatWhen(booking.day, booking.time)}\n${booking.services}${s.barber_id ? '' : ` avec ${booking.barber}`}`,
        tag: `booking-${booking.id}`,
      }, ttl)));
  } catch (err) {
    console.error('Notifications non envoyées :', err.message);
  }
}

// Message d'essai, vers un téléphone déjà inscrit par ce compte.
async function sendTest(user, endpoint) {
  const subscription = (await db.getPushSubscriptions())
    .find((s) => s.endpoint === endpoint && s.barber_id === (user.id || ''));
  if (!subscription) return false;
  return send(subscription, {
    title: 'Les notifications marchent',
    body: 'Vous serez prévenu ici dès qu\'un client réserve.',
    tag: 'test',
  }, 60);
}

module.exports = { init, getPublicKey, readSubscription, subscribe, prune, notifyBooking, sendTest };
