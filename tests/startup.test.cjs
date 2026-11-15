const { test } = require('node:test');
const assert = require('node:assert/strict');
const vue = require('vue');
const { createRouter, createMemoryHistory, RouterView } = require('vue-router');
const { loadTs, sdk, makeMedia, makePlayer, turn } = require('./helpers.cjs');

test('a queued cold-start deep link plays after the initial lazy route mounts', async () => {
  const player = makePlayer((_, ability) => ability === 'resolvePlayback'
    ? { available: true, invoke: async () => ({ url: 'mock:cold-start' }) } : null);
  const links = loadTs('src/protocol/deepLink.ts', { '@/sources/musicSource': sdk });
  const media = makeMedia();
  let releaseRoute;
  let listener;
  let announcedReady = false;
  let mounted = false;
  const renderer = vue.createRenderer({
    patchProp() {},
    insert(child, parent) { (parent.children ??= []).push(child); child.parent = parent; },
    remove() {},
    createElement: type => ({ type, children: [] }),
    createText: text => ({ text }),
    createComment: comment => ({ comment }),
    setText(node, text) { node.text = text; },
    setElementText(node, text) { node.text = text; },
    parentNode: node => node.parent,
    nextSibling: () => null,
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/playlist', component: () => new Promise(resolve => {
      releaseRoute = () => resolve(vue.defineComponent({ setup() {
        vue.onMounted(() => player.controller.attachMedia(media));
        vue.onBeforeUnmount(() => player.controller.detachMedia(media));
        return () => vue.h('div');
      } }));
    }) }],
  });
  const navigation = router.push('/playlist');
  const coldLink = links.createDeepLink({ kind: 'playSong', ref: { sourceType: 'mock', symbol: 'cold', type: sdk.SourceEntityType.Song } });
  window.ymkAPI.onDeepLink = callback => { listener = callback; return () => { listener = null; }; };
  window.ymkAPI.markDeepLinkReady = () => { announcedReady = true; listener(coldLink); };
  window.ymkAPI.loadPlugins = async () => [];
  const service = loadTs('src/protocol/deepLinkService.ts', {
    '@/player/controller': player.modules, '@/protocol/deepLink': links,
    '@/sources/registry': { sourceRegistry: player.registry },
    '@/utils/message': player.messageModule, '@/utils/v2/playlist': { navigateToPlaylistDetail: async () => {} },
  });
  let app;
  const runtime = { currentPlaylist: null };
  player.registry.register = async () => {};
  const dependencies = {
    vue: { ...vue, createApp(component) {
      app = renderer.createApp(component);
      const mount = app.mount;
      app.mount = () => { mounted = true; return mount({ children: [] }); };
      return app;
    } },
    pinia: { createPinia: () => player.pinia },
    './App.vue': { render: () => vue.h(RouterView) }, './router': router,
    'normalize.css': {}, '@/assets/init.css': {}, 'floating-vue/dist/style.css': {}, 'floating-vue': { install() {} },
    '@/stores/modules/runtimeData': { useRuntimeDataStore: () => runtime },
    '@/stores/sourceStore': { useSourceStorage: () => ({ init: async () => {} }) },
    '@/stores/modules/config': { useConfigStore: () => ({ init: async () => {} }) },
    '@/sources/registry': { sourceRegistry: player.registry },
    '@/sources/impl/netease': {}, '@/sources/impl/bilibili': {}, '@/sources/impl/local': {}, '@/sources/impl/kugou': {},
    '@/protocol/deepLinkService': service,
  };
  const startup = loadTs('src/main.ts', dependencies, true);
  try {
    await turn();
    assert.equal(mounted, false);
    assert.equal(announcedReady, false);
    releaseRoute();
    await navigation;
    await startup;
    await turn();
    assert.equal(announcedReady, true);
    assert.equal(player.store.currentSong.origin.symbol, 'cold');
    assert.equal(media.plays, 1);
    assert.equal(player.messages.length, 0);
  } finally {
    service.stopDeepLinkService();
    app.unmount();
  }
});
