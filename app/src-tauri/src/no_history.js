// Runs in every page of the app's windows before the page's own scripts (main.rs, NO_HISTORY).
// The window is an app, not a browser: the mouse's Back and Forward buttons, Alt+Left/Right and
// the keyboard's Back/Forward keys do nothing, so they never walk the window back to a start page
// left behind (remark 1). ES5, like the start page.
(function () {
  if (window.__nyxdNoHistory) return;
  window.__nyxdNoHistory = true;
  function stop(event) {
    event.preventDefault();
    event.stopPropagation();
  }
  function sideButton(event) {
    if (event.button === 3 || event.button === 4) stop(event);
  }
  window.addEventListener('mousedown', sideButton, true);
  window.addEventListener('mouseup', sideButton, true);
  window.addEventListener('auxclick', sideButton, true);
  window.addEventListener('keydown', function (event) {
    var arrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    if ((event.altKey && arrow) || event.key === 'BrowserBack' || event.key === 'BrowserForward') stop(event);
  }, true);
})();
