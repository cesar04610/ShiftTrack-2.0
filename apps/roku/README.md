# App Roku: pantalla de promociones de Mostrador

Pasa en una tele Roku las imágenes y los videos de **Promociones** de la sucursal y muestra encima, con sonido, el número de cada pedido en línea nuevo. Usa la misma conexión que la página `/tv` (`/api/v1/screen`), sin cambios en el servidor. Necesita la rama `claude/pantalla-promociones` en el servidor al que se conecta.

## Uso

1. Abre la app. Muestra un código de seis números, válido 15 minutos.
2. En Mostrador, **Promociones › Televisiones**, escríbelo. La tele lo recuerda al apagarse.
3. **Probar aviso** muestra uno sin hacer un pedido. **Desvincular** la deja otra vez con un código.

La app hay que abrirla después de encender la tele. Sin Internet sigue con lo que ya descargó, también al abrirla.

## Instalar

```powershell
python herramientas\empaquetar.py
powershell -ExecutionPolicy Bypass -File .\herramientas\instalar.ps1 -Tele 192.168.0.7
```

La contraseña de `rokudev` se escribe en la terminal y no se guarda. Una tele solo admite una app de desarrollador a la vez.

Para un Mostrador de prueba: `python herramientas\empaquetar.py --servidor http://IP:8080` crea `salida\promociones-prueba.zip`. El vínculo de un servidor no se usa en otro.

## Partes

- `app/components/SyncTask`: vincula y pregunta cada 10 segundos.
- `app/components/DownloadTask`: guarda una copia de cada archivo en `cachefs:` (la tele puede borrarla si le falta espacio; se descarga otra vez).
- `app/components/MainScene`: carrusel, avisos y sonido.
- `app/source/main.brs`: evita el protector de pantalla.
- `herramientas/sonido.py`: genera `pedido.wav`.
- `app/source/config.json`: dirección de Mostrador.
