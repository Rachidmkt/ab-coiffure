// Site public : affichage des tarifs et formulaire de réservation.

const $ = (id) => document.getElementById(id);

const form = $('bookingForm');
const formError = $('formError');
const slotHint = $('slotHint');
const submitBtn = $('submitBtn');

let config = null;
let slotRequest = 0; // évite d'afficher une ancienne réponse si l'utilisateur clique vite

// ---------- Petits utilitaires ----------

function formatDay(day, options) {
  // midi UTC : la date reste la même quel que soit le fuseau du visiteur
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', ...options });
}

function formatDuration(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

// Crée une "pastille" cliquable : <label class="chip"><input><span>…</span></label>
function chip({ type, name, value, title, subtitle, checked }) {
  const label = document.createElement('label');
  label.className = 'chip';
  const input = document.createElement('input');
  input.type = type;
  input.name = name;
  input.value = value;
  input.defaultChecked = Boolean(checked); // repris par form.reset()
  const span = document.createElement('span');
  const strong = document.createElement('strong');
  strong.textContent = title;
  span.append(strong);
  if (subtitle) {
    const small = document.createElement('small');
    small.textContent = subtitle;
    span.append(small);
  }
  label.append(input, span);
  return label;
}

function selectedServices() {
  return [...form.querySelectorAll('input[name="service"]:checked')].map((i) => i.value);
}

function selectedValue(name) {
  return form.querySelector(`input[name="${name}"]:checked`)?.value || null;
}

// ---------- Affichage initial ----------

// Minutes écoulées depuis minuit, à l'heure du salon.
function salonMinutes() {
  const parts = new Intl.DateTimeFormat('fr-FR', {
    timeZone: config.salon.timeZone, hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return get('hour') * 60 + get('minute');
}

function formatHour(minutes) {
  const m = minutes % 60;
  return `${Math.floor(minutes / 60)}h${m ? String(m).padStart(2, '0') : ''}`;
}

function renderOpenStatus() {
  const { openingMinutes, closingMinutes } = config.salon;
  const now = salonMinutes();
  const open = now >= openingMinutes && now < closingMinutes;
  const status = $('openStatus');
  status.textContent = open ? `Ouvert, jusqu'à ${formatHour(closingMinutes)}` : `Fermé, ouvre à ${formatHour(openingMinutes)}`;
  status.classList.toggle('is-open', open);
  status.hidden = false;
}

// Prix de la vitrine : chaque rond est un bouton qui coche la prestation dans le formulaire.
function renderWindow() {
  for (const s of config.services) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'vinyl';
    button.dataset.service = s.id;
    button.setAttribute('aria-pressed', 'false');
    button.innerHTML = `
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="48" class="vinyl-disc"/>
        <path d="M12.5 20A48 48 0 1 0 87.5 20A44.5 44.5 0 1 1 12.5 20Z" class="vinyl-crescent"/>
      </svg>
      <span class="vinyl-name"></span>
      <span class="vinyl-price"></span>`;
    button.querySelector('.vinyl-name').textContent = s.name;
    button.querySelector('.vinyl-price').textContent = `${s.price} €`;
    button.addEventListener('click', () => {
      startNewBooking(); // si une confirmation est encore affichée
      const input = [...form.querySelectorAll('input[name="service"]')].find((i) => i.value === s.id);
      input.checked = !input.checked;
      loadSlots();
    });
    $('windowPrices').append(button);
  }
}

// Membre de l'équipe : sa photo, ou à défaut l'initiale de son prénom.
function renderTeam() {
  for (const b of config.barbers) {
    const card = document.createElement('article');
    card.className = 'member';
    card.innerHTML = '<div><h3></h3><p></p><a href="#reserver" class="member-link"></a></div>';
    let portrait;
    if (b.photo) {
      portrait = document.createElement('img');
      portrait.src = b.photo;
      portrait.alt = `Photo de ${b.name}`;
      portrait.loading = 'lazy';
    } else {
      portrait = document.createElement('span');
      portrait.textContent = b.name.charAt(0).toUpperCase();
      portrait.setAttribute('aria-hidden', 'true');
    }
    portrait.className = 'portrait';
    card.prepend(portrait);
    card.querySelector('h3').textContent = b.name;
    card.querySelector('p').textContent = b.description;
    const link = card.querySelector('a');
    link.textContent = `Réserver avec ${b.name}`;
    link.addEventListener('click', () => {
      startNewBooking();
      const input = [...form.querySelectorAll('input[name="barber"]')].find((i) => i.value === b.id);
      input.checked = true;
      loadSlots();
    });
    $('teamList').append(card);
  }
}

function renderForm() {
  for (const s of config.services) {
    $('serviceChoices').append(chip({
      type: 'checkbox', name: 'service', value: s.id,
      title: s.name, subtitle: `${s.price} €, ${formatDuration(s.duration)}`,
    }));
  }

  // « Peu importe » n'a de sens que s'il y a plusieurs coiffeurs.
  const several = config.barbers.length !== 1;
  if (several) {
    $('barberChoices').append(chip({ type: 'radio', name: 'barber', value: 'any', title: 'Peu importe', subtitle: 'Le premier libre', checked: true }));
  }
  for (const b of config.barbers) {
    $('barberChoices').append(chip({ type: 'radio', name: 'barber', value: b.id, title: b.name, checked: !several }));
  }

  // Après la fermeture, on propose directement le lendemain.
  const firstDay = salonMinutes() >= config.salon.closingMinutes ? 1 : 0;
  config.days.forEach((day, i) => {
    const label = chip({
      type: 'radio', name: 'day', value: day,
      title: formatDay(day, { day: 'numeric' }), subtitle: formatDay(day, { month: 'short' }), checked: i === firstDay,
    });
    const weekday = document.createElement('small');
    weekday.textContent = i === 0 ? 'auj.' : formatDay(day, { weekday: 'short' });
    label.querySelector('span').prepend(weekday);
    label.querySelector('input').setAttribute('aria-label', formatDay(day, { weekday: 'long', day: 'numeric', month: 'long' }));
    $('dayChoices').append(label);
  });
}

// ---------- Créneaux et récapitulatif ----------

// Met à jour le ticket, le rebord de la vitrine et les ronds sélectionnés.
function updateSummary() {
  const ids = selectedServices();
  const chosen = config.services.filter((s) => ids.includes(s.id));
  const price = chosen.reduce((sum, s) => sum + s.price, 0);
  const duration = chosen.reduce((sum, s) => sum + s.duration, 0);

  for (const button of document.querySelectorAll('.vinyl')) {
    button.setAttribute('aria-pressed', String(ids.includes(button.dataset.service)));
  }

  $('sillText').textContent = chosen.length
    ? `${chosen.map((s) => s.name).join(' + ')}, ${formatDuration(duration)}, ${price} €`
    : 'Touchez vos prestations dans la vitrine.';
  $('sillBtn').textContent = chosen.length ? "Choisir l'heure" : 'Réserver';
  $('sillBtn').href = chosen.length ? '#etape-jour' : '#reserver';

  $('ticketLines').replaceChildren(...chosen.map((s) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    const amount = document.createElement('span');
    name.textContent = s.name;
    amount.textContent = `${s.price} €`;
    li.append(name, amount);
    return li;
  }));

  const time = selectedValue('time');
  const barber = config.barbers.find((b) => b.id === selectedValue('barber'));
  const day = formatDay(selectedValue('day'), { weekday: 'long', day: 'numeric', month: 'long' });
  $('ticketWhen').textContent = chosen.length
    ? `${day}${time ? ` à ${time.replace(':', 'h')}` : ', heure à choisir'}${barber ? `, avec ${barber.name}` : ''}`
    : 'Choisissez une prestation pour voir les heures libres.';
  $('ticketDuration').textContent = chosen.length ? `Environ ${formatDuration(duration)}` : 'Total';
  $('ticketPrice').textContent = `${price} €`;
}

// Range les heures par moment de la journée pour les retrouver plus vite.
function renderSlots(times) {
  const groups = [
    ['Matin', (h) => h < 12],
    ['Après-midi', (h) => h >= 12 && h < 17],
    ['Fin de journée', (h) => h >= 17],
  ];
  for (const [title, matches] of groups) {
    const inGroup = times.filter((t) => matches(Number(t.split(':')[0])));
    if (inGroup.length === 0) continue;
    const heading = document.createElement('p');
    heading.className = 'slot-title';
    heading.textContent = title;
    const row = document.createElement('div');
    row.className = 'slot-row';
    row.append(...inGroup.map((time) => chip({ type: 'radio', name: 'time', value: time, title: time.replace(':', 'h') })));
    $('slotChoices').append(heading, row);
  }
}

async function loadSlots() {
  const services = selectedServices();
  const slots = $('slotChoices');
  slots.replaceChildren();
  updateSummary();

  if (services.length === 0) {
    slotHint.textContent = "Choisissez d'abord une prestation.";
    return;
  }

  slotHint.textContent = 'Recherche des créneaux libres…';
  const requestId = ++slotRequest;
  const params = new URLSearchParams({
    day: selectedValue('day'),
    barber: selectedValue('barber'),
    services: services.join(','),
  });

  try {
    const res = await fetch(`/api/slots?${params}`);
    const data = await res.json();
    if (requestId !== slotRequest) return; // une requête plus récente est en cours
    if (!res.ok) throw new Error(data.error);

    renderSlots(data.slots);
    slotHint.textContent = data.slots.length
      ? ''
      : 'Plus aucun créneau libre ce jour-là. Essayez un autre jour ou un autre coiffeur.';
  } catch (err) {
    if (requestId === slotRequest) slotHint.textContent = err.message || 'Impossible de charger les créneaux.';
  }
}

// ---------- Envoi de la réservation ----------

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  formError.textContent = '';

  const booking = {
    services: selectedServices(),
    barber: selectedValue('barber'),
    day: selectedValue('day'),
    time: selectedValue('time'),
    name: $('name').value.trim(),
    phone: $('phone').value.trim(),
    email: $('email').value.trim(),
    comment: $('comment').value.trim(),
  };

  if (booking.services.length === 0) return (formError.textContent = 'Choisissez au moins une prestation.');
  if (!booking.time) return (formError.textContent = 'Choisissez une heure.');
  if (booking.name.length < 2) return (formError.textContent = 'Indiquez votre nom.');
  if (!booking.phone) return (formError.textContent = 'Indiquez votre numéro de téléphone.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(booking.email)) return (formError.textContent = 'Indiquez une adresse e-mail valide.');

  submitBtn.disabled = true;
  submitBtn.textContent = 'Envoi…';
  try {
    const res = await fetch('/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(booking),
    });
    const data = await res.json();
    if (!res.ok) {
      formError.textContent = data.error;
      if (res.status === 409) loadSlots(); // créneau pris entre-temps : on rafraîchit
      return;
    }

    const date = formatDay(data.day, { weekday: 'long', day: 'numeric', month: 'long' });
    $('confirmationText').textContent =
      `${data.name}, rendez-vous le ${date} à ${data.time.replace(':', 'h')} avec ${data.barber} ` +
      `pour : ${data.services} (${data.price} €).`;
    form.hidden = true;
    form.reset();
    updateSummary();
    $('confirmation').hidden = false;
    $('reserver').scrollIntoView();
  } catch {
    formError.textContent = 'Connexion impossible. Vérifiez votre réseau et réessayez.';
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Confirmer la réservation';
  }
});

// Revient au formulaire vide si la confirmation est affichée.
function startNewBooking() {
  if ($('confirmation').hidden) return;
  form.reset();
  $('confirmation').hidden = true;
  form.hidden = false;
  loadSlots();
}

$('newBooking').addEventListener('click', startNewBooking);

// Toute modification d'une prestation, du coiffeur ou du jour recharge les créneaux.
form.addEventListener('change', (event) => {
  if (['service', 'barber', 'day'].includes(event.target.name)) loadSlots();
  if (event.target.name === 'time') updateSummary();
});

// ---------- Démarrage ----------

fetch('/api/config')
  .then((res) => res.json())
  .then((data) => {
    config = data;
    renderOpenStatus();
    renderWindow();
    renderTeam();
    renderForm();
    loadSlots();
  })
  .catch(() => {
    $('sillText').textContent = 'Réservation en ligne indisponible. Appelez le 07 58 01 54 20.';
    formError.textContent = 'Le service de réservation est momentanément indisponible. Appelez le 07 58 01 54 20.';
  });
