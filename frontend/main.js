/* Mount the app after every page module has registered itself. */
(function () {
  const { Vue, App, Api } = window.WH;
  Vue.createApp(App).mount('#app');
  window.WH.startLabels();
  if ('serviceWorker' in navigator && Api.mode !== 'demo') {
    try { navigator.serviceWorker.register('sw.js').catch(() => { }); } catch (e) { }
  }
})();
