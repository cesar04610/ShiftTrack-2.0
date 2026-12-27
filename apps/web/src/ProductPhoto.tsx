import { useEffect, useRef, useState } from 'react';
import { Camera, Images, Trash2 } from 'lucide-react';
import { request } from './api';
import type { Prepared } from './photo/prepare';

// The products of the branch that have a photo, by id. Not part of the catalog on the device: it is
// asked when a screen that shows photos opens, and without Internet there are none.
export function useProductPhotos(branchId: string, online: boolean) {
  const [photos, setPhotos] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!online) return;
    let current = true;
    request(`/products/photos?branch_id=${branchId}`)
      .then((r) => current && setPhotos(r.photos))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [branchId, online]);
  const setPhoto = (id: string, photo: string | null) =>
    setPhotos(({ [id]: _, ...rest }) => (photo ? { ...rest, [id]: photo } : rest));
  return { photos, setPhoto };
}

// Takes or picks a photo and shows how it will look. `value` is what will be saved.
export default function ProductPhoto({
  saved,
  value,
  disabled,
  onChange,
  onRemove,
  onBusy,
}: {
  saved: string | null;
  value: Blob | null;
  disabled: boolean;
  onChange: (photo: Blob | null) => void;
  onRemove?: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const [prepared, setPrepared] = useState<Prepared | null>(null),
    [working, setWorking] = useState(false),
    [slow, setSlow] = useState(false),
    [error, setError] = useState(''),
    [url, setUrl] = useState('');
  const camera = useRef<HTMLInputElement>(null),
    gallery = useRef<HTMLInputElement>(null),
    alive = useRef(true);
  const touch = matchMedia('(pointer: coarse)').matches;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!value) {
      setPrepared(null);
      return setUrl('');
    }
    const next = URL.createObjectURL(value);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [value]);
  async function take(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setWorking(true);
    onBusy(true);
    setSlow(false);
    setError('');
    const timer = setTimeout(() => alive.current && setSlow(true), 6000);
    try {
      const { preparePhoto } = await import('./photo/prepare');
      const next = await preparePhoto(file);
      if (!alive.current) return;
      setPrepared(next);
      onChange(next.cut && next.reliable ? next.cut : next.plain);
    } catch {
      if (alive.current)
        setError('No se pudo abrir esa imagen. Toma la foto otra vez o elige otra.');
    } finally {
      clearTimeout(timer);
      if (alive.current) {
        setWorking(false);
        onBusy(false);
      }
    }
  }
  const image = url || saved;
  const picker = (ref: typeof camera, label: string, direct: boolean) => (
    <input
      ref={ref}
      type="file"
      accept="image/*"
      capture={direct ? 'environment' : undefined}
      hidden
      aria-label={label}
      onChange={(e) => void take(e.currentTarget)}
    />
  );
  return (
    <div className="product-photo" role="group" aria-label="Foto del producto">
      <div className="product-photo-view">
        {working ? (
          <span role="status">Mejorando la foto…</span>
        ) : image ? (
          <img src={image} alt="Foto del producto" />
        ) : (
          <span>Sin foto</span>
        )}
      </div>
      <div className="product-photo-side">
        {picker(camera, 'Tomar foto del producto', true)}
        {picker(gallery, 'Elegir foto del producto', false)}
        <div className="product-photo-buttons">
          {touch && (
            <button
              type="button"
              className="secondary"
              disabled={disabled || working}
              onClick={() => camera.current?.click()}
            >
              <Camera size={18} /> {image ? 'Tomar otra' : 'Tomar foto'}
            </button>
          )}
          <button
            type="button"
            className="secondary"
            disabled={disabled || working}
            onClick={() => gallery.current?.click()}
          >
            <Images size={18} /> {touch ? 'Galería' : image ? 'Cambiar foto' : 'Agregar foto'}
          </button>
          {!working && (value || (saved && onRemove)) && (
            <button
              type="button"
              className="secondary"
              disabled={disabled}
              onClick={() => (value ? onChange(null) : onRemove!())}
            >
              <Trash2 size={18} /> {value ? 'Descartar' : 'Quitar foto'}
            </button>
          )}
        </div>
        {value && prepared?.cut && (
          <div className="product-photo-choice" role="radiogroup" aria-label="Fondo de la foto">
            {([prepared.cut, prepared.plain] as const).map((option, i) => (
              <label key={i}>
                <input
                  type="radio"
                  checked={value === option}
                  disabled={disabled}
                  onChange={() => onChange(option)}
                />
                {i ? 'Con fondo' : 'Sin fondo'}
              </label>
            ))}
          </div>
        )}
        {working && slow && (
          <small>
            La primera vez tarda más: se descarga lo necesario para quitar el fondo (unos 8 MB).
          </small>
        )}
        {value && prepared && !(prepared.cut && prepared.reliable) && (
          <small>
            {prepared.cut
              ? 'No quedó claro dónde termina el producto, por eso se dejó el fondo. Sale mejor si se ve completo y con luz.'
              : 'No se pudo quitar el fondo de esta foto. Puedes guardarla así o tomar otra.'}
          </small>
        )}
        {!image && !working && !error && (
          <small>Que se vea el producto completo. El fondo se quita solo.</small>
        )}
        {error && (
          <small className="product-photo-error" role="alert">
            {error}
          </small>
        )}
      </div>
    </div>
  );
}
