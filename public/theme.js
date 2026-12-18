// Bouton clair / sombre, partagé par le site et la page admin.
// Le choix est mémorisé dans le navigateur (localStorage).
document.getElementById('themeToggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
});
