import './tv.css';

// The page a television keeps open all day. Small and without React, because it also runs on the
// slow browsers of televisions. It never needs a keyboard: it shows a code, the administrator types
// it in Mostrador and from then on the images change by themselves.
type Slide = { id: string; image: string; seconds: number };
type Link = { branch: string; token: string };
const KEY = 'mostrador-tv',
  CHECK = 30_000,
  RELOAD = 12 * 3600_000;
const slides = document.getElementById('slides')!,
  notice = document.getElementById('notice')!;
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
