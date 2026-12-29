// Script Google du site A.B Coiffure : ajoute les rendez-vous dans les Google Agenda des coiffeurs, et les retire.
// À coller dans https://script.google.com (étapes dans le README du site).
// Il agit avec le compte Google de la personne qui l'installe : chaque coiffeur partage son agenda avec ce compte.

// À exécuter une seule fois, à la main : crée la clé secrète et l'affiche dans le journal d'exécution.
function installer() {
  const reglages = PropertiesService.getScriptProperties();
  if (!reglages.getProperty('CLE')) {
    reglages.setProperty('CLE', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  }
  console.log('Compte à qui partager les agendas : ' + CalendarApp.getDefaultCalendar().getId());
  console.log('AGENDA_KEY (secrète, à coller dans Render) : ' + reglages.getProperty('CLE'));
}

// Appelé par le site. Sans la bonne clé, il ne fait rien.
function doPost(e) {
  let reponse;
  try {
    const demande = JSON.parse(e.postData.contents);
    const cle = PropertiesService.getScriptProperties().getProperty('CLE');
    if (!cle || demande.key !== cle) reponse = { error: 'key' };
    else reponse = traiter(demande);
  } catch (err) {
    reponse = { error: String(err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(reponse)).setMimeType(ContentService.MimeType.JSON);
}

function traiter(demande) {
  const compte = CalendarApp.getDefaultCalendar().getId();
  const agenda = ouvrirAgenda(demande.calendar);
  if (!agenda) return { error: 'access', account: compte };

  if (demande.action === 'check') {
    if (demande.write && !peutEcrire(agenda)) return { error: 'access', account: compte };
    return { ok: true, account: compte };
  }
  if (demande.action === 'add') return ajouter(agenda, demande.event);
  if (demande.action === 'remove') return retirer(agenda, demande.event);
  return { error: 'action' };
}

// Un agenda partagé doit d'abord être ajouté à la liste du compte (masqué, pour ne pas encombrer l'écran).
function ouvrirAgenda(id) {
  const agenda = CalendarApp.getCalendarById(id);
  if (agenda) return agenda;
  try {
    return CalendarApp.subscribeToCalendar(id, { hidden: true, selected: false });
  } catch (err) {
    return null; // pas partagé avec ce compte
  }
}

// Google n'indique pas si on a le droit d'écrire : on essaie avec un événement en l'an 2000, supprimé aussitôt.
function peutEcrire(agenda) {
  try {
    agenda.createEvent('Test du site', new Date(2000, 0, 1, 10), new Date(2000, 0, 1, 11)).deleteEvent();
    return true;
  } catch (err) {
    return false;
  }
}

// Retrouve l'événement du site grâce à la référence écrite dans sa description.
function chercher(agenda, event) {
  return agenda.getEvents(heure(event.day, event.start), heure(event.day, event.end))
    .find((x) => x.getDescription().indexOf(event.ref) !== -1);
}

function heure(jour, texte) {
  return Utilities.parseDate(jour + ' ' + texte, 'Europe/Paris', 'yyyy-MM-dd HH:mm');
}

function ajouter(agenda, event) {
  // S'il existe déjà (une réponse s'était perdue), on ne l'ajoute pas une deuxième fois.
  const cree = chercher(agenda, event)
    || agenda.createEvent(event.title, heure(event.day, event.start), heure(event.day, event.end), { description: event.description });
  return { ok: true, id: cree.getId() };
}

function retirer(agenda, event) {
  const trouve = (event.id && agenda.getEventById(event.id)) || chercher(agenda, event);
  if (!trouve) return { ok: true };
  try {
    trouve.deleteEvent();
  } catch (err) {
    // Le coiffeur l'avait peut-être déjà supprimé. S'il est toujours là, c'est une vraie erreur.
    if (chercher(agenda, event)) throw err;
  }
  return { ok: true };
}
