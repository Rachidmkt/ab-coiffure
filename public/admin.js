// Espace salon.
// - Membres de l'équipe : rendez-vous à venir (filtre par coiffeur, déplacement, annulation).
// - Super admin : en plus, gestion des prestations et de l'équipe (comptes).
// Le jeton de connexion est gardé jusqu'à la fermeture de l'onglet (sessionStorage),
// ou 30 jours si l'on coche « Rester connecté » (localStorage).
// L'installation sur le téléphone et les notifications sont dans admin-app.js.

const $ = (id) => document.getElementById(id);

let token = sessionStorage.getItem('adminToken') || localStorage.getItem('adminToken') || '';
let user = null;
let bookings = [];
let filter = 'Tous';

// ---------- Appels au serveur ----------

function saveToken(value, remember) {
  token = value;
  sessionStorage.removeItem('adminToken');
  localStorage.removeItem('adminToken');
  if (value) (remember ? localStorage : sessionStorage).setItem('adminToken', value);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw new Error('Pas de connexion internet. Réessayez dans un instant.'); });
  // Une page web au lieu d'une réponse : le serveur redémarre.
  const data = await res.json().catch(() => ({ error: 'Le site ne répond pas. Réessayez dans un instant.' }));
  if (res.status === 401 && path !== '/api/admin/login') {
    showLogin(data.error);
    throw new Error(data.error);
  }
  if (!res.ok) throw new Error(data.error);
  return data;
}

function formatDay(day) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long',
  });
}

// Crée un élément HTML avec une classe et un texte (le texte n'est jamais interprété comme du HTML).
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function input(type, value, attrs = {}) {
  const node = document.createElement('input');
  node.type = type;
  node.value = value ?? '';
  Object.assign(node, attrs);
  return node;
}

function labeled(text, field) {
  const label = el('label', '', text);
  label.append(field);
  return label;
}

function button(text, className, onClick) {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

// ---------- Connexion ----------

function showLogin(message = '') {
  saveToken('');
  user = null;
  $('starting').hidden = true;
  $('loginError').textContent = message;
  $('loginForm').hidden = false;
  $('app').hidden = true;
  closeNewBooking();
  closeNewBlock();
  $('moveDialog').close();
  $('logoutBtn').hidden = true;
}

async function start() {
  $('loginForm').hidden = true;
  $('starting').hidden = false;
  $('starting').textContent = 'Connexion…';
  try {
    const { token: newToken, ...me } = await api('/api/admin/me');
    if (newToken) saveToken(newToken, true);
    user = me;
  } catch (err) {
    // Session invalide : showLogin a déjà été appelé. Sinon (réseau coupé), on garde la connexion et on propose de réessayer.
    if (token) $('starting').replaceChildren(`${err.message} `, button('Réessayer', 'link-btn', start));
    return;
  }
  $('starting').hidden = true;
  $('loginForm').hidden = true;
  $('app').hidden = false;
  $('logoutBtn').hidden = false;
  $('whoami').textContent = `Connecté : ${user.name}`;
  $('tabs').hidden = user.role !== 'super';
  showTab('bookings');
  salonApp.start();
}

$('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('loginError').textContent = '';
  try {
    const data = await api('/api/admin/login', {
      method: 'POST',
      body: { name: $('loginName').value, password: $('password').value, remember: $('remember').checked },
    });
    saveToken(data.token, $('remember').checked);
    $('password').value = '';
    start();
  } catch (err) {
    $('loginError').textContent = err.message;
  }
});

$('logoutBtn').addEventListener('click', async () => {
  $('logoutBtn').disabled = true;
  await salonApp.stopNotifications(); // un téléphone déconnecté ne doit plus rien recevoir
  $('logoutBtn').disabled = false;
  showLogin();
});

// ---------- Onglets (super admin) ----------

function showTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $('bookingsPanel').hidden = name !== 'bookings';
  $('servicesPanel').hidden = name !== 'services';
  $('teamPanel').hidden = name !== 'team';
  $('dataPanel').hidden = name !== 'data';
  resetClientData();
  if (name === 'bookings') loadBookings();
  if (name === 'services') loadServices();
  if (name === 'team') loadTeam();
}

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => showTab(tab.dataset.tab));
});

// ---------- Rendez-vous ----------

async function loadBookings() {
  try {
    bookings = await api('/api/admin/bookings');
    renderBookings();
  } catch (err) {
    $('countText').textContent = err.message;
  }
}

// Filtre par coiffeur : utile seulement au super admin, qui voit tout le monde.
function renderFilter() {
  $('barberFilter').hidden = user.role !== 'super';
  const names = ['Tous', ...new Set(bookings.map((b) => b.barber))];
  if (!names.includes(filter)) filter = 'Tous';
  const container = $('barberFilter');
  container.replaceChildren();
  for (const name of names) {
    const label = el('label', 'chip');
    const radio = input('radio', '', { name: 'filter', checked: name === filter });
    radio.addEventListener('change', () => { filter = name; renderBookings(); });
    const span = el('span');
    span.append(el('strong', '', name));
    label.append(radio, span);
    container.append(label);
  }
}

function renderBookings() {
  renderFilter();
  const visible = bookings.filter((b) => filter === 'Tous' || b.barber === filter);
  const count = visible.filter((b) => b.kind === 'booking').length;
  const mine = user.role === 'super' ? '' : ' pour vous';
  $('countText').textContent = count ? `${count} rendez-vous${mine}` : `Aucun rendez-vous à venir${mine}.`;

  // Regroupe les rendez-vous par jour
  const byDay = new Map();
  for (const b of visible) {
    if (!byDay.has(b.day)) byDay.set(b.day, []);
    byDay.get(b.day).push(b);
  }

  const list = $('bookingList');
  list.replaceChildren();
  for (const [day, items] of byDay) {
    const section = el('section', 'admin-day');
    const ul = el('ul', 'admin-list');
    for (const b of items) {
      if (b.kind === 'block') {
        ul.append(blockItem(b));
        continue;
      }
      const li = el('li', 'admin-item');
      const info = el('div', 'admin-info');
      info.append(el('strong', '', b.name), el('span', 'badge', b.barber), el('small', '', `${b.services} · ${b.price} €`));

      const contact = el('small');
      const tel = el('a', '', b.phone);
      tel.href = `tel:${b.phone}`;
      contact.append(tel, ' · ');
      if (b.email) {
        const mail = el('a', '', b.email);
        mail.href = `mailto:${b.email}`;
        contact.append(mail);
      } else {
        contact.append('pas d\'e-mail');
      }
      info.append(contact);
      if (b.comment) info.append(el('p', 'admin-comment', `« ${b.comment} »`));

      const actions = el('div', 'admin-actions');
      actions.append(
        button('Déplacer', 'btn btn-ghost btn-small', () => openMove(b)),
        button('Annuler', 'btn btn-danger btn-small', () => cancelBooking(b)),
      );
      li.append(el('div', 'admin-time', `${b.time} – ${b.endTime}`), info, actions);
      ul.append(li);
    }
    section.append(el('h3', '', formatDay(day)), ul);
    list.append(section);
  }
}

// Ligne d'un créneau bloqué dans la liste, avec un bouton pour le débloquer.
function blockItem(b) {
  const li = el('li', 'admin-item admin-block');
  const info = el('div', 'admin-info');
  info.append(el('strong', '', 'Indisponible'), el('span', 'badge', b.barber));
  if (b.comment) info.append(el('small', '', b.comment));
  li.append(
    el('div', 'admin-time', `${b.time} – ${b.endTime}`),
    info,
    button('Débloquer', 'btn btn-ghost btn-small', () => unblock(b)),
  );
  return li;
}

async function unblock(b) {
  if (!confirm(`Débloquer ${b.time} – ${b.endTime} le ${formatDay(b.day)} pour ${b.barber} ?`)) return;
  try {
    await api(`/api/admin/blocks/${b.id}`, { method: 'DELETE' });
    loadBookings();
  } catch (err) {
    if (user) alert(err.message);
  }
}

async function cancelBooking(b) {
  const notice = b.email ? '\nLe client sera prévenu par e-mail.' : '';
  if (!confirm(`Annuler le rendez-vous de ${b.name} (${formatDay(b.day)} à ${b.time}) ?${notice}`)) return;
  try {
    await api(`/api/admin/bookings/${b.id}`, { method: 'DELETE' });
    bookings = bookings.filter((x) => x.id !== b.id);
    renderBookings();
  } catch (err) {
    if (user) alert(err.message);
  }
}

// ---------- Déplacer un rendez-vous ----------
// Un membre de l'équipe choisit la date et l'heure ; le super admin peut aussi changer de coiffeur.

let moving = null; // rendez-vous en cours de déplacement
let moveRequest = 0;

async function openMove(b) {
  try {
    catalog = await (await fetch('/api/config')).json();
  } catch {
    alert('Pas de connexion internet. Réessayez dans un instant.');
    return;
  }
  moving = b;
  $('moveError').textContent = '';
  $('moveCurrent').textContent = `${b.name}, ${formatDay(b.day)} à ${b.time.replace(':', 'h')} avec ${b.barber}. ${b.services}.`;
  $('moveNotice').textContent = b.email
    ? 'Le client recevra un e-mail avec la nouvelle heure.'
    : 'Pas d\'e-mail pour ce client : dites-lui la nouvelle heure au téléphone.';
  $('moveBarberField').hidden = user.role !== 'super';
  $('moveBarber').replaceChildren(...catalog.barbers.map((x) => new Option(x.name, x.id, false, x.id === b.barberId)));
  const max = new Date();
  max.setDate(max.getDate() + catalog.salon.adminDaysAhead - 1);
  $('moveDay').min = isoDate(new Date());
  $('moveDay').max = isoDate(max);
  $('moveDay').value = b.day;
  $('moveDialog').showModal();
  loadMoveSlots();
}

async function loadMoveSlots() {
  const requestId = ++moveRequest;
  const select = $('moveTime');
  select.replaceChildren(new Option('Chargement…', ''));
  $('moveSubmit').disabled = true;
  const params = new URLSearchParams({ day: $('moveDay').value, barber: $('moveBarber').value });
  try {
    const { slots } = await api(`/api/admin/bookings/${moving.id}/slots?${params}`);
    if (requestId !== moveRequest) return;
    // Aucune heure choisie d'avance : un appui trop rapide ne déplace pas le rendez-vous par erreur.
    select.replaceChildren(new Option(slots.length ? 'Choisissez une heure' : 'Aucun créneau libre ce jour-là', ''));
    for (const time of slots) select.append(new Option(time.replace(':', 'h'), time));
    $('moveSubmit').disabled = !slots.length;
  } catch (err) {
    if (requestId === moveRequest) select.replaceChildren(new Option(err.message, ''));
  }
}

['moveBarber', 'moveDay'].forEach((id) => $(id).addEventListener('change', () => {
  $('moveError').textContent = '';
  loadMoveSlots();
}));
$('moveCancel').addEventListener('click', () => $('moveDialog').close());

$('moveForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('moveError').textContent = '';
  if (!$('moveTime').value) return ($('moveError').textContent = 'Choisissez une heure.');
  $('moveSubmit').disabled = true; // un double appui ne doit pas envoyer deux demandes
  try {
    await api(`/api/admin/bookings/${moving.id}`, {
      method: 'PUT',
      body: { barber: $('moveBarber').value, day: $('moveDay').value, time: $('moveTime').value },
    });
    $('moveDialog').close();
    loadBookings();
  } catch (err) {
    $('moveError').textContent = err.message;
    if (user) loadMoveSlots(); // si le créneau a été pris entre-temps
  }
});

// ---------- Ajout d'un rendez-vous par le salon ----------
// Un membre de l'équipe ajoute pour lui-même ; le super admin choisit le coiffeur.

let catalog = null; // prestations et équipe, chargées depuis /api/config
let nbRequest = 0;

function isoDate(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

async function openNewBooking() {
  $('nbError').textContent = '';
  try {
    catalog = await (await fetch('/api/config')).json();
  } catch {
    $('nbError').textContent = 'Impossible de charger les prestations.';
  }
  if (!catalog) return;

  $('nbBarberField').hidden = user.role !== 'super';
  const barberSelect = $('nbBarber');
  barberSelect.replaceChildren();
  if (user.role === 'super') {
    for (const b of catalog.barbers) barberSelect.append(new Option(b.name, b.id));
  }

  const services = $('nbServices');
  services.replaceChildren();
  for (const s of catalog.services) {
    const label = el('label', 'chip');
    const box = input('checkbox', s.id, { name: 'nbService' });
    const span = el('span');
    span.append(el('strong', '', s.name), el('small', '', `${s.price} € · ${s.duration} min`));
    label.append(box, span);
    services.append(label);
  }

  const today = new Date();
  const max = new Date();
  max.setDate(max.getDate() + catalog.salon.adminDaysAhead - 1);
  $('nbDay').min = isoDate(today);
  $('nbDay').max = isoDate(max);
  if (!$('nbDay').value) $('nbDay').value = isoDate(today);

  $('newBookingForm').hidden = false;
  $('newBookingBtn').hidden = true;
  loadAdminSlots();
}

function closeNewBooking() {
  $('newBookingForm').reset();
  $('newBookingForm').hidden = true;
  $('newBookingBtn').hidden = false;
}

function chosenServices() {
  return [...document.querySelectorAll('input[name="nbService"]:checked')].map((i) => i.value);
}

async function loadAdminSlots() {
  const select = $('nbTime');
  select.replaceChildren();
  const ids = chosenServices();
  const chosen = catalog.services.filter((s) => ids.includes(s.id));
  $('nbSummary').textContent = chosen.length
    ? `${chosen.reduce((t, s) => t + s.duration, 0)} min · ${chosen.reduce((t, s) => t + s.price, 0)} €`
    : '';
  if (!ids.length) {
    select.append(new Option('Choisissez une prestation', ''));
    return;
  }

  const requestId = ++nbRequest;
  const params = new URLSearchParams({ day: $('nbDay').value, services: ids.join(','), barber: $('nbBarber').value || 'any' });
  try {
    const data = await api(`/api/admin/slots?${params}`);
    if (requestId !== nbRequest) return;
    if (!data.slots.length) select.append(new Option('Aucun créneau libre ce jour-là', ''));
    for (const time of data.slots) select.append(new Option(time.replace(':', 'h'), time));
  } catch (err) {
    if (requestId === nbRequest) select.append(new Option(err.message, ''));
  }
}

$('newBookingBtn').addEventListener('click', () => {
  closeNewBlock();
  openNewBooking();
});
$('nbCancel').addEventListener('click', closeNewBooking);
['nbBarber', 'nbDay'].forEach((id) => $(id).addEventListener('change', loadAdminSlots));
$('nbServices').addEventListener('change', loadAdminSlots);

$('newBookingForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('nbError').textContent = '';
  if (!chosenServices().length) return ($('nbError').textContent = 'Choisissez au moins une prestation.');
  if (!$('nbTime').value) return ($('nbError').textContent = 'Choisissez une heure.');
  try {
    await api('/api/admin/bookings', {
      method: 'POST',
      body: {
        barber: $('nbBarber').value,
        day: $('nbDay').value,
        time: $('nbTime').value,
        services: chosenServices(),
        name: $('nbName').value,
        phone: $('nbPhone').value,
        email: $('nbEmail').value,
        comment: $('nbComment').value,
      },
    });
    closeNewBooking();
    loadBookings();
  } catch (err) {
    $('nbError').textContent = err.message;
    loadAdminSlots(); // si le créneau a été pris entre-temps
  }
});

// ---------- Bloquer un créneau ----------

function timeOptions(select, from, to, selected) {
  select.replaceChildren();
  for (let m = from; m <= to; m += catalog.salon.slotStep) {
    const value = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    select.append(new Option(value.replace(':', 'h'), value, false, value === selected));
  }
}

async function openNewBlock() {
  $('blError').textContent = '';
  try {
    catalog = await (await fetch('/api/config')).json();
  } catch {
    $('blError').textContent = 'Chargement impossible.';
    return;
  }
  const { openingMinutes, closingMinutes, slotStep, adminDaysAhead } = catalog.salon;
  $('blBarberField').hidden = user.role !== 'super';
  $('blBarber').replaceChildren();
  if (user.role === 'super') {
    for (const b of catalog.barbers) $('blBarber').append(new Option(b.name, b.id));
  }
  timeOptions($('blStart'), openingMinutes, closingMinutes - slotStep, '12:00');
  timeOptions($('blEnd'), openingMinutes + slotStep, closingMinutes, '14:00');
  const max = new Date();
  max.setDate(max.getDate() + adminDaysAhead - 1);
  $('blDay').min = isoDate(new Date());
  $('blDay').max = isoDate(max);
  if (!$('blDay').value) $('blDay').value = isoDate(new Date());

  closeNewBooking();
  $('newBlockForm').hidden = false;
  $('newBlockBtn').hidden = true;
}

function closeNewBlock() {
  $('newBlockForm').reset();
  $('newBlockForm').hidden = true;
  $('newBlockBtn').hidden = false;
  $('blStart').disabled = false;
  $('blEnd').disabled = false;
}

$('newBlockBtn').addEventListener('click', openNewBlock);
$('blCancel').addEventListener('click', closeNewBlock);
$('blAllDay').addEventListener('change', () => {
  $('blStart').disabled = $('blAllDay').checked;
  $('blEnd').disabled = $('blAllDay').checked;
});

$('newBlockForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('blError').textContent = '';
  const allDay = $('blAllDay').checked;
  const first = $('blStart').options[0].value;
  const last = $('blEnd').options[$('blEnd').options.length - 1].value;
  try {
    await api('/api/admin/blocks', {
      method: 'POST',
      body: {
        barber: $('blBarber').value,
        day: $('blDay').value,
        start: allDay ? first : $('blStart').value,
        end: allDay ? last : $('blEnd').value,
        reason: $('blReason').value,
      },
    });
    closeNewBlock();
    loadBookings();
  } catch (err) {
    $('blError').textContent = err.message;
  }
});

// ---------- Prestations (super admin) ----------

async function loadServices() {
  $('serviceError').textContent = '';
  try {
    const { services } = await (await fetch('/api/config')).json();
    const list = $('serviceList');
    list.replaceChildren();
    for (const s of services) {
      const row = el('div', 'edit-row');
      const name = input('text', s.name, { maxLength: 40 });
      const price = input('number', s.price, { min: 0, max: 500, step: 1 });
      const duration = input('number', s.duration, { min: 5, max: 240, step: 5 });
      const actions = el('div', 'row-actions');
      actions.append(
        button('Enregistrer', 'btn btn-small', () => saveService(s.id, name.value, price.value, duration.value)),
        button('Supprimer', 'btn btn-danger', () => deleteService(s)),
      );
      row.append(labeled('Nom', name), labeled('Prix (€)', price), labeled('Durée (min)', duration), actions);
      list.append(row);
    }
  } catch {
    $('serviceError').textContent = 'Impossible de charger les prestations.';
  }
}

async function saveService(id, name, price, duration) {
  $('serviceError').textContent = '';
  try {
    await api(`/api/admin/services/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: { name, price: Number(price), duration: Number(duration) },
    });
    loadServices();
  } catch (err) {
    $('serviceError').textContent = err.message;
  }
}

async function deleteService(s) {
  if (!confirm(`Supprimer la prestation « ${s.name} » ? Elle ne sera plus proposée aux clients.`)) return;
  try {
    await api(`/api/admin/services/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
    loadServices();
  } catch (err) {
    $('serviceError').textContent = err.message;
  }
}

$('addServiceForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('serviceError').textContent = '';
  const form = event.target;
  try {
    await api('/api/admin/services', {
      method: 'POST',
      body: { name: form.elements.namedItem('name').value, price: Number(form.elements.namedItem('price').value), duration: Number(form.elements.namedItem('duration').value) },
    });
    form.reset();
    loadServices();
  } catch (err) {
    $('serviceError').textContent = err.message;
  }
});

// ---------- Équipe (super admin) ----------

async function loadTeam() {
  $('teamError').textContent = '';
  try {
    const barbers = await api('/api/admin/barbers');
    const list = $('teamList');
    list.replaceChildren();
    for (const b of barbers) {
      const row = el('div', 'edit-row team-row');
      const title = el('div', 'member-name');
      title.append(photoBlock(b), el('strong', '', b.name));
      if (!b.hasPassword) title.append(el('span', 'badge badge-warn', 'pas de mot de passe'));
      const description = input('text', b.description, { maxLength: 80 });
      const password = input('password', '', {
        placeholder: b.hasPassword ? 'Laisser vide pour ne pas changer' : 'À définir pour activer le compte',
        autocomplete: 'new-password',
        minLength: 6,
      });
      const actions = el('div', 'row-actions');
      actions.append(
        button('Enregistrer', 'btn btn-small', () => saveBarber(b, description.value, password.value)),
        button('Supprimer', 'btn btn-danger', () => deleteBarber(b)),
      );
      row.append(title, labeled('Description', description), labeled('Nouveau mot de passe', password), actions);
      list.append(row);
    }
  } catch (err) {
    $('teamError').textContent = err.message;
  }
}

// Vignette de la photo, avec les boutons pour l'ajouter, la changer ou la retirer.
function photoBlock(b) {
  const block = el('div', 'photo-block');
  const thumb = el('div', 'photo-thumb');
  const img = el('img');
  img.src = b.photo || '/img/logo-112.png'; // sans photo : le logo du salon
  img.alt = b.photo ? `Photo de ${b.name}` : 'Logo du salon';
  thumb.append(img);

  const file = input('file', '', { accept: 'image/*', hidden: true });
  file.addEventListener('change', () => file.files[0] && uploadPhoto(b, file.files[0]));
  const actions = el('div', 'photo-actions');
  actions.append(button(b.photo ? 'Changer la photo' : 'Ajouter une photo', 'link-btn', () => file.click()));
  if (b.photo) actions.append(button('Retirer', 'link-btn link-danger', () => removePhoto(b)));
  block.append(thumb, actions, file);
  return block;
}

// Recadre la photo en carré au centre et la réduit à 400 × 400 px en JPEG, pour qu'elle reste légère.
function resizePhoto(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const size = Math.min(img.naturalWidth, img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 400;
      canvas.getContext('2d').drawImage(
        img,
        (img.naturalWidth - size) / 2, (img.naturalHeight - size) / 2, size, size,
        0, 0, 400, 400,
      );
      URL.revokeObjectURL(img.src);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => reject(new Error('Ce fichier n\'est pas une image lisible.'));
    img.src = URL.createObjectURL(file);
  });
}

async function uploadPhoto(b, file) {
  $('teamError').textContent = '';
  try {
    const image = await resizePhoto(file);
    await api(`/api/admin/barbers/${encodeURIComponent(b.id)}/photo`, { method: 'PUT', body: { image } });
    loadTeam();
  } catch (err) {
    $('teamError').textContent = err.message;
  }
}

async function removePhoto(b) {
  if (!confirm(`Retirer la photo de ${b.name} ? Le logo du salon la remplacera.`)) return;
  try {
    await api(`/api/admin/barbers/${encodeURIComponent(b.id)}/photo`, { method: 'DELETE' });
    loadTeam();
  } catch (err) {
    $('teamError').textContent = err.message;
  }
}

async function saveBarber(b, description, password) {
  $('teamError').textContent = '';
  try {
    await api(`/api/admin/barbers/${encodeURIComponent(b.id)}`, {
      method: 'PUT',
      body: password ? { description, password } : { description },
    });
    loadTeam();
  } catch (err) {
    $('teamError').textContent = err.message;
  }
}

async function deleteBarber(b) {
  if (!confirm(`Supprimer ${b.name} de l'équipe ? Son compte sera supprimé et il ne sera plus proposé aux clients.`)) return;
  try {
    await api(`/api/admin/barbers/${encodeURIComponent(b.id)}`, { method: 'DELETE' });
    loadTeam();
  } catch (err) {
    $('teamError').textContent = err.message;
  }
}

$('addBarberForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('teamError').textContent = '';
  const form = event.target;
  try {
    await api('/api/admin/barbers', {
      method: 'POST',
      body: { name: form.elements.namedItem('name').value, description: form.elements.namedItem('description').value, password: form.elements.namedItem('password').value },
    });
    form.reset();
    loadTeam();
  } catch (err) {
    $('teamError').textContent = err.message;
  }
});

// ---------- Données clients : demandes d'effacement (super admin) ----------

function resetClientData() {
  $('dataForm').reset();
  $('dataError').textContent = '';
  $('dataResult').replaceChildren();
}

$('dataForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('dataError').textContent = '';
  $('dataResult').replaceChildren();
  // La recherche affichée et l'effacement portent toujours sur les mêmes coordonnées.
  const client = { email: $('dataEmail').value, phone: $('dataPhone').value };
  try {
    const found = await api('/api/admin/client-data/search', { method: 'POST', body: client });
    const ul = el('ul', 'admin-list');
    for (const b of found) {
      const li = el('li', 'admin-item');
      const info = el('div', 'admin-info');
      info.append(el('strong', '', b.name), el('small', '', b.services), el('small', '', [b.phone, b.email].filter(Boolean).join(' · ')));
      if (b.comment) info.append(el('p', 'admin-comment', `« ${b.comment} »`));
      li.append(el('div', 'admin-time', `${b.day.split('-').reverse().join('/')} ${b.time}`), info);
      ul.append(li);
    }
    const message = found.length
      ? `${found.length} rendez-vous trouvé(s). Vérifiez qu'ils sont tous à cette personne.`
      : 'Aucun rendez-vous trouvé. Vous pouvez quand même effacer les e-mails déjà envoyés à cette adresse.';
    $('dataResult').append(el('p', '', message), ul);
    if (found.length || client.email.trim()) {
      $('dataResult').append(button('Tout effacer', 'btn btn-danger', () => eraseClient(client, found.length)));
    }
  } catch (err) {
    $('dataError').textContent = err.message;
  }
});

async function eraseClient(client, count) {
  if (!confirm(`Effacer définitivement ${count} rendez-vous et l'historique des e-mails ? `
    + 'Les rendez-vous à venir seront supprimés aussi, sans e-mail au client.')) return;
  try {
    const { deleted, mailErased } = await api('/api/admin/client-data/erase', { method: 'POST', body: client });
    $('dataForm').reset();
    $('dataResult').replaceChildren(el('p', '', `${deleted} rendez-vous effacé(s). ${mailErased
      ? 'Il ne reste rien dans le site ni dans l\'historique des e-mails. Confirmez-le au client.'
      : 'L\'historique des e-mails chez Brevo n\'a pas pu être effacé. Le site réessaiera tout seul. Vérifiez dans Brevo avant de confirmer au client.'}`));
  } catch (err) {
    $('dataError').textContent = err.message;
  }
}

// ---------- Démarrage ----------

// Rafraîchit les rendez-vous chaque minute quand l'onglet Rendez-vous est affiché.
setInterval(() => {
  if (user && !$('bookingsPanel').hidden) loadBookings();
}, 60_000);

// Et dès qu'on revient dans l'application, ou qu'une notification arrive.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && user && !$('bookingsPanel').hidden) loadBookings();
});
navigator.serviceWorker?.addEventListener('message', (event) => {
  if (!user) return;
  if (event.data === 'show-bookings') showTab('bookings');
  else if (!$('bookingsPanel').hidden) loadBookings();
});

// Dans l'application installée, on propose d'office de rester connecté.
$('remember').checked = salonApp.isInstalled();
if (token) start();
else $('loginForm').hidden = false;
