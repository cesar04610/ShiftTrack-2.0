import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Mic, Send, Square, Volume2, VolumeX } from 'lucide-react';
import { call, CallError, type Offer } from './client';
import { allowSpeech, canRecord, hush, Microphone, say } from './voice';

export type Turn = { role: 'user' | 'assistant'; text: string };
export type Talk = { turns: Turn[]; seen: string[]; complete: boolean };
export const newTalk: Talk = { turns: [], seen: [], complete: false };
type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';
const GREETING = 'Hola, ¿qué te llevamos hoy? Dime todo lo que necesitas y yo lo voy agregando.';
const LABEL: Record<Phase, string> = {
  idle: 'Hablar',
  listening: 'Te escucho. Toca al terminar',
  thinking: 'Buscando…',
  speaking: 'Toca para interrumpir',
};

export default function Assistant({
  slug,
  talk,
  setTalk,
  cart,
  onChange,
  onPaysWith,
  onPickup,
  onFail,
}: {
  slug: string;
  talk: Talk;
  setTalk: (talk: Talk) => void;
  cart: { offer: Offer; milli: number }[];
  onChange: (offer: Offer, milli: number) => void;
  // The bill the customer said they will pay with, in pesos; 0 when they took it back.
  onPaysWith: (pesos: number) => void;
  // Comes for it (true) or wants it delivered (false).
  onPickup: (pickup: boolean) => void;
  // The assistant could not answer: the words go to the search of always.
  onFail: (words: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>('idle'),
    [talking, setTalking] = useState(false),
    [text, setText] = useState(''),
    [error, setError] = useState(''),
    [muted, setMuted] = useState(false);
  const box = useId(),
    log = useRef<HTMLDivElement>(null),
    mic = useRef<Microphone | null>(null),
    // Each conversation by voice has a number: what arrives from one already stopped is ignored.
    round = useRef(0),
    // What the loop reads while the page keeps changing.
    now = useRef({ talk, cart, muted, onChange, onPaysWith, onPickup });
  now.current = { talk, cart, muted, onChange, onPaysWith, onPickup };
  useEffect(() => {
    const leave = () => document.hidden && stop();
    document.addEventListener('visibilitychange', leave);
    return () => {
      document.removeEventListener('visibilitychange', leave);
      stop();
    };
  }, []);
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [talk, phase]);

  function stop() {
    round.current++;
    mic.current?.close();
    mic.current = null;
    hush();
    setPhase('idle');
    setTalking(false);
  }
  // Sends one turn and applies the answer; null when it failed or was stopped.
  async function ask(
    words: string,
    id: number,
  ): Promise<{ reply: string; complete: boolean } | null> {
    const before = now.current.talk,
      turns: Turn[] = [...before.turns, { role: 'user', text: words }];
    setPhase('thinking');
    setTalk({ ...before, turns, complete: false });
    // The last turns are enough, and they must start with the customer.
    let recent = turns.slice(-19);
    if (recent[0].role !== 'user') recent = recent.slice(1);
    try {
      const r = await call(slug, '/assistant', {
        turns: recent,
        cart: now.current.cart.map((l) => ({ product_id: l.offer.id, quantity_milli: l.milli })),
        seen: before.seen,
      });
      if (id !== round.current) return null;
      for (const c of r.changes) now.current.onChange(c.offer, c.quantity_milli);
      if (typeof r.pays_with === 'number') now.current.onPaysWith(r.pays_with);
      if (typeof r.pickup === 'boolean') now.current.onPickup(r.pickup);
      setTalk({
        turns: [...turns, { role: 'assistant', text: r.reply }],
        seen: r.seen,
        complete: r.complete,
      });
      return r;
    } catch (e) {
      if (id !== round.current) return null;
      stop();
      setTalk(before);
      if ((e as CallError).code === 'NETWORK') {
        setText(words);
        setError((e as Error).message);
      } else onFail(words);
      return null;
    }
  }
  async function converse() {
    setError('');
    allowSpeech();
    const id = ++round.current,
      current = () => id === round.current;
    mic.current ??= new Microphone();
    setPhase('listening');
    try {
      await mic.current.open();
    } catch (e) {
      if (!current()) return;
      stop();
      setError(
        (e as Error).name === 'NotAllowedError'
          ? 'Permite el micrófono en tu navegador para hablar, o escribe tu pedido.'
          : 'No se pudo usar el micrófono. Escribe tu pedido.',
      );
      return;
    }
    let unheard = 0;
    while (current()) {
      setPhase('listening');
      setTalking(false);
      const recording = await mic.current!.listen(() => setTalking(true));
      if (!current()) return;
      // Nobody answered: the microphone closes and the button waits.
      if (!recording) return stop();
      setPhase('thinking');
      let words = '';
      try {
        words = (await call(slug, '/assistant/voice', recording)).text;
      } catch (e) {
        if (!current()) return;
        stop();
        setError(
          (e as CallError).code === 'NETWORK'
            ? (e as Error).message
            : 'No pude escucharte. Escribe tu pedido, por favor.',
        );
        return;
      }
      if (!current()) return;
      // Only noise: once it may happen, but the microphone does not stay with a television.
      if (!words) {
        if (++unheard > 1) return stop();
        continue;
      }
      unheard = 0;
      const answer = await ask(words, id);
      if (!answer || !current()) return;
      if (!now.current.muted) {
        setPhase('speaking');
        await say(answer.reply);
      }
      if (current() && answer.complete) return stop();
    }
  }
  function tap() {
    if (phase === 'idle') void converse();
    else if (phase === 'listening') {
      if (talking) mic.current?.finish();
      else stop();
    } else if (phase === 'speaking') hush();
  }
  async function write(event: FormEvent) {
    event.preventDefault();
    const words = text.trim();
    if (!words || phase === 'thinking') return;
    stop();
    setError('');
    setText('');
    const id = round.current;
    if ((await ask(words, id)) && id === round.current) setPhase('idle');
  }
  const voice = canRecord();
  return (
    <section className="ask talk" aria-label="Asistente de compras">
      <div className="log" ref={log} role="log" aria-live="polite">
        <p className="bubble">{GREETING}</p>
        {talk.turns.map((t, i) => (
          <p key={i} className={t.role === 'user' ? 'bubble mine' : 'bubble'}>
            {t.text}
          </p>
        ))}
        {phase === 'thinking' && <p className="bubble wait">Un momento…</p>}
      </div>
      {error && (
        <p className="problem" role="alert">
          {error}
        </p>
      )}
      {voice && (
        <div className="talk-voice">
          <button
            type="button"
            className={phase === 'listening' ? 'main speak on' : 'main speak'}
            disabled={phase === 'thinking'}
            onClick={tap}
          >
            {phase === 'speaking' ? <Square size={20} /> : <Mic size={22} />}
            {phase === 'idle' && talk.turns.length ? 'Seguir hablando' : LABEL[phase]}
          </button>
          <button
            type="button"
            className="mute"
            aria-label={muted ? 'Activar la voz' : 'Silenciar la voz'}
            onClick={() => {
              if (!muted) hush();
              setMuted(!muted);
            }}
          >
            {muted ? <VolumeX size={22} /> : <Volume2 size={22} />}
          </button>
        </div>
      )}
      <form className="talk-write" onSubmit={write}>
        <label htmlFor={box} className="hidden">
          Escribe tu pedido
        </label>
        <input
          id={box}
          value={text}
          maxLength={1000}
          autoComplete="off"
          placeholder={voice ? 'O escríbelo aquí' : 'Una leche y un kilo de frijol'}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          className="mic"
          aria-label="Enviar mensaje"
          disabled={!text.trim() || phase === 'thinking'}
        >
          <Send size={20} />
        </button>
      </form>
      <small>
        Te atiende un asistente con inteligencia artificial. Revisa tu pedido antes de enviarlo.
      </small>
    </section>
  );
}
