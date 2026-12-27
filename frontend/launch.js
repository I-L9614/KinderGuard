// KinderGuard launch screen for the Android app.
//
// The app's native launch screen shows the KinderGuard logo centred on #10231f
// until the page paints. This puts a pixel-identical copy of that logo on the
// page itself, so the hand-off between the two is invisible, plays the green
// dot's single loop once, and then keeps that one logo on screen until the
// first real screen is ready (main.js calls window.kgLaunchRelease).
//
// Runs only inside the Android shell (the shell puts ?shell=android&shellv=N in
// its start URL), so the website and the desktop app are untouched.
(() => {
  const params = new URLSearchParams(location.search);
  const shellVersion = params.get('shell') === 'android' ? Number(params.get('shellv') || 0) : 0;
  if (!(shellVersion >= 2)) return;

  const root = document.documentElement;
  root.classList.add('kg-launching');

  // The dot's loop plus its landing pop last 0.82s (delays in style.css). The
  // logo leaves only once that finished AND the first screen rendered, so the
  // animation is never cut and the app never waits longer than it must.
  let animationDone = false;
  let appReady = false;
  let released = false;

  const release = () => {
    if (released || !animationDone || !appReady) return;
    released = true;
    const splash = document.getElementById('kg-launch');
    if (!splash) { root.classList.remove('kg-launching'); return; }
    splash.classList.add('kg-launch--out');
    setTimeout(() => { splash.remove(); root.classList.remove('kg-launching'); }, 320);
  };

  const animationFinished = () => { animationDone = true; release(); };

  const watchAnimation = () => {
    const dot = document.querySelector('.kg-launch__dot');
    if (dot) dot.addEventListener('animationend', animationFinished, { once: true });
    // No animation (reduced motion) or an event that never arrives: the logo is
    // already sitting where the loop ends, so let it go.
    setTimeout(animationFinished, 1300);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchAnimation, { once: true });
  else watchAnimation();

  window.kgLaunchRelease = () => { appReady = true; release(); };
  // Safety net: a stalled load must never leave the logo covering the app.
  setTimeout(() => { animationDone = true; appReady = true; release(); }, 8000);
})();
