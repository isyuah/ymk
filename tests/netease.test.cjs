const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadTs, sdk, makeMedia, makePlayer } = require('./helpers.cjs');

const song = { sourceType: 'netease', symbol: '123', title: 'saved title', singer: 'saved singer', pic: 'saved cover' };
const audioUrl = 'https://audio.example/test.mp3';
const response = body => ({ status: 200, body });
const boundary = import('../utils/netease.js');

async function makeSource(overrides = {}, bridge) {
  const { invokeNeteaseAPI } = await boundary;
  const api = {
    song_detail: async () => response({ code: 200, songs: [{ id: 123, name: 'remote title', ar: [{ name: 'remote singer' }], al: { picUrl: 'remote cover' } }] }),
    song_url_v1: async () => response({ code: 200, data: [{ id: 123, code: 200, url: audioUrl }] }),
    check_music: async () => response({ code: 200, success: true, message: 'ok' }),
    lyric: async () => response({ code: 200 }),
    ...overrides,
  };
  const source = loadTs('src/sources/impl/netease.ts', {
    '@/sources/musicSource': sdk,
    '@/utils/u': { proceedLrcText() { throw new Error('Unexpected lyric parsing'); } },
    '@/utils/v2/loader': { Loader: class {} },
  }).default;
  const storage = new Map();
  source.$injectContext({ storage: {
    get: key => storage.get(key),
    set: (key, value) => storage.set(key, value),
    has: key => storage.has(key),
  } });
  global.window = { NeteaseAPI: { call: bridge ?? ((method, ...args) => invokeNeteaseAPI(api, method, args)) } };
  return { source, storage };
}

test('valid NetEase playback retains the audio URL and song metadata', async () => {
  const { source } = await makeSource();
  assert.deepEqual(await source.resolvePlayback(song), {
    url: audioUrl, title: 'remote title', singer: 'remote singer', pic: 'remote cover',
  });
});

test('detail failures and missing metadata do not block a valid playback URL', async t => {
  t.mock.method(console, 'warn', () => {});
  for (const song_detail of [
    async () => { throw { status: 503, body: { code: 503, msg: 'temporarily unavailable' } }; },
    async () => response({ code: 301, msg: 'login required' }),
    async () => response({ code: 200 }),
    async () => response({ code: 200, songs: [] }),
    async () => response({ code: 200, songs: [null] }),
    async () => response({ code: 200, songs: [{ name: null, ar: [null, {}], al: null }] }),
  ]) {
    const { source } = await makeSource({ song_detail });
    assert.deepEqual(await source.resolvePlayback(song), {
      url: audioUrl, title: song.title, singer: song.singer, pic: song.pic,
    });
  }
});

test('the IPC boundary preserves upstream errors without returning cookies or response internals', async () => {
  const { invokeNeteaseAPI } = await boundary;
  const result = await invokeNeteaseAPI({ song_url_v1: async () => {
    throw { status: 400, body: { code: -462, msg: 'request blocked' }, cookie: ['private-cookie'] };
  } }, 'song_url_v1', []);
  assert.deepEqual(result, { error: true, code: -462, message: 'request blocked' });
});

test('playback transport failures retain their method and diagnostic message', async () => {
  for (const [failure, expected] of [
    [{ status: 400, body: { code: -462, msg: 'request blocked' } }, /-462.*request blocked/],
    [new Error('connection timed out'), /connection timed out/],
  ]) {
    const { source } = await makeSource({ song_url_v1: async () => { throw failure; } });
    await assert.rejects(source.resolvePlayback(song), error => {
      assert.match(error.message, /song_url_v1/);
      assert.match(error.message, expected);
      return !(error instanceof TypeError);
    });
  }
});

test('successful IPC delivery does not hide a failed playback business response', async () => {
  const { source } = await makeSource({ song_url_v1: async () => response({ code: 301, msg: 'login required' }) });
  await assert.rejects(source.resolvePlayback(song), /song_url_v1.*301.*login required/);
});

test('missing or malformed playback data produces an actionable error instead of a TypeError', async () => {
  for (const data of [undefined, null, {}, [], [null], [{ code: 200, url: null }], [{ code: 200, url: '' }], [{ code: 200, url: 123 }]]) {
    const { source } = await makeSource({ song_url_v1: async () => response({ code: 200, data }) });
    await assert.rejects(source.resolvePlayback(song), error => {
      assert.match(error.message, /song_url_v1/);
      return !(error instanceof TypeError);
    });
  }
  for (const invalid of [undefined, null, {}, { status: 200, body: null }, { status: 200, body: [] }]) {
    const { source } = await makeSource({}, async () => invalid);
    await assert.rejects(source.resolvePlayback(song), error => {
      assert.match(error.message, /song_url_v1/);
      return !(error instanceof TypeError);
    });
  }
});

test('per-song playback restrictions preserve their error code and message', async () => {
  const { source } = await makeSource({ song_url_v1: async () => response({ code: 200, data: [{ code: 404, url: null, message: 'song unavailable' }] }) });
  await assert.rejects(source.resolvePlayback(song), /song_url_v1.*404.*song unavailable/);
});

test('playability checks distinguish unavailable songs from failed or malformed requests', async () => {
  const unavailable = await makeSource({ check_music: async () => response({ code: 200, success: false, message: 'no playback rights' }) });
  assert.deepEqual(await unavailable.source.checkSongPlayable(song), { playable: false, reason: 'no playback rights' });
  for (const body of [{ code: 301, msg: 'login required' }, { code: 200 }, { code: 200, success: 'true' }]) {
    const { source } = await makeSource({ check_music: async () => response(body) });
    await assert.rejects(source.checkSongPlayable(song), /check_music/);
  }
});

test('QR login statuses and login status without a top-level business code remain usable', async () => {
  for (const [code, status] of [[800, 'expired'], [801, 'waiting'], [802, 'scanned'], [803, 'confirmed']]) {
    const { source } = await makeSource({ login_qr_check: async () => response({ code, cookie: 'test-cookie' }) });
    assert.equal((await source.auth.checkQRStatus('test-key')).status, status);
  }
  const { source, storage } = await makeSource({ login_status: async () => response({ data: { profile: { userId: 1, nickname: 'test user' } } }) });
  storage.set('auth', 'test-cookie');
  assert.equal((await source.auth.getUserInfo()).nickname, 'test user');
});

test('the player continues through a detail failure and handles a failed playback request', async t => {
  t.mock.method(console, 'warn', () => {});
  for (const failPlayback of [false, true]) {
    const { source } = await makeSource({
      song_detail: async () => { throw new Error('details unavailable'); },
      song_url_v1: async () => {
        if (failPlayback) throw { status: 400, body: { code: -462, msg: 'request blocked' } };
        return response({ code: 200, data: [{ code: 200, url: audioUrl }] });
      },
    });
    const bridge = window.NeteaseAPI;
    const { controller, store, messages } = makePlayer((_, ability) => source.getAvailability(ability));
    window.NeteaseAPI = bridge;
    const media = makeMedia();
    controller.attachMedia(media);
    await controller.play(song);
    if (failPlayback) {
      assert.equal(store.currentSong, null);
      assert.equal(media.plays, 0);
      assert.ok(messages.some(message => message.includes('-462')));
    } else {
      assert.equal(store.currentSong.title, song.title);
      assert.equal(media.src, audioUrl);
      assert.equal(media.plays, 1);
    }
  }
});
