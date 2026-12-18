// Page admin : liste des rendez-vous à venir, filtre par coiffeur, annulation.
// Le mot de passe est gardé pour la session de l'onglet uniquement (sessionStorage).

const $ = (id) => document.getElementById(id);

let password = sessionStorage.getItem('adminPassword') || '';
let bookings = [];
let filter = 'Tous';

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'x-admin-password': password },
  });
  const data = await res.json();
  if (!res.ok) {
    const error = new Error(data.error);
    error.status = res.status;
    throw error;
  }
  return data;
}

function formatDay(day) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long',
  });
}

function showLogin(message = '') {
  sessionStorage.removeItem('adminPassword');
  password = '';
  $('loginError').textContent = message;
  $('loginForm').hidden = false;
  $('dashboard').hidden = true;
  $('logoutBtn').hidden = true;
}

async function loadBookings() {
  try {
    bookings = await api('/api/admin/bookings');
    $('loginForm').hidden = true;
    $('dashboard').hidden = false;
    $('logoutBtn').hidden = false;
    render();
  } catch (err) {
    showLogin(err.status === 401 ? 'Mot de passe incorrect.' : err.message);
  }
}

function renderFilter() {
  const names = ['Tous', ...new Set(['Atmane', 'Bilel', ...bookings.map((b) => b.barber)])];
  const container = $('barberFilter');
  container.replaceChildren();
  for (const name of names) {
    const label = document.createElement('label');
    label.className = 'chip';
    label.innerHTML = '<input type="radio" name="filter"><span><strong></strong></span>';
    const input = label.querySelector('input');
    input.checked = name === filter;
    input.addEventListener('change', () => { filter = name; render(); });
    label.querySelector('strong').textContent = name;
    container.append(label);
  }
}

function render() {
  renderFilter();
  const visible = bookings.filter((b) => filter === 'Tous' || b.barber === filter);
  $('countText').textContent = visible.length
    ? `${visible.length} rendez-vous`
    : 'Aucun rendez-vous à venir.';

  // Regroupe les rendez-vous par jour
  const byDay = new Map();
  for (const b of visible) {
    if (!byDay.has(b.day)) byDay.set(b.day, []);
    byDay.get(b.day).push(b);
  }

  const list = $('bookingList');
  list.replaceChildren();
  for (const [day, items] of byDay) {
    const section = document.createElement('section');
    section.className = 'admin-day';
    const title = document.createElement('h3');
    title.textContent = formatDay(day);
    const ul = document.createElement('ul');
    ul.className = 'admin-list';

    for (const b of items) {
      const li = document.createElement('li');
      li.className = 'admin-item';
      li.innerHTML = `
        <div class="admin-time"></div>
        <div class="admin-info">
          <strong class="who"></strong><span class="badge"></span>
          <small class="what"></small>
          <small><a class="tel"></a> · <a class="mail"></a></small>
          <p class="admin-comment" hidden></p>
        </div>
        <button type="button" class="btn btn-danger">Annuler</button>`;
      li.querySelector('.admin-time').textContent = `${b.time} – ${b.endTime}`;
      li.querySelector('.who').textContent = b.name;
      li.querySelector('.badge').textContent = b.barber;
      li.querySelector('.what').textContent = `${b.services} · ${b.price} €`;
      const tel = li.querySelector('.tel');
      tel.textContent = b.phone;
      tel.href = `tel:${b.phone}`;
      const mail = li.querySelector('.mail');
      mail.textContent = b.email || 'pas d\'e-mail';
      if (b.email) mail.href = `mailto:${b.email}`;
      if (b.comment) {
        const comment = li.querySelector('.admin-comment');
        comment.textContent = `« ${b.comment} »`;
        comment.hidden = false;
      }
      li.querySelector('button').addEventListener('click', () => cancelBooking(b));
      ul.append(li);
    }
    section.append(title, ul);
    list.append(section);
  }
}

async function cancelBooking(b) {
  if (!confirm(`Annuler le rendez-vous de ${b.name} (${formatDay(b.day)} à ${b.time}) ?`)) return;
  try {
    await api(`/api/admin/bookings/${b.id}`, { method: 'DELETE' });
    bookings = bookings.filter((x) => x.id !== b.id);
    render();
  } catch (err) {
    if (err.status === 401) return showLogin('Session expirée, reconnectez-vous.');
    alert(err.message);
  }
}

$('loginForm').addEventListener('submit', (event) => {
  event.preventDefault();
  password = $('password').value;
  sessionStorage.setItem('adminPassword', password);
  $('password').value = '';
  loadBookings();
});

$('logoutBtn').addEventListener('click', () => showLogin());

// Rafraîchit la liste chaque minute pour voir les nouvelles réservations.
setInterval(() => { if (password) loadBookings(); }, 60_000);

if (password) loadBookings();
