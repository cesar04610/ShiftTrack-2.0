"""Arma el .zip que se instala en la tele.

    python herramientas/empaquetar.py                              -> tienda real
    python herramientas/empaquetar.py --servidor http://IP:8080    -> Mostrador de prueba
"""
import argparse, json, pathlib, zipfile

root = pathlib.Path(__file__).resolve().parent.parent
app = root / "app"
options = argparse.ArgumentParser()
options.add_argument("--servidor")
server = options.parse_args().servidor
out = root / "salida" / ("promociones-prueba.zip" if server else "promociones.zip")
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(p for p in app.rglob("*") if p.is_file()):
        name = f.relative_to(app).as_posix()
        data = f.read_bytes()
        if name == "source/config.json" and server:
            data = json.dumps({"server": server.rstrip("/")}).encode()
        if name == "manifest" and server:
            data = data.replace(b"title=Promociones Mostrador", b"title=Promociones PRUEBA", 1)
        z.writestr(name, data)
print(out)
