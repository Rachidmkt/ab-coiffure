// E-mails via Brevo : confirmation et annulation, pour le client et pour le coiffeur concerné.
// Variables à définir sur Render :
//   BREVO_API_KEY : clé API Brevo (Brevo > SMTP & API > Clés API)
//   MAIL_SENDER   : adresse d'envoi validée dans Brevo (Brevo > Expéditeurs)
// Si l'une des deux manque, aucun e-mail n'est envoyé et le site fonctionne normalement.

const SALON_NAME = 'A.B Coiffure';
const SALON_ADDRESS = '39 avenue Antoine de Saint-Exupéry, 69100 Villeurbanne';
const SALON_PHONE = '07 58 01 54 20';

const CLIENT_NOTE = 'Vous recevez cet e-mail car un rendez-vous a été pris avec votre adresse. Elle ne sert pas à envoyer de la publicité.';
const BARBER_NOTE = 'Vous recevez cet e-mail car votre adresse est enregistrée dans l\'équipe du salon. Le super admin peut la retirer dans l\'espace salon.';

function isConfigured() {
  return Boolean(process.env.BREVO_API_KEY && process.env.MAIL_SENDER);
}

// Évite qu'un nom ou un commentaire saisi par un client soit interprété comme du HTML.
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function formatDay(day) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
}

function formatTime(time) {
  return time.replace(':', 'h');
}

// Mise en page commune : un en-tête, le texte, puis l'adresse et le téléphone du salon.
// `forBarber` : l'e-mail s'adresse à un coiffeur, pas à un client.
function layout(title, paragraphs, siteUrl, forBarber = false) {
  const body = paragraphs.map((p) => `<p style="margin:0 0 14px">${p}</p>`).join('');
  return `<!DOCTYPE html>
<html lang="fr"><body style="margin:0;padding:24px;background:#faf8f5;font-family:Arial,sans-serif;color:#1c1b19">
  <div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #e4ded4;border-radius:14px;padding:28px">
    <p style="margin:0 0 18px;font-size:20px;font-weight:bold">
      <img src="${siteUrl}/img/logo-112.png" alt="" width="48" height="48" style="vertical-align:middle;margin-right:10px">A.B <span style="color:#b08a4f">Coiffure</span>
    </p>
    <h1 style="margin:0 0 18px;font-size:20px">${title}</h1>
    ${body}
    <p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e4ded4;font-size:13px;color:#6b665e">
      ${SALON_NAME} · ${SALON_ADDRESS}<br>
      ${SALON_PHONE} · <a href="${siteUrl}" style="color:#8c6a36">${siteUrl.replace(/^https?:\/\//, '')}</a>
    </p>
    <p style="margin:12px 0 0;font-size:12px;color:#6b665e">
      ${forBarber ? BARBER_NOTE : CLIENT_NOTE}
      <a href="${siteUrl}/confidentialite" style="color:#8c6a36">Vos données et comment les faire effacer</a>
    </p>
  </div>
</body></html>`;
}

// Même pied de page que layout(), pour la version texte.
function textFooter(siteUrl, forBarber = false) {
  return `\n\n--\n${SALON_NAME}, ${SALON_ADDRESS}, ${SALON_PHONE}\n`
    + `${forBarber ? BARBER_NOTE : CLIENT_NOTE}\n`
    + `Vos données et comment les faire effacer : ${siteUrl}/confidentialite`;
}

// Renvoie l'identifiant de l'e-mail chez Brevo.
async function send({ to, name, subject, html, text }) {
  if (!isConfigured() || !to) return null;
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: SALON_NAME, email: process.env.MAIL_SENDER },
      // Pas de suivi individuel des ouvertures et des clics. Brevo n'en tient compte que si
      // le « consentement au suivi par contact » est activé dans le compte (voir README).
      to: [{ email: to, name, contactPixelTrackingConsent: false }],
      subject,
      htmlContent: html,
      textContent: text,
    }),
  });
  if (!res.ok) throw new Error(`Brevo a refusé l'envoi (${res.status}) : ${await res.text()}`);
  return (await res.json()).messageId || null;
}

// Envoie l'e-mail en arrière-plan : une erreur d'envoi ne bloque jamais la réservation.
// `onSent` (facultatif) reçoit l'identifiant de l'e-mail chez Brevo.
function sendInBackground(message, onSent) {
  send(message)
    .then((messageId) => messageId && onSent?.(messageId))
    .catch((err) => console.error('E-mail non envoyé :', err.message));
}

// `booking` : { day, time, endTime, barber, services, price, name, email }
function sendConfirmation(booking, siteUrl) {
  const when = `${formatDay(booking.day)} à ${formatTime(booking.time)}`;
  sendInBackground({
    to: booking.email,
    name: booking.name,
    subject: `Votre rendez-vous chez ${SALON_NAME} le ${formatDay(booking.day)}`,
    html: layout('Votre rendez-vous est confirmé', [
      `Bonjour ${escapeHtml(booking.name)},`,
      `Nous vous attendons le <strong>${when}</strong> avec <strong>${escapeHtml(booking.barber)}</strong>.`,
      `Prestations : ${escapeHtml(booking.services)} · ${booking.price} € (fin prévue vers ${formatTime(booking.endTime)}).`,
      `Un empêchement ? Merci de prévenir le salon au <a href="tel:+33758015420" style="color:#8c6a36">${SALON_PHONE}</a>.`,
    ], siteUrl),
    text: `Bonjour ${booking.name},\n\nVotre rendez-vous chez ${SALON_NAME} est confirmé : ${when} avec ${booking.barber}.\n`
      + `Prestations : ${booking.services} (${booking.price} €).\n\nUn empêchement ? Appelez le ${SALON_PHONE}.${textFooter(siteUrl)}`,
  });
}

function sendCancellation(booking, siteUrl) {
  const when = `${formatDay(booking.day)} à ${formatTime(booking.time)}`;
  sendInBackground({
    to: booking.email,
    name: booking.name,
    subject: `Votre rendez-vous chez ${SALON_NAME} a été annulé`,
    html: layout('Votre rendez-vous a été annulé', [
      `Bonjour ${escapeHtml(booking.name)},`,
      `Votre rendez-vous du <strong>${when}</strong> avec ${escapeHtml(booking.barber)} (${escapeHtml(booking.services)}) a été annulé par le salon.`,
      `Vous pouvez reprendre rendez-vous sur <a href="${siteUrl}/#reserver" style="color:#8c6a36">notre site</a> ou en appelant le ${SALON_PHONE}. Merci de votre compréhension.`,
    ], siteUrl),
    text: `Bonjour ${booking.name},\n\nVotre rendez-vous du ${when} avec ${booking.barber} a été annulé par le salon.\n`
      + `Pour reprendre rendez-vous : ${siteUrl}/#reserver ou ${SALON_PHONE}.${textFooter(siteUrl)}`,
  });
}

// Prévient le coiffeur d'un nouveau rendez-vous (`cancelled` : false) ou d'une annulation (true).
// Le téléphone, l'e-mail et le commentaire du client ne sont pas dans le message : le site ne pourra pas
// effacer ce qui est dans la messagerie du coiffeur. Ils sont dans l'espace salon et dans l'agenda.
function sendToBarber(booking, siteUrl, { to, cancelled }, onSent) {
  const when = `${formatDay(booking.day)} à ${formatTime(booking.time)}`;
  const title = cancelled ? 'Rendez-vous annulé' : 'Nouveau rendez-vous';
  const outcome = cancelled ? 'Ce créneau est de nouveau libre sur le site.' : `Fin prévue vers ${formatTime(booking.endTime)}.`;
  sendInBackground({
    to,
    name: booking.barber,
    subject: `${title} : ${booking.name}, ${when}`,
    html: layout(title, [
      `Bonjour ${escapeHtml(booking.barber)},`,
      `<strong>${escapeHtml(booking.name)}</strong>, le <strong>${when}</strong>.`,
      `Prestations : ${escapeHtml(booking.services)} · ${booking.price} €. ${outcome}`,
      `Tous vos rendez-vous sont dans <a href="${siteUrl}/admin" style="color:#8c6a36">l'espace salon</a>.`,
    ], siteUrl, true),
    text: `Bonjour ${booking.barber},\n\n${title} : ${booking.name}, le ${when}.\n`
      + `Prestations : ${booking.services} (${booking.price} €). ${outcome}\n\n`
      + `Tous vos rendez-vous : ${siteUrl}/admin${textFooter(siteUrl, true)}`,
  }, onSent);
}

// Efface chez Brevo l'historique des e-mails envoyés à une adresse, ou d'un seul e-mail avec son identifiant.
// Renvoie true si c'est fait.
async function deleteHistory(email) {
  if (!isConfigured()) return false;
  try {
    const res = await fetch(`https://api.brevo.com/v3/smtp/log/${encodeURIComponent(email)}`, {
      method: 'DELETE',
      headers: { 'api-key': process.env.BREVO_API_KEY, Accept: 'application/json' },
    });
    // 404 : Brevo n'a rien pour cette adresse, il n'y a donc rien à effacer.
    if (res.ok || res.status === 404) return true;
    console.error(`Historique Brevo non effacé (${res.status}).`);
  } catch (err) {
    console.error('Historique Brevo non effacé :', err.message);
  }
  return false;
}

module.exports = { isConfigured, sendConfirmation, sendCancellation, sendToBarber, deleteHistory };
