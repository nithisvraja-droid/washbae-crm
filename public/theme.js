// Applies the saved light/dark choice before the page is drawn, so there is no flash.
// Dark is the default; a person who switches to light keeps light on that device.
(function () {
  var KEY = 'wb-theme';
  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function apply(t) {
    var mode = t === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', mode);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', mode === 'dark' ? '#1b1814' : '#ffffff');
    return mode;
  }
  apply(saved());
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
