// Bouton clair / sombre, partagé par le site et la page admin.
// Le choix est mémorisé dans le navigateur (localStorage).
// Accorde la barre du téléphone au thème, sur les pages qui ont une balise « theme-color ».
function showThemeColor() {
  const color = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
}
showThemeColor();

document.getElementById('themeToggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
  showThemeColor();
});
