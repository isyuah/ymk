const { test } = require('node:test');
const assert = require('node:assert/strict');
const { deferred, makeMedia, makePlayer, turn } = require('./helpers.cjs');

const song = symbol => ({ sourceType: 'mock', symbol });

for (const stage of ['checkSongPlayable', 'resolvePlayback']) {
  test(`detaching invalidates a pending ${stage} request across remounts`, async () => {
    const pending = deferred();
    const { controller, store } = makePlayer((_, ability) => {
      if (ability === stage) return { available: true, invoke: () => pending.promise };
      if (ability === 'resolvePlayback') return { available: true, invoke: async () => ({ url: 'mock:A' }) };
      return null;
    });
    const original = makeMedia();
    controller.attachMedia(original);
    const playing = controller.play(song('A'));
    controller.detachMedia(original);
    const replacement = makeMedia();
    controller.attachMedia(replacement);
    pending.resolve(stage === 'checkSongPlayable' ? { playable: true } : { url: 'mock:A' });
    await playing;
    assert.equal(replacement.plays, 0);
    assert.equal(replacement.src, '');
    assert.equal(store.currentSong, null);
  });
}

for (const outcome of ['success', 'failure']) {
  test(`detaching discards an old lyric ${outcome}`, async () => {
    const pending = deferred();
    const { controller, store, messages } = makePlayer((_, ability) => {
      if (ability === 'resolvePlayback') return { available: true, invoke: async () => ({ url: 'mock:A' }) };
      if (ability === 'resolveLyric') return { available: true, invoke: () => pending.promise };
      return null;
    });
    const original = makeMedia();
    controller.attachMedia(original);
    await controller.play(song('A'));
    controller.detachMedia(original);
    controller.attachMedia(makeMedia());
    if (outcome === 'success') pending.resolve({ origin: { enableAutoScroll: true, items: [{ time: 0, text: ['stale'] }] } });
    else pending.reject(new Error('stale request failed'));
    await turn();
    assert.equal(Object.keys(store.currentSong.lyrics).length, 0);
    assert.equal(messages.length, 0);
  });
}

test('rapid song switching ignores the older playback response', async () => {
  const pending = deferred();
  const { controller, store } = makePlayer((_, ability) => ability === 'resolvePlayback'
    ? { available: true, invoke: ref => ref.symbol === 'A' ? pending.promise : Promise.resolve({ url: 'mock:B' }) } : null);
  const media = makeMedia();
  controller.attachMedia(media);
  const older = controller.play(song('A'));
  await controller.play(song('B'));
  pending.resolve({ url: 'mock:A' });
  await older;
  assert.equal(store.currentSong.origin.symbol, 'B');
  assert.equal(media.src, 'mock:B');
});

test('a pending media play does not start a lyric request after detachment', async () => {
  const pending = deferred();
  let lyricRequests = 0;
  const { controller } = makePlayer((_, ability) => {
    if (ability === 'resolvePlayback') return { available: true, invoke: async () => ({ url: 'mock:A' }) };
    if (ability === 'resolveLyric') return { available: true, invoke: async () => { lyricRequests++; return {}; } };
    return null;
  });
  const original = makeMedia();
  original.play = () => pending.promise;
  controller.attachMedia(original);
  const playing = controller.play(song('A'));
  await turn();
  controller.detachMedia(original);
  controller.attachMedia(makeMedia());
  pending.resolve();
  await playing;
  assert.equal(lyricRequests, 0);
});

test('an entirely unplayable queue terminates after checking each song', async () => {
  let checks = 0;
  const { controller, store, modules } = makePlayer((_, ability) => ability === 'checkSongPlayable'
    ? { available: true, invoke: async () => { checks++; return { playable: false, reason: 'unavailable' }; } } : null);
  controller.attachMedia(makeMedia());
  controller.setQueue([song('A'), song('B'), song('C')]);
  await controller.play(store.playlist[0], { queueIndex: 0, onUnplayable: modules.UnplayableAction.Skip });
  assert.equal(checks, 3);
  assert.equal(store.currentSong, null);
});
