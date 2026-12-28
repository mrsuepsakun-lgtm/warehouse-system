/* Mount the app after every page module has registered itself. */
(function () {
  const { Vue, App, Api } = window.WH;
  Vue.createApp(App).mount('#app');
  window.WH.startLabels();
  if ('serviceWorker' in navigator && Api.mode !== 'demo') {
    try {
      const hadController = !!navigator.serviceWorker.controller;
      let reloaded = false;
      // an old cached version is showing: reload once when the new service worker takes over
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => { });
    } catch (e) { }
  }
})();
