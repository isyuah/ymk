const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadTs, sdk } = require('./helpers.cjs');

const bvid = 'BV1Sx411T7QQ';
const ref = { sourceType: 'bilibili', symbol: bvid, type: sdk.SourceEntityType.Song, extra: { p: 2 } };
const manual = { lan: 'zh-CN', ai_type: 0, subtitle_url: '//subtitle.example/manual.json' };
const automatic = { lan: 'ai-zh', ai_type: 0, subtitle_url: '//subtitle.example/automatic.json' };
const goodBody = { body: [{ from: 1, to: 4, content: '♪ 正确歌词 ♫' }] };

function makeSource(options = {}) {
  const source = loadTs('src/sources/impl/bilibili.ts', { '@/sources/musicSource': sdk }).default;
  const requests = [];
  const video = { bvid, aid: 100, cid: 111, duration: 360, pages: [{ cid: 111, duration: 300 }, { cid: 222, duration: 60 }] };
  const player = request => ({ code: 0, data: { bvid, aid: 100, cid: request.params.cid, subtitle: { subtitles: options.tracks ?? [manual] } } });
  source.$injectContext({
    storage: { get: () => options.loggedOut ? null : ['SESSDATA=test-only'] },
    http: { post: async (_, request) => {
      requests.push(request);
      let data;
      if (request.url.endsWith('/x/web-interface/view')) data = options.view ?? { code: 0, data: video };
      else if (request.url.endsWith('/x/web-interface/nav')) data = { code: 0, data: { wbi_img: { img_url: 'https://example/0123456789abcdef0123456789abcdef.png', sub_url: 'https://example/fedcba9876543210fedcba9876543210.png' } } };
      else if (request.url.endsWith('/x/player/wbi/v2')) data = options.player ? options.player(request, player(request)) : player(request);
      else if (request.url.endsWith('/x/player/wbi/playurl')) data = { code: 0, data: { durl: [{ url: 'https://media.example/part2' }] } };
      else if (request.url.startsWith('https://subtitle.example/')) data = options.bodies?.[new URL(request.url).pathname] ?? goodBody;
      else throw new Error(`Unexpected endpoint: ${request.url}`);
      return { data, headers: {} };
    } },
  });
  return { source, requests, video };
}

test('lyrics use signed WBI requests for the selected part and prefer a manual track', async () => {
  const { source, requests } = makeSource({ tracks: [automatic, manual] });
  const lyrics = await source.resolveLyric(ref);
  assert.deepEqual(lyrics.origin.items, [{ time: 1, text: ['正确歌词'] }]);
  const metadata = requests.find(request => request.url.endsWith('/x/player/wbi/v2'));
  assert.equal(metadata.params.cid, 222);
  assert.equal(metadata.params.aid, 100);
  assert.equal(metadata.params.bvid, bvid);
  assert.match(metadata.params.w_rid, /^[a-f0-9]{32}$/);
  const downloads = requests.filter(request => request.url.startsWith('https://subtitle.example/'));
  assert.equal(downloads.length, 1);
  assert.equal(new URL(downloads[0].url).pathname, '/manual.json');
  assert.equal(downloads[0].headers.Cookie, '');
});

test('subtitles from a different video or part are rejected before downloading', async () => {
  for (const [field, value] of [['bvid', 'BV1OtherVideo'], ['aid', 999], ['cid', 111]]) {
    const { source, requests } = makeSource({ player: (_, result) => ({ ...result, data: { ...result.data, [field]: value } }) });
    await assert.rejects(source.resolveLyric(ref));
    assert.equal(requests.some(request => request.url.startsWith('https://subtitle.example/')), false);
  }
});

test('subtitle validation uses the selected part duration and rejects malformed content', async () => {
  const invalidBodies = [
    { body: [{ from: 100, to: 110, content: 'outside P2 but inside the total duration' }] },
    { body: [{ from: -1, to: 2, content: 'negative time' }] },
    { body: [{ from: 4, to: 2, content: 'reversed time' }] },
    { body: [{ from: 1, to: 2, content: null }] },
    { body: 'not an array' },
  ];
  for (const body of invalidBodies) {
    const { source } = makeSource({ bodies: { '/manual.json': body } });
    await assert.rejects(source.resolveLyric(ref));
  }
});

test('a rejected track falls back only to another validated track from the same video', async () => {
  const { source } = makeSource({ tracks: [manual, automatic], bodies: { '/manual.json': { body: [{ from: 600, to: 610, content: 'unrelated' }] } } });
  assert.deepEqual((await source.resolveLyric(ref)).origin.items, [{ time: 1, text: ['正确歌词'] }]);
});

test('WBI expiry refreshes the key once and never retries indefinitely', async () => {
  for (const recover of [true, false]) {
    let attempts = 0;
    const { source, requests } = makeSource({ player: (_, result) => (++attempts === 1 || !recover) ? { code: -403 } : result });
    if (recover) assert.ok((await source.resolveLyric(ref)).origin);
    else await assert.rejects(source.resolveLyric(ref));
    assert.equal(attempts, 2);
    assert.equal(requests.filter(request => request.url.endsWith('/x/web-interface/nav')).length, 2);
  }
});

test('missing subtitles are empty while login and API failures remain distinguishable', async () => {
  const loggedOut = makeSource({ loggedOut: true });
  assert.deepEqual(await loggedOut.source.resolveLyric(ref), {});
  assert.equal(loggedOut.requests.length, 0);
  assert.deepEqual(await makeSource({ tracks: [] }).source.resolveLyric(ref), {});
  assert.deepEqual(await makeSource({ bodies: { '/manual.json': { body: [] } } }).source.resolveLyric(ref), {});
  for (const player of [() => ({ code: -400 }), (_, result) => ({ ...result, data: { ...result.data, need_login_subtitle: true } })]) {
    await assert.rejects(makeSource({ player }).source.resolveLyric(ref));
  }
});

test('Bilibili links retain the part and invalid parts never fall back to P1', async () => {
  const { source, requests, video } = makeSource();
  const parsed = await source.parseLink(`https://www.bilibili.com/video/${bvid}/?p=2`);
  assert.deepEqual(parsed, ref);
  await source.resolvePlayback(parsed);
  assert.equal((await source.checkSongPlayable(parsed)).playable, true);
  assert.equal(requests.find(request => request.url.endsWith('/x/player/wbi/playurl')).params.cid, 222);
  for (const page of ['0', '-1', '1.5', '9007199254740992']) {
    await assert.rejects(source.parseLink(`https://www.bilibili.com/video/${bvid}/?p=${page}`));
  }
  const missingPages = makeSource({ view: { code: 0, data: { ...video, pages: undefined } } });
  await assert.rejects(missingPages.source.resolveLyric(ref));
  assert.equal((await missingPages.source.checkSongPlayable(ref)).playable, false);
});
