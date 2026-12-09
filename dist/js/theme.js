// Тема оформления: авто (как в системе) / светлая / тёмная.
// Подключается обычным скриптом в <head>, чтобы тема применилась до отрисовки (без «вспышки»).
(function () {
  var KEY = 'wishme-theme';
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function pref() { try { return localStorage.getItem(KEY) || 'dark'; } catch (e) { return 'auto'; } }
  function apply() {
    var p = pref();
    var dark = p === 'dark' || (p === 'auto' && mq && mq.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', dark ? '#0e0c15' : '#f8f5ef');
  }
  window.getThemePref = pref;
  window.setThemePref = function (v) {
    try { if (v === 'dark') localStorage.removeItem(KEY); else localStorage.setItem(KEY, v);  /* тёмная — тема по умолчанию */ } catch (e) { /* ok */ }
    apply();
  };
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);
  apply();
})();
