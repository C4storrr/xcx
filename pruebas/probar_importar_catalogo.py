"""
Prueba de herramientas/importar_catalogo.py sin tocar ninguna tienda real.

    python pruebas/probar_importar_catalogo.py

Levanta una tienda Ecometri falsa (categorías, API con páginas y fotos) y el servidor de prueba de la app
(PostgreSQL real con esquema.sql). Comprueba:
  1. bajar: recorre categorías y páginas, limpia y valida códigos, quita repetidos, inactivos y lo que
     no es de tienda de barrio, y escribe un CSV que Excel abre bien.
  2. El CSV editado en Excel (con ';', otra codificación y precios como "2.800") se lee bien.
  3. subir --prueba no sube nada.
  4. subir crea los productos con su foto (JPEG de máximo 400 px, igual que la app).
  5. Repetir es seguro: no duplica, no cambia tus precios, no vuelve a subir fotos.
  6. --actualizar cambia nombre y precio; clave equivocada o clave secreta se rechazan.
"""
import base64, csv, io, json, os, subprocess, sys, threading, time, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image

AQUI = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(AQUI, '..', 'herramientas', 'importar_catalogo.py')
P_TIENDA, P_APP = 8796, 8795
CARPETA = os.path.join(AQUI, '_tmp_importacion')
fallos = 0


def revisar(cond, msg):
    global fallos
    print(('  OK   ' if cond else '  FALLA') + ' ' + msg, flush=True)
    if not cond:
        fallos += 1


def prod(codigo, nombre, precio, foto='a.png', activo=1, oferta=0):
    return {'id': codigo, 'name': nombre, 'sku': codigo, 'price': precio, 'discount_price': oferta, 'active': activo,
            'product_images': [{'picture_url': foto, 'order': 0}] if foto else []}


CATEGORIAS = {
    'snacks': ('SNACKS', [
        prod('7702189056047', 'PAPA MARGARITA POLLO*36', 2500),
        prod(' 7702011208996', 'CHOCOLATINA JET*12G', 1000, 'b.jpg'),            # con espacio al inicio
        prod('7702090000054', 'MANI SAL*40G', 1200),                            # se borrará en "Excel"
        prod('7702090000061', 'SNACK IMPORTADO GOURMET*500G', 30000),            # no es de tienda de barrio
        prod('123', 'SIN CODIGO VALIDO', 1000),
        prod('7702189056048', 'DIGITO DE CONTROL MALO', 1000),
        prod('7702090000078', 'PAPAS INACTIVAS', 1000, activo=0),
    ]),
    'bebidas-y-refrescos': ('BEBIDAS Y REFRESCOS', [
        prod('7702189056047', 'PAPA MARGARITA POLLO*36', 2500),                 # repetido en otra categoría
        prod('7501055363063', 'GASEOSA COLA*600ML', 3000),                      # ya está en la app con otro precio
        prod('7702090000016', 'AGUA*600ML', 1500, foto=None, oferta=1200),       # sin foto, con oferta
    ]),
    'electrodomesticos': ('ELECTRODOMESTICOS', [prod('7702090000023', 'LICUADORA', 120000)]),
    'descuentos-y-ofertas': ('DESCUENTOS', [prod('7702090000030', 'SOLO EN OFERTAS', 1000)]),
}


def png_con_transparencia():
    img = Image.new('RGBA', (1000, 800), (0, 0, 0, 0))
    for x in range(200, 800):
        for y in range(200, 600):
            img.putpixel((x, y), (200, 30, 30, 255))
    b = io.BytesIO(); img.save(b, 'PNG'); return b.getvalue()


def jpg():
    b = io.BytesIO(); Image.new('RGB', (600, 900), (30, 120, 200)).save(b, 'JPEG'); return b.getvalue()


FOTOS = {'a.png': png_con_transparencia(), 'b.jpg': jpg()}
PEDIDOS = []


class TiendaFalsa(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def responder(self, codigo, cuerpo, tipo):
        self.send_response(codigo)
        self.send_header('Content-Type', tipo)
        self.end_headers()
        self.wfile.write(cuerpo)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = dict(urllib.parse.parse_qsl(u.query))
        PEDIDOS.append(self.headers.get('User-Agent', ''))
        if u.path == '/573122721858/':
            links = ''.join(f'<a href="/573122721858/collections/{s}/">{s}</a>' for s in CATEGORIAS)
            return self.responder(200, f'<html><body>{links}</body></html>'.encode(), 'text/html')
        if u.path == '/api/v1/store/tiendaprueba/products':
            if 'collection' in q:
                nombre, lista = CATEGORIAS[q['collection']]
            else:
                nombre, lista = 'Todo', [p for _, l in CATEGORIAS.values() for p in l] + [prod('7702090000047', 'SIN CATEGORIA', 900)]
            o, n = int(q.get('offset', 0)), int(q.get('limit', 12))
            datos = {'name': nombre, 'total_products': len(lista), 'products': lista[o:o + n]}
            return self.responder(200, json.dumps(datos).encode(), 'application/json')
        if u.path.startswith('/fotos/'):
            f = FOTOS.get(u.path.rsplit('/', 1)[1])
            return self.responder(200, f, 'image/png' if u.path.endswith('png') else 'image/jpeg') if f else \
                self.responder(404, b'no', 'text/plain')
        self.responder(404, b'no', 'text/plain')


def correr(*args, entrada=None):
    r = subprocess.run([sys.executable, SCRIPT, *args], capture_output=True, text=True, encoding='utf-8',
                       input=entrada, env=dict(os.environ, PYTHONIOENCODING='utf-8'), timeout=180)
    return r.returncode, r.stdout + r.stderr


def estado_app():
    with urllib.request.urlopen(f'http://127.0.0.1:{P_APP}/__estado', timeout=5) as r:
        return json.load(r)


def rpc(fn, **params):
    params['p_clave'] = '1234'
    req = urllib.request.Request(f'http://127.0.0.1:{P_APP}/rest/v1/rpc/{fn}', json.dumps(params).encode(),
                                 {'apikey': 'prueba', 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.load(r)


def main():
    import shutil
    shutil.rmtree(CARPETA, ignore_errors=True)
    tienda = ThreadingHTTPServer(('127.0.0.1', P_TIENDA), TiendaFalsa)
    threading.Thread(target=tienda.serve_forever, daemon=True).start()
    print('Iniciando servidor de prueba de la app (PostgreSQL real)…', flush=True)
    app = subprocess.Popen([sys.executable, '-u', os.path.join(AQUI, 'servidor_simulado.py'), str(P_APP)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f'http://127.0.0.1:{P_TIENDA}'
    conexion = ['--url', f'http://127.0.0.1:{P_APP}', '--clave-publica', 'prueba', '--clave-tienda', '1234']
    try:
        fin = time.time() + 90
        while time.time() < fin:
            try:
                estado_app(); break
            except Exception:
                time.sleep(0.5)

        print('\n1. Bajar el catálogo')
        cod, salida = correr('bajar', '--carpeta', CARPETA, '--tienda', 'tiendaprueba', '--pausa', '0', '--por-pagina', '2',
                             '--base-tienda', base, '--base-api', base + '/api/v1/store', '--base-fotos', base + '/fotos')
        revisar(cod == 0, 'termina sin errores' + ('' if cod == 0 else ':\n' + salida))
        ruta = os.path.join(CARPETA, 'catalogo.csv')
        with open(ruta, 'rb') as f:
            crudo = f.read()
        revisar(crudo.startswith(b'\xef\xbb\xbf') and b';' in crudo.splitlines()[0], 'CSV con BOM y ";" para que Excel lo abra bien')
        filas = list(csv.DictReader(io.StringIO(crudo.decode('utf-8-sig')), delimiter=';'))
        codigos = [f['codigo'] for f in filas]
        revisar(sorted(codigos) == sorted(['7702189056047', '7702011208996', '7702090000054', '7501055363063', '7702090000016']),
                f'solo productos válidos, activos, sin repetir y de tienda de barrio: {codigos}')
        with open(os.path.join(CARPETA, 'fuera_del_perfil.csv'), encoding='utf-8-sig') as f:
            fuera = f.read()
        revisar('SNACK IMPORTADO GOURMET' in fuera and 'LICUADORA' in fuera and 'SIN CATEGORIA' in fuera,
                'lo que no es de tienda de barrio queda en fuera_del_perfil.csv, por si quieres recuperar algo')
        revisar('7702090000023' not in codigos, 'no incluye electrodomésticos')
        revisar('7702090000030' not in codigos, 'la categoría "descuentos y ofertas" no se usa como categoría')
        papas = next(f for f in filas if f['codigo'] == '7702189056047')
        revisar(papas['precio'] == '2500' and papas['categoria'] == 'SNACKS' and papas['foto_url'].endswith('/fotos/a.png'),
                'papas: precio 2500, categoría SNACKS y su foto')
        agua = next(f for f in filas if f['codigo'] == '7702090000016')
        revisar(agua['precio_oferta'] == '1200' and agua['foto_url'] == '', 'guarda el precio de oferta; sin foto queda vacío')
        revisar(os.path.exists(os.path.join(CARPETA, 'descartados.csv')), 'los códigos inválidos quedan en descartados.csv')
        cod, salida = correr('bajar', '--carpeta', CARPETA + '_todo', '--perfil', 'todo', '--tienda', 'tiendaprueba', '--pausa', '0',
                             '--base-tienda', base, '--base-api', base + '/api/v1/store', '--base-fotos', base + '/fotos')
        with open(os.path.join(CARPETA + '_todo', 'catalogo.csv'), encoding='utf-8-sig') as f:
            todo = f.read()
        shutil.rmtree(CARPETA + '_todo', ignore_errors=True)
        revisar(cod == 0 and 'SNACK IMPORTADO GOURMET' in todo and 'SIN CATEGORIA' in todo, 'con --perfil todo baja el catálogo completo')
        revisar(all(a.startswith('caja-importador') for a in PEDIDOS), 'se identifica con un nombre genérico, sin datos personales')

        print('\n2. Editar en Excel (separador ";", codificación de Windows, precio "2.800")')
        filas = [f for f in filas if f['codigo'] != '7702090000054']                 # borra una fila
        for f in filas:
            if f['codigo'] == '7702189056047':
                f['precio'] = '2.800'
        with open(ruta, 'w', encoding='cp1252', newline='') as f:
            w = csv.DictWriter(f, list(filas[0].keys()), delimiter=';')
            w.writeheader(); w.writerows(filas)

        print('\n3. Prueba sin subir')
        antes = estado_app()['productos']
        cod, salida = correr('subir', '--csv', ruta, '--prueba')
        revisar(cod == 0 and 'no se subió nada' in salida, 'la prueba termina y avisa que no subió nada')
        revisar(estado_app()['productos'] == antes, 'la base de datos no cambió')
        revisar(len(os.listdir(os.path.join(CARPETA, 'fotos'))) == 3, 'deja las 3 fotos preparadas para no volver a bajarlas')

        print('\n4. Subir')
        cod, salida = correr('subir', '--csv', ruta, *conexion)
        revisar(cod == 0, 'termina sin errores' + ('' if cod == 0 else ':\n' + salida))
        p = estado_app()['productos']
        revisar(p.get('7702189056047', {}).get('precio') in (2800, 2800.0, '2800.00'), f'precio editado en Excel: {p.get("7702189056047")}')
        revisar(p.get('7702189056047', {}).get('nombre') == 'PAPA MARGARITA POLLO*36', 'nombre correcto')
        revisar(p.get('7702011208996', {}).get('tiene_foto') is True, 'el producto queda con foto')
        revisar(p.get('7702090000016', {}).get('tiene_foto') is False, 'el que no tenía foto queda sin foto')
        revisar(p['7501055363063']['nombre'] == 'Refresco cola 600ml' and float(p['7501055363063']['precio']) == 18.5,
                'un producto que ya tenías NO cambia de nombre ni de precio')
        revisar('7702090000054' not in p, 'la fila borrada en Excel no se sube')
        fotos = rpc('obtener_fotos', p_codigos=['7702189056047', '7702011208996', '7501055363063'])
        por = {f['codigo']: f['foto'] for f in fotos}
        revisar(set(por) == {'7702189056047', '7702011208996', '7501055363063'}, 'las 3 fotos están en la base de datos')
        img = Image.open(io.BytesIO(base64.b64decode(por['7702189056047'].split(',', 1)[1])))
        revisar(img.format == 'JPEG' and max(img.size) == 400, f'foto en JPEG de 400 px como la app ({img.format} {img.size})')
        revisar(img.getpixel((5, 5)) >= (245, 245, 245), 'el fondo transparente queda blanco')

        print('\n5. Repetir es seguro')
        version = p['7702189056047'].get('foto_version')
        cod, salida = correr('subir', '--csv', ruta, *conexion)
        p2 = estado_app()['productos']
        revisar(cod == 0 and 'Nuevos: 0' in salida and 'Fotos por subir: 0' in salida, 'la segunda vez no hay nada nuevo')
        revisar(p2['7702189056047'].get('foto_version') == version, 'no vuelve a subir fotos')
        revisar(len(p2) == len(p), 'no duplica productos')

        print('\n6. Actualizar y errores')
        cod, salida = correr('subir', '--csv', ruta, '--actualizar', '--sin-fotos', *conexion)
        revisar(float(estado_app()['productos']['7501055363063']['precio']) == 3000, 'con --actualizar cambia el precio de uno que ya tenías')
        cod, salida = correr('subir', '--csv', ruta, '--url', f'http://127.0.0.1:{P_APP}', '--clave-publica', 'prueba', '--clave-tienda', 'mala')
        revisar(cod != 0 and 'Clave de la tienda incorrecta' in salida, 'clave de la tienda equivocada: se avisa y no sube nada')
        cod, salida = correr('subir', '--csv', ruta, '--url', f'http://127.0.0.1:{P_APP}', '--clave-publica', 'sb_secret_xyz', '--clave-tienda', '1234')
        revisar(cod != 0 and 'SECRETA' in salida, 'la clave secreta se rechaza')
    finally:
        app.terminate()
        tienda.shutdown()
        shutil.rmtree(CARPETA, ignore_errors=True)
    print('\n' + ('TODO CORRECTO' if not fallos else f'{fallos} FALLA(S)'))
    sys.exit(1 if fallos else 0)


if __name__ == '__main__':
    main()
