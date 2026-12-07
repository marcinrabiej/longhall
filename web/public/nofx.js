// Diagnostic mode (0.16.7): ?nofx=1 turns off all CSS animations and transitions, ?nofx=2 also shadows, filters,
// backdrop filters, masks and transforms - to find what draws the accent wedge on a reload in one browser. Runs before
// the first paint (a classic script in <head>) and is remembered in this browser until ?nofx=0.
(function () {
  try {
    var m = /[?&#]nofx(?:=(\d))?/.exec(location.search + location.hash);
    var v = m ? (m[1] || '1') : localStorage.getItem('longhall-nofx');
    if (m && v === '0') { localStorage.removeItem('longhall-nofx'); v = null; } else if (m) localStorage.setItem('longhall-nofx', v);
    if (v === '1' || v === '2') document.documentElement.classList.add('nofx', 'nofx' + v);
    // diagnostic variants of the connection dot (?dot=early | none), for this page load only
    var d = /[?&#]dot=(early|none)\b/.exec(location.search + location.hash);
    if (d) document.documentElement.classList.add('dot-' + d[1]);
  } catch (e) { /* storage blocked: only the URL counts */ }
})();
