// Plays the opening animation once per window load, then lifts it off the app (a click or key skips it).
// Skipped when the window opens on a given page (a notification's #suivi) or when the system asks for less motion.
const s = document.getElementById('splash');
if (s) {
  if (location.hash || matchMedia('(prefers-reduced-motion: reduce)').matches) s.remove();
  else {
    let gone = false;
    const leave = () => {
      if (gone) return;
      gone = true;
      clearTimeout(timer);
      removeEventListener('keydown', leave);
      s.classList.add('leave');
      s.addEventListener('animationend', (e) => { if (e.target === s) s.remove(); });
      setTimeout(() => s.remove(), 900); // in case animationend never fires
    };
    const timer = setTimeout(leave, 2850);
    s.addEventListener('click', leave);
    addEventListener('keydown', leave);
  }
}
