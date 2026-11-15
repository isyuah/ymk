const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const ts = require('typescript');
const { createPinia, setActivePinia } = require('pinia');

const root = path.resolve(__dirname, '..');

function compile(source) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}

function evaluate(source, filename, dependencies = {}, asynchronous = false) {
  const fileRequire = createRequire(path.join(root, filename));
  const requireDependency = name => Object.hasOwn(dependencies, name) ? dependencies[name] : fileRequire(name);
  const mod = { exports: {} };
  const Constructor = asynchronous ? Object.getPrototypeOf(async function () {}).constructor : Function;
  const result = new Constructor('require', 'module', 'exports', compile(source))(requireDependency, mod, mod.exports);
  return asynchronous ? result.then(() => mod.exports) : mod.exports;
}

function loadTs(filename, dependencies = {}, asynchronous = false) {
  return evaluate(fs.readFileSync(path.join(root, filename), 'utf8'), filename, dependencies, asynchronous);
}

const sdk = loadTs('packages/plugin-api/src/index.ts', { './auth': loadTs('packages/plugin-api/src/auth.ts') });
const refs = loadTs('src/sources/song.ts', { '@/sources/musicSource': sdk });
const creators = loadTs('src/utils/blankCreator.ts');
const stores = loadTs('src/stores/modules/player.ts');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function makeMedia() {
  const events = new Map();
  return {
    src: '', volume: 1, currentTime: 0, duration: 120, paused: true, plays: 0,
    addEventListener(name, callback) { events.set(name, callback); },
    removeEventListener(name) { events.delete(name); },
    play() { this.paused = false; this.plays++; events.get('play')?.(); return Promise.resolve(); },
    pause() { this.paused = true; events.get('pause')?.(); },
    load() {},
    removeAttribute(name) { if (name === 'src') this.src = ''; },
    emit(name) { events.get(name)?.(); },
  };
}

function makePlayer(getSourceAbility) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const messages = [];
  const registry = { sources: new Map(), getSourceAbility };
  const messageModule = { showMessage: message => messages.push(message) };
  const modules = loadTs('src/player/controller.ts', {
    '@/sources/registry': { sourceRegistry: registry },
    '@/sources/musicSource': sdk,
    '@/sources/song': refs,
    '@/stores/modules/player': stores,
    '@/utils/blankCreator': creators,
    '@/utils/message': messageModule,
    '@/utils/u': {
      minmax: (value, min, max) => Math.max(min, Math.min(max, value)),
      secondsToMmss: String,
      shuffleInPlace: list => list.reverse(),
    },
  });
  global.window = { ymkAPI: { playPauseStatusUpdate() {} } };
  return { controller: modules.playerController, store: stores.usePlayerStore(), pinia, registry, modules, messages, messageModule };
}

module.exports = { root, evaluate, loadTs, sdk, refs, deferred, makeMedia, makePlayer, turn: () => new Promise(resolve => setImmediate(resolve)) };
