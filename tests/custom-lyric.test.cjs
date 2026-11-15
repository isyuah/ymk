const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parse, compileScript } = require('vue/compiler-sfc');
const { root, evaluate, loadTs, sdk, refs } = require('./helpers.cjs');

test('custom lyric references preserve or explicitly replace the Bilibili part', async () => {
  const filename = 'src/components/Dialogs/CustomLyricDialog.vue';
  const { descriptor } = parse(fs.readFileSync(path.join(root, filename), 'utf8'));
  const script = compileScript(descriptor, { id: 'custom-lyric-regression' }).content;
  const bili = loadTs('src/sources/impl/bilibili.ts', { '@/sources/musicSource': sdk }).default;
  for (const [input, expectedPart] of [['BV1Sx411T7QQ', 2], ['https://www.bilibili.com/video/BV1Sx411T7QQ/?p=3', 3], ['https://www.bilibili.com/video/BV1Sx411T7QQ/?p=1', 1]]) {
    let saved;
    const registry = {
      filter: () => [],
      sources: new Map([
        ['local', { getAvailability: () => ({ available: true, invoke: async (_, __, ref) => { saved = ref; } }) }],
        ['bilibili', bili],
      ]),
    };
    const component = evaluate(script, filename, {
      '@yumuzk/plugin-api': sdk, '@/sources/registry': { sourceRegistry: registry },
      '@/sources/song': refs, '@/utils/message': { showMessage() {} }, '@/components/DSelect.vue': {},
    }).default;
    const state = component.setup({ closeDialog() {}, data: {
      sourceType: 'local', playlist: {}, song: { sourceType: 'bilibili', symbol: 'BV1Sx411T7QQ', extra: { p: 2 } },
    } }, { expose() {} });
    state.symbol.value = input;
    await state.confirm();
    assert.equal(saved.sourceType, 'bilibili');
    assert.equal(saved.symbol, 'BV1Sx411T7QQ');
    assert.equal(saved.extra.p, expectedPart);
  }
});

test('saving lyrics for P2 does not overwrite the entry for P1', async () => {
  const local = loadTs('src/sources/impl/local.ts', { '@yumuzk/plugin-api': sdk }).default;
  const songs = [1, 2].map(p => ({ sourceType: 'bilibili', symbol: 'BV1Sx411T7QQ', extra: { p } }));
  let written;
  global.window = { ymkAPI: { writePlaylistFile: async (_, document) => { written = document; } } };
  const override = { sourceType: 'bilibili', symbol: 'BV1Sx411T7QQ', type: sdk.SourceEntityType.Song, extra: { p: 3 } };
  await local.getAvailability('customizeLyric').invoke(songs[1], {
    document: { SchemaVersion: 2, title: '', pic: '', entries: [{ kind: 'inlineSongs', songs }] },
    metadata: { origin: { symbol: 'test-list' } },
  }, override);
  assert.equal(written.entries[0].songs[0].lyricOverride, undefined);
  assert.deepEqual(written.entries[0].songs[1].lyricOverride, override);
});
