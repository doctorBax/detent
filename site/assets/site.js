(function () {
  var root = document.documentElement;
  var mq = window.matchMedia('(prefers-color-scheme: light)');

  function currentTheme() {
    var saved = root.getAttribute('data-theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return mq.matches ? 'light' : 'dark';
  }

  function updateButton(btn) {
    if (!btn) return;
    var next = currentTheme() === 'dark' ? 'light' : 'dark';
    btn.setAttribute('aria-label', btn.getAttribute(next === 'light' ? 'data-to-light' : 'data-to-dark') || '');
    btn.setAttribute('title', btn.getAttribute(next === 'light' ? 'data-to-light' : 'data-to-dark') || '');
  }

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var btn = document.querySelector('[data-theme-toggle]');
  if (btn) {
    btn.hidden = false;
    updateButton(btn);
    function applyTheme(next) {
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('dizo-theme', next); } catch (e) {}
      updateButton(btn);
    }
    btn.addEventListener('click', function () {
      var next = currentTheme() === 'dark' ? 'light' : 'dark';
      if (document.startViewTransition && !reduceMotion.matches) {
        document.startViewTransition(function () { applyTheme(next); });
      } else {
        applyTheme(next);
      }
    });
    if (mq.addEventListener) mq.addEventListener('change', function () { updateButton(btn); });
  }

  // Interactive orbs (footer + download): same idle/active cross-fade as the About screen in the app.
  Array.prototype.forEach.call(document.querySelectorAll('[data-orb-toggle]'), function (orb) {
    orb.addEventListener('click', function () {
      var active = orb.getAttribute('data-orb') !== 'active';
      orb.setAttribute('data-orb', active ? 'active' : 'idle');
      orb.setAttribute('aria-pressed', active ? 'true' : 'false');
      orb.setAttribute('aria-label', orb.getAttribute(active ? 'data-orb-on' : 'data-orb-off') || '');
    });
  });
})();
