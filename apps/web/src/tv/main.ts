import './tv.css';

// The page a television keeps open all day. Small and without React, because it also runs on the
// slow browsers of televisions. It never needs a keyboard: it shows a code, the administrator types
// it in Mostrador and from then on the images change by themselves.
type Slide = { id: string; kind: 'image' | 'video'; image: string; seconds: number };
type Link = { branch: string; token: string };
const KEY = 'mostrador-tv',
  CHECK = 10_000,
  // How long the notice of an order stays if nobody attends it, and how often it sounds.
  NOTICE = 60_000,
  SOUND = 10_000,
  RELOAD = 12 * 3600_000;
const slides = document.getElementById('slides')!,
  notice = document.getElementById('notice')!,
  order = document.getElementById('order')!;
const started = Date.now();

function say(title = '', text = '', code = '') {
  notice.textContent = '';
  const add = (tag: string, value: string) => {
    if (value) notice.appendChild(document.createElement(tag)).textContent = value;
  };
  add('h1', title);
  add('strong', code);
  add('p', text);
}
class Refused extends Error {}
async function ask(path: string, body?: object, token?: string) {
  const stop = new AbortController(),
    timer = setTimeout(() => stop.abort(), 15_000);
  try {
    const r = await fetch(`/api/v1/screen${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Screen ${token}` } : {}),
      },
      body: body && JSON.stringify(body),
      signal: stop.signal,
    });
    const answer = await r.json();
    if (r.status === 401 && answer.code === 'SCREEN_UNLINKED') throw new Refused();
    if (!r.ok) throw Error(answer.message);
    return answer;
  } finally {
    clearTimeout(timer);
  }
}
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

let link: Link | null = null;
try {
  link = JSON.parse(localStorage.getItem(KEY) || 'null');
} catch {
  /* Without storage it has to be linked again each time it is turned on. */
}
function keep(next: Link | null) {
  link = next;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    /* See above. */
  }
}

// Videos weigh megabytes: each is downloaded once, whole, and kept in the television. It is played
// from there every time, also after turning it off, and deleted when it leaves the list.
const STORE = 'mostrador-promociones',
  RETRY = 120_000;
const videos = new Map<string, Blob>(),
  failed = new Map<string, number>();
const address = (s: Slide) => `${s.image}/video`;
const ready = (s: Slide) => s.kind === 'image' || videos.has(s.id);
let downloading = false;
async function download() {
  if (downloading) return;
  downloading = true;
  try {
    // Without storage (or with it full) they stay in memory until it is turned off.
    const store = 'caches' in window ? await caches.open(STORE).catch(() => null) : null;
    const wanted = playing.filter((s) => s.kind === 'video');
    for (const id of Array.from(videos.keys()))
      if (!wanted.some((s) => s.id === id)) videos.delete(id);
    if (store)
      for (const kept of await store.keys())
        if (!wanted.some((s) => new URL(kept.url).pathname === address(s)))
          await store.delete(kept);
    for (const s of wanted) {
      if (ready(s) || Date.now() - (failed.get(s.id) || -RETRY) < RETRY) continue;
      try {
        let answer = store && (await store.match(address(s)));
        if (!answer) {
          answer = await fetch(address(s));
          if (!answer.ok) throw Error();
          const copy = answer.clone();
          if (store) store.put(address(s), copy).catch(() => {});
        }
        videos.set(s.id, await answer.blob());
        failed.delete(s.id);
        if (!shown) advance();
      } catch {
        // Not insisted on every few seconds: each attempt may spend megabytes.
        failed.set(s.id, Date.now());
      }
    }
  } catch {
    /* The images go on; it is tried again with the next check. */
  } finally {
    downloading = false;
  }
}

// The next one is prepared behind and appears when it is complete.
let playing: Slide[] = [],
  shown = '',
  last = '',
  front: HTMLElement | null = null,
  coming: { id: string; element: HTMLElement } | null = null,
  timer: ReturnType<typeof setTimeout> | undefined;
function discard(element: HTMLElement) {
  if (element instanceof HTMLVideoElement) {
    element.pause();
    URL.revokeObjectURL(element.src);
    // Gives the video decoder back: televisions have only one or two.
    element.removeAttribute('src');
    element.load();
  }
  element.remove();
}
function clear() {
  if (coming) discard(coming.element);
  if (front) discard(front);
  coming = front = null;
  shown = '';
}
function advance() {
  clearTimeout(timer);
  if (coming) discard(coming.element);
  coming = null;
  const from = playing.findIndex((s) => s.id === last);
  let next: Slide | undefined;
  for (let i = 1; i <= playing.length && !next; i++) {
    const s = playing[(from + i) % playing.length];
    if (ready(s)) next = s;
  }
  if (!next) {
    clear();
    last = '';
    if (playing.length) say('Pantalla de promociones', 'Descargando las promociones…');
    return;
  }
  const slide = next;
  last = slide.id;
  // A video goes on by itself when it ends; the timer is only in case it freezes.
  const stay = () =>
    (timer = setTimeout(advance, (slide.seconds + (slide.kind === 'video' ? 10 : 0)) * 1000));
  if (slide.id === shown) {
    if (front instanceof HTMLVideoElement) {
      front.currentTime = 0;
      front.play().catch(() => {});
    }
    return void stay();
  }
  const element = document.createElement(slide.kind === 'video' ? 'video' : 'img'),
    mine = (coming = { id: slide.id, element });
  const appear = () => {
    if (coming !== mine) return;
    coming = null;
    const old = front;
    front = element;
    shown = slide.id;
    element.classList.add('shown');
    if (old) {
      old.classList.remove('shown');
      if (old instanceof HTMLVideoElement) old.pause();
      setTimeout(() => discard(old), 1000);
    }
    say();
    stay();
  };
  // Not downloaded (no Internet) or damaged: what is on stays, and the one after it is tried.
  element.onerror = () => {
    if (coming === mine) timer = setTimeout(advance, 3000);
  };
  if (element instanceof HTMLVideoElement) {
    element.muted = true;
    element.playsInline = true;
    element.onplaying = appear;
    element.onended = () => {
      if (front === element) advance();
    };
    element.src = URL.createObjectURL(videos.get(slide.id)!);
    slides.appendChild(element);
    element.play().catch(() => {});
    // One that never starts must not stop the rest.
    timer = setTimeout(advance, 15_000);
  } else {
    (element as HTMLImageElement).onload = appear;
    (element as HTMLImageElement).src = slide.image;
    slides.appendChild(element);
  }
}

// New online orders, over the promotions and with a sound. The key is the number of the order, or
// the moment of a test asked from Mostrador.
let waiting: string[] = [],
  sounded = 0;
const until = new Map<string, number>();
let audio: AudioContext | undefined;
// Browsers keep a page silent until someone touches it. A kiosk application can allow it (in Fully
// Kiosk, «Autoplay Audio»); otherwise one press of the remote control is enough.
const canSound = () => !!audio && audio.state === 'running';
function openAudio() {
  try {
    if (!audio) audio = new AudioContext();
    if (!canSound()) audio.resume().then(showOrders, () => {});
  } catch {
    /* Without sound the notice is still seen. */
  }
}
for (const type of ['keydown', 'pointerdown']) window.addEventListener(type, openAudio);
function chime() {
  openAudio();
  if (!canSound()) return;
  sounded = Date.now();
  // Three notes, twice: longer than the one of the registers, to be heard from afar.
  [659, 880, 1175, 659, 880, 1175].forEach((pitch, i) => {
    const at = audio!.currentTime + i * 0.25 + (i > 2 ? 0.35 : 0),
      tone = audio!.createOscillator(),
      volume = audio!.createGain();
    tone.type = 'triangle';
    tone.frequency.value = pitch;
    volume.gain.setValueAtTime(0.0001, at);
    volume.gain.exponentialRampToValueAtTime(0.8, at + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.6);
    tone.connect(volume).connect(audio!.destination);
    tone.start(at);
    tone.stop(at + 0.62);
  });
}
function setWaiting(numbers: number[], test: string | null) {
  const before = waiting;
  waiting = numbers.map((n) => `#${n}`).concat(test || []);
  until.forEach((_, key) => {
    if (!waiting.includes(key)) until.delete(key);
  });
  for (const key of waiting)
    if (!until.has(key)) until.set(key, Date.now() + (key === test ? 15_000 : NOTICE));
  // A new one sounds at once.
  if (waiting.some((key) => !before.includes(key))) sounded = 0;
  showOrders();
}
let drawn = '';
function showOrders() {
  const active = waiting.filter((key) => until.get(key)! > Date.now()),
    numbers = active.filter((key) => key[0] === '#');
  if (active.length && Date.now() - sounded >= SOUND) chime();
  const next = active.length ? `${active.join(' ')}|${canSound()}` : '';
  if (next === drawn) return;
  drawn = next;
  order.textContent = '';
  if (!active.length) return;
  const card = order.appendChild(document.createElement('div'));
  const add = (tag: string, text: string) => {
    const e = card.appendChild(document.createElement(tag));
    e.textContent = text;
    return e;
  };
  add(
    'h1',
    !numbers.length ? 'Aviso de prueba' : numbers.length > 1 ? 'Pedidos nuevos' : 'Pedido nuevo',
  );
  if (numbers.length > 6) add('strong', String(numbers.length));
  else if (numbers.length)
    add('strong', numbers.join('  ')).className = numbers.length > 1 ? 'many' : '';
  if (!canSound()) add('p', 'Sin sonido: presiona OK en el control de la televisión.');
}
openAudio();
setInterval(showOrders, 1000);

async function pair() {
  say('Pantalla de promociones', 'Conectando…');
  const { code, token } = await ask('/start', {});
  say(
    'Pantalla de promociones',
    'En Mostrador abre Promociones y escribe este código en «Vincular televisión».',
    `${code.slice(0, 3)} ${code.slice(3)}`,
  );
  for (;;) {
    await wait(4000);
    let answer;
    try {
      answer = await ask('/status', { token });
    } catch {
      continue;
    }
    if (answer.status === 'expired') return;
    if (answer.status === 'linked') return keep({ branch: answer.branch_id, token });
  }
}
async function update({ branch, token }: Link) {
  const answer = await ask(`/promotions?branch_id=${branch}`, undefined, token);
  playing = answer.promotions;
  setWaiting(answer.orders, answer.test);
  if (!playing.length)
    say(answer.branch, 'Todavía no hay promociones. Agrégalas en Mostrador, en Promociones.');
  // The one on screen finishes its time; if it was removed, the next one enters now.
  if (!playing.some((s) => s.id === shown || (coming && s.id === coming.id))) advance();
  void download();
  // Open for weeks: it takes the new versions of this page by itself, only when there is Internet.
  if (Date.now() - started > RELOAD) window.location.reload();
}
async function run() {
  for (;;) {
    try {
      if (!link) await pair();
      if (link) {
        await update(link);
        await wait(CHECK);
      }
    } catch (e) {
      if (e instanceof Refused) {
        keep(null);
        playing = [];
        setWaiting([], null);
        advance();
        continue;
      }
      if (!shown) say('Pantalla de promociones', 'Sin conexión a Internet. Se intenta de nuevo…');
      await wait(5000);
    }
  }
}
// Keeps the screen on where the browser allows it; a kiosk application does it by itself.
const awake = () => {
  const lock = (navigator as any).wakeLock;
  if (lock && document.visibilityState === 'visible') lock.request('screen').catch(() => {});
};
awake();
document.addEventListener('visibilitychange', awake);
void run();
