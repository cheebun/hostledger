// Applies the saved theme before first paint (loaded blocking in <head>). Plain ES5, never throws.
// Keep the key and the allowed values in sync with src/stores/preferences.ts (enforced by preferences.test.ts).
(function () {
  var STORAGE_KEY = 'hostledger:prefs';
  var MODES = ['light', 'dark', 'system'];
  var ACCENTS = ['neutral', 'blue', 'green', 'orange', 'rose', 'violet'];
  var mode = 'system';
  var accent = 'neutral';
  try {
    // zustand persist format: {"state":{"mode":…,"accent":…},"version":0}
    var saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
    var state = saved && saved.state;
    if (state && MODES.indexOf(state.mode) >= 0) mode = state.mode;
    if (state && ACCENTS.indexOf(state.accent) >= 0) accent = state.accent;
  } catch (e) {
    // Unreadable storage or garbage: keep the defaults.
  }
  try {
    var root = document.documentElement;
    root.setAttribute('data-accent', accent);
    var dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) root.classList.add('dark');
    else root.classList.remove('dark');
  } catch (e) {
    // The app applies the theme again once it loads.
  }
})();
