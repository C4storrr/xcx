"""Servidor de PRUEBA que imita a Supabase usando un PostgreSQL real (embebido).

Ejecuta el mismo supabase/esquema.sql que usarás en Supabase y atiende las llamadas
/rest/v1/rpc/<funcion> de la app igual que la API de Supabase (como usuario "anon").

Requisitos (una vez):  pip install pixeltable-pgserver "psycopg[binary]"
Uso:
    python pruebas/servidor_simulado.py           -> base vacía
    python pruebas/servidor_simulado.py --demo    -> carga 90 días de ventas de ejemplo
Abre http://localhost:8787 y en Ajustes: URL http://localhost:8787, key "prueba", clave "1234".
POST /__offline alterna el modo "sin internet" (para probar la cola sin conexión).
POST /__lento alterna "señal muy débil": los archivos de la app tardan 8 s en llegar.
POST /__nueva_version simula que se publicó una versión nueva de la app (cambia index.html).
"""
import datetime as dt, decimal, json, os, shutil, sys, tempfile, time, uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import psycopg
import pixeltable_pgserver as pgserver

AQUI = os.path.dirname(os.path.abspath(__file__))
RAIZ = os.path.join(AQUI, '..', 'app')
ESQUEMA = os.path.join(AQUI, '..', 'supabase', 'esquema.sql')
CLAVE = '1234'
CLAVES_PUBLICAS = {'prueba', 'sb_publishable_Prueba123'}   # claves públicas que acepta el servidor de prueba
estado = {'offline': False, 'lento': 0, 'version_prueba': 0}


def preparar_base(con, demo):
    con.execute("do $$ begin create role anon nologin; exception when duplicate_object then null; end $$")
    con.execute("do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$")
    con.execute("grant usage on schema public to anon, authenticated")
    sql = open(ESQUEMA, encoding='utf-8').read()
    con.execute(sql)
    con.execute(sql)                       # se ejecuta dos veces: debe poder repetirse sin errores
    con.execute("alter default privileges in schema public grant select, insert, update, delete on tables to anon")
    con.execute("grant select, insert, update, delete on all tables in schema public to anon, authenticated")
    con.execute("update config set clave_tienda = %s", (CLAVE,))
    if demo:
        sys.path.insert(0, os.path.join(AQUI, '..', 'analisis'))
        from generar_datos_demo import generar
        datos = generar()
        for p in datos['productos']:
            con.execute("select guardar_producto(%s, %s, %s, %s::numeric)",
                        (CLAVE, p['codigo'], p['nombre'], p['precio']))
            con.execute("update productos set stock = %s where codigo = %s", (p['stock_inicial'], p['codigo']))
        for v in datos['ventas']:
            con.execute("select registrar_venta(%s, %s::jsonb)", (CLAVE, json.dumps(v)))
        n = con.execute("select count(*) from ventas").fetchone()[0]
        print(f'Datos demo cargados: {n} ventas ({datos["meta"]["inicio"]} a {datos["meta"]["fin"]})', flush=True)
    else:
        # dos productos de ejemplo para poder probar una venta enseguida
        for codigo, nombre, precio, stock in [('7501055363063', 'Refresco cola 600ml', 18.5, 24),
                                              ('7501000111206', 'Galletas Marías', 15, None)]:
            con.execute("select guardar_producto(%s, %s, %s, %s::numeric)", (CLAVE, codigo, nombre, precio))
            if stock is not None:
                con.execute("update productos set stock = %s where codigo = %s", (stock, codigo))


def a_json(o):
    if isinstance(o, decimal.Decimal): return float(o)
    if isinstance(o, (dt.datetime, dt.date)): return o.isoformat()
    if isinstance(o, uuid.UUID): return str(o)
    raise TypeError(type(o))


class Firma:
    """Nombres y tipos de los parámetros de entrada de una función (para llamarla con argumentos con nombre)."""
    cache = {}

    @classmethod
    def de(cls, con, fn):
        if fn not in cls.cache:
            fila = con.execute("""
                select proargnames, proargmodes::text[], proallargtypes::regtype[]::text[],
                       proargtypes::regtype[]::text[], proretset
                  from pg_proc where proname = %s and pronamespace = 'public'::regnamespace""", (fn,)).fetchone()
            if not fila:
                return None
            nombres, modos, todos, entrada, conjunto = fila
            if modos:
                tipos = {n: t for n, m, t in zip(nombres, modos, todos) if m in ('i', 'b')}
            else:
                tipos = dict(zip(nombres or [], entrada))
            cls.cache[fn] = (tipos, conjunto)
        return cls.cache[fn]


class H(SimpleHTTPRequestHandler):
    con = None

    def __init__(self, *a, **k):
        super().__init__(*a, directory=RAIZ, **k)

    def log_message(self, *a):
        pass

    def responder(self, code, datos):
        b = json.dumps(datos, default=a_json).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'apikey, authorization, content-type')
        self.end_headers()

    def do_POST(self):
        ruta = urlparse(self.path).path
        if ruta == '/__offline':
            estado['offline'] = not estado['offline']
            return self.responder(200, estado)
        if ruta == '/__lento':
            estado['lento'] = 0 if estado['lento'] else 8
            return self.responder(200, estado)
        if ruta == '/__nueva_version':
            estado['version_prueba'] += 1
            return self.responder(200, estado)
        if not ruta.startswith('/rest/v1/rpc/'):
            return self.responder(404, {'message': 'no existe'})
        if estado['offline']:
            self.close_connection = True
            self.connection.close()
            return
        if not self.headers.get('apikey'):
            return self.responder(401, {'message': 'No API key found in request'})
        if self.headers.get('apikey') not in CLAVES_PUBLICAS:         # como Supabase con una clave mal copiada
            return self.responder(401, {'message': 'Invalid API key', 'hint': 'Double check your Supabase `anon` or `service_role` API key.'})
        n = int(self.headers.get('Content-Length') or 0)
        params = json.loads(self.rfile.read(n) or b'{}')
        fn = ruta.rsplit('/', 1)[1]
        with H.bloqueo:
            firma = Firma.de(H.con, fn)
            if not firma or fn.startswith('_'):
                return self.responder(404, {'code': 'PGRST202', 'message': f'Could not find the function public.{fn}'})
            tipos, conjunto = firma
            if set(params) - set(tipos):
                return self.responder(404, {'code': 'PGRST202', 'message': f'Parámetros desconocidos para {fn}'})
            args, valores = [], []
            for nombre, valor in params.items():
                if isinstance(valor, (dict, list)) and tipos[nombre] in ('jsonb', 'json'):
                    valor = json.dumps(valor)
                args.append(f'{nombre} => %s::{tipos[nombre]}')
                valores.append(valor)
            sql = (f'select * from {fn}(' if conjunto else f'select {fn}(') + ', '.join(args) + ')'
            try:
                with H.con.transaction():
                    H.con.execute('set local role anon')        # mismos permisos que la app en Supabase
                    cur = H.con.execute(sql, valores)
                    if conjunto:
                        cols = [d.name for d in cur.description]
                        datos = [dict(zip(cols, f)) for f in cur.fetchall()][:1000]   # Supabase corta en 1000
                    else:
                        datos = cur.fetchone()[0]
                return self.responder(200, datos)
            except psycopg.Error as e:
                code = e.sqlstate or ''
                status = 403 if code.startswith('28') or code == '42501' else 400 if code[:2] in ('22', '23', 'P0') else 500
                return self.responder(status, {'code': code, 'message': (e.diag.message_primary or str(e))})

    def do_GET(self):
        if self.path == '/__estado':
            with H.bloqueo:
                c = H.con
                return self.responder(200, {
                    'ventas': c.execute('select count(*) from ventas').fetchone()[0],
                    'productos': {r[0]: {'nombre': r[1], 'precio': r[2], 'stock': r[3], 'tiene_foto': r[4],
                                         'foto_version': r[5]}
                                  for r in c.execute('select codigo, nombre, precio, stock, tiene_foto, foto_version from productos')},
                    'fotos': {r[0]: r[1] for r in c.execute('select codigo, length(foto) from producto_fotos')},
                    **estado})
        if estado['lento']:
            time.sleep(estado['lento'])           # señal muy débil
        ruta = urlparse(self.path).path
        if estado['version_prueba'] and ruta in ('/', '/index.html'):
            # versión "nueva" de la app: index.html con una marca, siempre completo (sin 304)
            html = open(os.path.join(RAIZ, 'index.html'), encoding='utf-8').read().replace(
                '<head>', f'<head>\n  <meta name="version-prueba" content="{estado["version_prueba"]}">', 1).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(html)))
            self.end_headers()
            self.wfile.write(html)
            return
        return super().do_GET()


if __name__ == '__main__':
    import threading
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    puerto = int(args[0]) if args else 8787
    carpeta = tempfile.mkdtemp(prefix='caja-pg-')
    print('Iniciando PostgreSQL de prueba…', flush=True)
    srv = pgserver.get_server(carpeta, cleanup_mode='stop')
    H.con = psycopg.connect(srv.get_uri(), autocommit=True)
    H.bloqueo = threading.Lock()
    preparar_base(H.con, '--demo' in sys.argv)
    import socket

    class ServidorV6(ThreadingHTTPServer):
        address_family = socket.AF_INET6

    # "localhost" puede resolverse a IPv4 o IPv6 según el navegador: se escucha en ambos (solo en esta PC)
    servidores = [ThreadingHTTPServer(('127.0.0.1', puerto), H)]
    try:
        servidores.append(ServidorV6(('::1', puerto), H))
    except OSError:
        pass
    for s in servidores[1:]:
        threading.Thread(target=s.serve_forever, daemon=True).start()
    print('Servidor de prueba en http://localhost:%d' % puerto, flush=True)
    try:
        servidores[0].serve_forever()
    finally:
        H.con.close()
        shutil.rmtree(carpeta, ignore_errors=True)
