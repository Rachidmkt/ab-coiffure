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
  input.checked = Boolean(checked);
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

function renderPrices() {
  const list = $('priceList');
  for (const s of config.services) {
    const li = document.createElement('li');
    li.innerHTML = '<div class="name"></div><div class="price"></div><div class="duration"></div>';
    li.querySelector('.name').textContent = s.name;
    li.querySelector('.price').textContent = `${s.price} €`;
    li.querySelector('.duration').textContent = `Environ ${formatDuration(s.duration)}`;
    list.append(li);
  }
}

// Carte d'un membre de l'équipe : sa photo, ou à défaut un avatar dessiné avec l'initiale du prénom.
function renderTeam() {
  const list = $('teamList');
  for (const b of config.barbers) {
    const card = document.createElement('article');
    card.className = 'member';
    if (b.photo) {
      const img = document.createElement('img');
      img.className = 'avatar avatar-photo';
      img.src = b.photo;
      img.alt = `Photo de ${b.name}`;
      img.loading = 'lazy';
      card.append(img, document.createElement('h3'), document.createElement('p'));
      card.querySelector('h3').textContent = b.name;
      card.querySelector('p').textContent = b.description;
      list.append(card);
      continue;
    }
    card.innerHTML = `
      <svg viewBox="0 0 120 120" aria-hidden="true" class="avatar">
        <circle cx="60" cy="60" r="60" class="avatar-bg"/>
        <circle cx="60" cy="54" r="24" class="avatar-skin"/>
        <path d="M35 52 Q34 24 60 22 Q86 24 85 52 L80 44 Q60 32 40 44Z" class="avatar-hair"/>
        <path d="M22 120 Q24 86 60 84 Q96 86 98 120Z" class="avatar-shirt"/>
        <text x="60" y="112" text-anchor="middle" class="avatar-initial"></text>
      </svg>
      <h3></h3>
      <p></p>`;
    card.querySelector('.avatar-initial').textContent = b.name.charAt(0).toUpperCase();
    card.querySelector('h3').textContent = b.name;
    card.querySelector('p').textContent = b.description;
    list.append(card);
  }
}

function renderForm() {
  for (const s of config.services) {
    $('serviceChoices').append(chip({
      type: 'checkbox', name: 'service', value: s.id,
      title: s.name, subtitle: `${s.price} € · ${formatDuration(s.duration)}`,
    }));
  }

  $('barberChoices').append(chip({ type: 'radio', name: 'barber', value: 'any', title: 'Peu importe', subtitle: 'Le premier libre', checked: true }));
  for (const b of config.barbers) {
    $('barberChoices').append(chip({ type: 'radio', name: 'barber', value: b.id, title: b.name }));
  }

  config.days.forEach((day, i) => {
    const subtitle = i === 0 ? "Aujourd'hui" : i === 1 ? 'Demain' : formatDay(day, { weekday: 'short' });
    $('dayChoices').append(chip({
      type: 'radio', name: 'day', value: day,
      title: formatDay(day, { day: 'numeric', month: 'short' }), subtitle, checked: i === 0,
    }));
  });
}

// ---------- Créneaux et récapitulatif ----------

function updateSummary() {
  const ids = selectedServices();
  if (ids.length === 0) {
    $('summaryText').textContent = 'Aucune prestation choisie.';
    return;
  }
  const chosen = config.services.filter((s) => ids.includes(s.id));
  const price = chosen.reduce((sum, s) => sum + s.price, 0);
  const duration = chosen.reduce((sum, s) => sum + s.duration, 0);
  $('summaryText').textContent = `${chosen.map((s) => s.name).join(' + ')} · ${formatDuration(duration)} · ${price} €`;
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

    for (const time of data.slots) {
      slots.append(chip({ type: 'radio', name: 'time', value: time, title: time.replace(':', 'h') }));
    }
    slotHint.textContent = data.slots.length
      ? `Fin estimée : ${formatDuration(data.duration)} après l'heure choisie.`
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
    $('confirmation').hidden = false;
    $('reserver').scrollIntoView({ behavior: 'smooth' });
  } catch {
    formError.textContent = 'Connexion impossible. Vérifiez votre réseau et réessayez.';
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Confirmer la réservation';
  }
});

$('newBooking').addEventListener('click', () => {
  form.reset();
  form.querySelector('input[name="barber"][value="any"]').checked = true;
  form.querySelector('input[name="day"]').checked = true;
  $('confirmation').hidden = true;
  form.hidden = false;
  loadSlots();
});

// Toute modification d'une prestation, du coiffeur ou du jour recharge les créneaux.
form.addEventListener('change', (event) => {
  if (['service', 'barber', 'day'].includes(event.target.name)) loadSlots();
});

// ---------- Carte Google (seulement après un clic) ----------

// Fiche Google du salon (et non la simple adresse) : la carte affiche son nom, sa note et ses avis.
const MAP_URL = 'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d2784!2d4.8794725!3d45.7587538!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x47f4c15e2b08460f%3A0x511af7ba5764356!2sAB%20COIFFURE!5e0!3m2!1sfr!2sfr';

function toggleMap(visible) {
  $('map').querySelector('iframe')?.remove();
  if (visible) {
    const frame = document.createElement('iframe');
    frame.title = "Plan d'accès au salon A.B Coiffure";
    frame.referrerPolicy = 'no-referrer-when-downgrade';
    frame.src = MAP_URL;
    $('map').append(frame);
  }
  $('mapAsk').hidden = visible;
  $('hideMap').hidden = !visible;
  $(visible ? 'hideMap' : 'showMap').focus();
}

$('showMap').addEventListener('click', () => toggleMap(true));
$('hideMap').addEventListener('click', () => toggleMap(false));

// ---------- Démarrage ----------

fetch('/api/config')
  .then((res) => res.json())
  .then((data) => {
    config = data;
    renderPrices();
    renderTeam();
    renderForm();
    loadSlots();
  })
  .catch(() => {
    formError.textContent = 'Le service de réservation est momentanément indisponible. Appelez le 07 58 01 54 20.';
  });
