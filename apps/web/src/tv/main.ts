import './tv.css';

// The page a television keeps open all day. Small and without React, because it also runs on the
// slow browsers of televisions. It never needs a keyboard: it shows a code, the administrator types
// it in Mostrador and from then on the images change by themselves.
type Slide = { id: string; image: string; seconds: number };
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

// Two images take turns: the next one is loaded behind and appears when it is complete.
const layers = [0, 1].map(() => slides.appendChild(document.createElement('img')));
let playing: Slide[] = [],
  shown = '',
  last = '',
  front = 0,
  timer: ReturnType<typeof setTimeout> | undefined,
  turn = 0;
function advance() {
  clearTimeout(timer);
  const mine = ++turn;
  if (!playing.length) {
    shown = last = '';
    layers.forEach((l) => l.classList.remove('shown'));
    return;
  }
  const next = playing[(playing.findIndex((s) => s.id === last) + 1) % playing.length],
    then = (ms: number) => {
      last = next.id;
      timer = setTimeout(advance, ms);
    };
  if (next.id === shown) return then(next.seconds * 1000);
  const back = layers[1 - front];
  back.onload = () => {
    if (mine !== turn) return;
    back.classList.add('shown');
    layers[front].classList.remove('shown');
    front = 1 - front;
    shown = next.id;
    say();
    then(next.seconds * 1000);
  };
  // Not downloaded (no Internet): what is on stays, and the one after it is tried.
  back.onerror = () => {
    if (mine === turn) then(3000);
  };
  back.src = next.image;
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
  if (!playing.some((s) => s.id === shown)) advance();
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
