// 0.18.2: the colour theme chosen in Settings > Display (light | dark; none = follow the system), kept in this browser
// (localStorage longhall-theme). Runs before the first paint (a classic script in <head>) so a forced theme never
// flashes the other one; src/theme.ts changes it later.
(function () {
  var t = null;
  try { t = localStorage.getItem('longhall-theme'); } catch (e) { /* storage blocked: follow the system */ }
  if (t !== 'light' && t !== 'dark') return;
  document.documentElement.setAttribute('data-theme', t);
  var metas = document.querySelectorAll('meta[name="theme-color"]');
  for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', t === 'dark' ? '#262624' : '#FAF9F5');
})();
