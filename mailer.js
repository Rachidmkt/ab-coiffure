// E-mails aux clients via Brevo : confirmation de réservation, déplacement et annulation par le salon.
// Variables à définir sur Render :
//   BREVO_API_KEY : clé API Brevo (Brevo > SMTP & API > Clés API)
//   MAIL_SENDER   : adresse d'envoi validée dans Brevo (Brevo > Expéditeurs)
// Si l'une des deux manque, aucun e-mail n'est envoyé et le site fonctionne normalement.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SALON_NAME = 'A.B Coiffure';
const SALON_ADDRESS = '39 avenue Antoine de Saint-Exupéry, 69100 Villeurbanne';
const SALON_PHONE = '07 58 01 54 20';

// Les messageries (Gmail surtout) gardent une copie de l'image pour chaque adresse.
// L'adresse contient donc l'empreinte du fichier : si le logo change, elle change aussi.
const LOGO_VERSION = crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(__dirname, 'public/img/logo-112.png')))
  .digest('hex').slice(0, 10);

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
function layout(title, paragraphs, siteUrl) {
  const body = paragraphs.map((p) => `<p style="margin:0 0 14px">${p}</p>`).join('');
  return `<!DOCTYPE html>
<html lang="fr"><body style="margin:0;padding:24px;background:#faf8f5;font-family:Arial,sans-serif;color:#1c1b19">
  <div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #e4ded4;border-radius:14px;padding:28px">
    <p style="margin:0 0 18px;font-size:20px;font-weight:bold">
      <img src="${siteUrl}/img/logo-112.png?v=${LOGO_VERSION}" alt="" width="48" height="48" style="vertical-align:middle;margin-right:10px">A.B <span style="color:#b08a4f">Coiffure</span>
    </p>
    <h1 style="margin:0 0 18px;font-size:20px">${title}</h1>
    ${body}
    <p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e4ded4;font-size:13px;color:#6b665e">
      ${SALON_NAME} · ${SALON_ADDRESS}<br>
      ${SALON_PHONE} · <a href="${siteUrl}" style="color:#8c6a36">${siteUrl.replace(/^https?:\/\//, '')}</a>
    </p>
    <p style="margin:12px 0 0;font-size:12px;color:#6b665e">
      Vous recevez cet e-mail car un rendez-vous a été pris avec votre adresse. Elle ne sert pas à envoyer de la publicité.
      <a href="${siteUrl}/confidentialite" style="color:#8c6a36">Vos données et comment les faire effacer</a>
    </p>
  </div>
</body></html>`;
}

// Même pied de page que layout(), pour la version texte.
function textFooter(siteUrl) {
  return `\n\n--\n${SALON_NAME}, ${SALON_ADDRESS}, ${SALON_PHONE}\n`
    + 'Vous recevez cet e-mail car un rendez-vous a été pris avec votre adresse. Elle ne sert pas à envoyer de la publicité.\n'
    + `Vos données et comment les faire effacer : ${siteUrl}/confidentialite`;
}

async function send({ to, name, subject, html, text }) {
  if (!isConfigured() || !to) return;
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
}

// Envoie l'e-mail en arrière-plan : une erreur d'envoi ne bloque jamais la réservation.
function sendInBackground(message) {
  send(message).catch((err) => console.error('E-mail non envoyé :', err.message));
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
      `Un empêchement, ou besoin de changer la date ou l'heure ? Appelez le salon au <a href="tel:+33758015420" style="color:#8c6a36">${SALON_PHONE}</a>.`,
    ], siteUrl),
    text: `Bonjour ${booking.name},\n\nVotre rendez-vous chez ${SALON_NAME} est confirmé : ${when} avec ${booking.barber}.\n`
      + `Prestations : ${booking.services} (${booking.price} €).\n\nUn empêchement, ou besoin de changer la date ou l'heure ? Appelez le ${SALON_PHONE}.${textFooter(siteUrl)}`,
  });
}

// `booking` : comme pour sendConfirmation, plus l'ancien rendez-vous { oldDay, oldTime, oldBarber }
function sendMove(booking, siteUrl) {
  const when = `${formatDay(booking.day)} à ${formatTime(booking.time)}`;
  const oldWhen = `${formatDay(booking.oldDay)} à ${formatTime(booking.oldTime)}`;
  sendInBackground({
    to: booking.email,
    name: booking.name,
    subject: `Votre rendez-vous chez ${SALON_NAME} est déplacé au ${formatDay(booking.day)} à ${formatTime(booking.time)}`,
    html: layout('Votre rendez-vous a été déplacé', [
      `Bonjour ${escapeHtml(booking.name)},`,
      `Nous vous attendons maintenant le <strong>${when}</strong> avec <strong>${escapeHtml(booking.barber)}</strong>.`,
      `Ce rendez-vous remplace celui du ${oldWhen} avec ${escapeHtml(booking.oldBarber)}.`,
      `Prestations : ${escapeHtml(booking.services)} · ${booking.price} € (fin prévue vers ${formatTime(booking.endTime)}).`,
      `Cette heure ne vous convient pas ? Appelez le salon au <a href="tel:+33758015420" style="color:#8c6a36">${SALON_PHONE}</a>.`,
    ], siteUrl),
    text: `Bonjour ${booking.name},\n\nVotre rendez-vous chez ${SALON_NAME} a été déplacé : ${when} avec ${booking.barber}.\n`
      + `Il remplace celui du ${oldWhen} avec ${booking.oldBarber}.\n`
      + `Prestations : ${booking.services} (${booking.price} €).\n\nCette heure ne vous convient pas ? Appelez le ${SALON_PHONE}.${textFooter(siteUrl)}`,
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

// Efface chez Brevo l'historique des e-mails envoyés à une adresse. Renvoie true si c'est fait.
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

module.exports = { isConfigured, sendConfirmation, sendMove, sendCancellation, deleteHistory };
