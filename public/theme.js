// Light, dark or follow the phone. Saved on this device only. Runs before the page draws, so no flash.
(function () {
  var mq = matchMedia('(prefers-color-scheme: dark)');
  function apply(v) {
    var dark = v === 'dark' || (v !== 'light' && mq.matches);
    document.documentElement.style.colorScheme = v === 'light' || v === 'dark' ? v : 'light dark';
    var m = document.querySelectorAll('meta[name=theme-color]');
    for (var i = 0; i < m.length; i++) { m[i].removeAttribute('media'); m[i].content = dark ? '#141113' : '#faf8f6'; }
  }
  window.PayDarTheme = {
    get: function () { try { return localStorage.getItem('paydar.theme') || 'auto'; } catch (e) { return 'auto'; } },
    set: function (v) { try { v === 'auto' ? localStorage.removeItem('paydar.theme') : localStorage.setItem('paydar.theme', v); } catch (e) {} apply(v); }
  };
  apply(PayDarTheme.get());
  mq.addEventListener && mq.addEventListener('change', function () { apply(PayDarTheme.get()); });
})();
