// Applies the saved light/dark choice before the page is drawn, so there is no flash.
// No saved choice: follow the phone or computer's own setting.
(function () {
  var KEY = 'wb-theme';
  var sys = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function apply(t) {
    var mode = t || (sys && sys.matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', mode);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', mode === 'dark' ? '#1b1814' : '#ffffff');
    return mode;
  }
  apply(saved());
  if (sys && sys.addEventListener) sys.addEventListener('change', function () { if (!saved()) apply(null); });
  window.wbTheme = {
    get: function () { return document.documentElement.getAttribute('data-theme'); },
    toggle: function () {
      var next = this.get() === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch (e) { /* private mode: still switch for this visit */ }
      var root = document.documentElement;
      root.classList.add('theming');
      setTimeout(function () { root.classList.remove('theming'); }, 400);
      return apply(next);
    },
  };
})();
