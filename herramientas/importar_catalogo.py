"""
Importa productos (código de barras, nombre, precio y foto) desde una tienda en línea hecha con
Ecometri y los sube a la base de datos de la app, igual que si se hubieran dado de alta desde un celular.

Se hace en dos pasos, para que puedas revisar antes de subir:

  1) Bajar el catálogo a un archivo que se abre en Excel (no baja fotos todavía, tarda unos minutos):

       python herramientas/importar_catalogo.py bajar

     Crea  importacion/catalogo.csv  con:  codigo;nombre;precio;categoria;precio_oferta;foto_url
     Por defecto deja solo lo de una tienda de barrio no muy grande (unos 3.000 productos); lo demás
     queda en importacion/fuera_del_perfil.csv. Con --perfil todo baja el catálogo completo.
     Opcional:  --categorias snacks,bebidas-y-refrescos   --codigos mis_codigos.txt

  2) Abre el archivo en Excel: borra las filas que no vendes y cambia los precios por los tuyos.
     Guárdalo como CSV.

  3) Subir a tu base de datos (baja cada foto, la reduce a 400 px como la app y la sube):

       python herramientas/importar_catalogo.py subir --url https://xxxx.supabase.co --clave-publica sb_publishable_...

     Te pide la clave de la tienda (no se muestra al escribirla).
     Con --prueba hace todo menos subir, y dice cuánto espacio ocuparían las fotos.

Seguro de repetir: los productos que ya están en tu base de datos NO se tocan (ni nombre ni precio),
salvo que uses --actualizar. Solo se les pone foto si no tenían.

Se necesita:  pip install pillow
"""
import argparse, base64, csv, getpass, io, json, os, re, sys, time, unicodedata, urllib.error, urllib.parse, urllib.request

# ---------------------------------------------------------------- configuración de la tienda de origen
TIENDA = 'supermercadomercafacil'                       # nombre de la tienda en Ecometri
TELEFONO = '573122721858'                               # número que va en sus direcciones
BASE_TIENDA = f'https://{TIENDA}.ecometri.shop'         # sin "www": con www el certificado no coincide
BASE_API = 'https://apiv2.ecometri.shop/api/v1/store'
BASE_FOTOS = 'https://d1b50uin55dq3m.cloudfront.net/fit-in/400x400'
CATEGORIAS_IGNORADAS = {'descuentos-y-ofertas'}         # no es una categoría de verdad: mezcla de todo

AGENTE = 'caja-importador/1.0 (catalogo interno de una tienda)'
LADO_FOTO = 400                                         # igual que la app
CALIDAD_JPEG = 70                                       # igual que la app (0.7)
KB_POR_FOTO = 15                                        # medido con fotos reales de la tienda (≈13 KB)
MAX_FOTO = 600000                                       # límite de guardar_foto en esquema.sql
COLUMNAS = ['codigo', 'nombre', 'precio', 'categoria', 'precio_oferta', 'foto_url']

# ---------------------------------------------------------------- perfil "tienda de barrio"
# Deja lo que suele vender una tienda de barrio no muy grande y quita lo de supermercado grande:
# mayoreo (pacas, arrobas, displays, combos), productos especiales o importados, tamaños muy grandes
# y precios altos. Todo lo que queda fuera se guarda en fuera_del_perfil.csv, por si quieres recuperar algo.
# Puedes ajustar las listas: son palabras sin tildes, en mayúsculas.
CATEGORIAS_FUERA = {'ELECTRODOMESTICOS'}
TOPE_PRECIO = {'LICORES Y CIGARRILLOS': 70000}
TOPE_GENERAL = 30000
TOPE_TAMANO = 5000          # gramos o mililitros
MAYOREO = re.compile(r'\b(ARROBA|BULTO|PACA|DISPLAY|COMBO|KIT|FARDO|SIX ?PACK|PAGUE|LLEVE|GRATIS|OBSEQUIO|ANCHETA)\b'
                     r'|\*\s*\d+\s*(PAQUETES|SOBRES|UNIDADES|UND|UN)\b|\bCAJA\s*\*\s*\d{2,}\b|\bX\s?(1[0-9]|[2-9]\d)\b(?!\s*(G|GR|ML|CM|MTS|M)\b)'
                     r'|\*\s*\d+\s*\*\s*\d+')
ESPECIAL = re.compile(r'\b(ORGANIC[OA]?|KETO|GLUTEN|GOURMET|VEGAN[OA]?|PROTEIN[A]?|ALMENDRAS?|QUINUA|CHIA|STEVIA|ZERO LACTOSA|IMPORTAD[OA])\b')
TAMANO = re.compile(r'(\d+(?:[.,]\d+)?)\s*(KG|KL|KILOS?|GRS?|G|ML|CC|LTS?|LITROS?|L)\b')
def tamano(nombre):
    mayor = 0
    for n, u in TAMANO.findall(nombre):
        n = float(n.replace(',', '.'))
        if u in ('KG', 'KL', 'KILO', 'KILOS', 'L', 'LT', 'LTS', 'LITRO', 'LITROS'):
            n *= 1000
        mayor = max(mayor, n)
    return mayor
def motivo_fuera(nombre, categoria, precio):
    n = nombre.upper()
    if categoria in CATEGORIAS_FUERA: return 'categoría'
    if n.startswith('.'): return 'mayoreo'
    if MAYOREO.search(n): return 'mayoreo'
    if ESPECIAL.search(n): return 'especial'
    if precio > TOPE_PRECIO.get(categoria, TOPE_GENERAL): return 'precio'
    if precio <= 0: return 'precio'
    if tamano(n) > TOPE_TAMANO: return 'tamaño'
    return ''

def sin_acentos(t):
    return ''.join(c for c in unicodedata.normalize('NFD', t) if unicodedata.category(c) != 'Mn').upper()
# categoría -> (precio máximo, palabras de lo que sí vende una tienda de barrio)
BASICOS = {
    'SNACKS': (8000, 'PAPA PAPAS PLATANITO PLATANITOS CHITO CHITOS TODITO DORITOS CHEETOS NATUCHIPS TOSTACOS BOLITAS MANI '
                     'GOMITAS GOMA CHOCOLATINA JET BOMBON BOMBONES CHICLE CHICLES TRIDENT BARRILETE COFFEE DELIGHT SNICKERS '
                     'CHOCORAMO GALA BIANCHI SUPERCOCO MASMELOS CHUPETA BON YURT TOSTADITO CHICHARRON CHOKIS ROSQUITAS FRITO TROCIPOLLO CHOCOLATE BURBUJA BOCADILLO'),
    'BEBIDAS Y REFRESCOS': (9000, 'GASEOSA COCACOLA COCA COLA POSTOBON PEPSI COLOMBIANA MANZANA AGUA CRISTAL BRISA JUGO HIT TUTTI FRUTTI '
                                  'PONY MALTA SPEED VIVE 100 RED BULL MONSTER GATORADE POWERADE SPORADE TE HATSU SUNTEA CUATRO BIG QUATRO SPRITE SODA FRESCOLA AVENA'),
    'LACTEOS - HUEVOS Y REFRIGERADOS': (22000, 'LECHE HUEVO HUEVOS CUBETA QUESO KUMIS YOGURT YOGUR ALPINITO MANTEQUILLA MARGARINA '
                                               'AREQUIPE AREPA AREPAS BON YURT AVENA CREMA LECHE KLIM GELATINA SALCHICHA HIELO CUAJADA FINA'),
    'DESPENSA': (20000, 'ARROZ AZUCAR PANELA SAL ACEITE FRIJOL LENTEJA ARVEJA GARBANZO PASTA ESPAGUETI SPAGHETTI SPAGUETTI FIDEO CONCHA CONCHITAS MACARRON '
                        'HARINA ATUN SARDINA SARDINAS CAFE TINTO CHOCOLATE CORONA LUKER AVENA MAIZENA FECULA SALSA MAYONESA TOMATE KETCHUP MOSTAZA '
                        'CALDO RICOSTILLA MAGGI COLOR COMINO PIMIENTA COLOREY ADOBO LECHE POLVO MILO TOSH QUAKER CEREAL HOJUELAS BOCADILLO PANELITA '
                        'VINAGRE LIMONADA BICARBONATO POLVO HORNEAR FRUCO SOPA MAIZ'),
    'HOGAR Y LIMPIEZA': (16000, 'JABON DETERGENTE FAB ARIEL REY ROMA DERSA SUAVIZANTE SUAVITEL BLANQUEADOR LIMPIDO CLOROX LAVALOZA AXION '
                                'ESPONJA SABRA BRILLO BON BRIL PAPEL HIGIENICO SERVILLETA SERVILLETAS BOLSA BOLSAS BASURA VELA VELAS FOSFOROS '
                                'PILAS PILA ENCENDEDOR INSECTICIDA RAID BAYGON AMBIENTADOR MULTIUSOS FABULOSO LIMPIAPISOS TRAPERO ESCOBA COPAS VASOS PLATOS DESECHABLES ALUMINIO VINIPEL'),
    'CUIDADO PERSONAL': (16000, 'CREMA DENTAL COLGATE CEPILLO JABON CHAMPU SHAMPOO SOBRE SEDAL PANTENE HEAD SAVITAL DESODORANTE REXONA '
                                'TOALLAS HIGIENICAS NOSOTRAS PROTECTORES PANAL PANALES WINNY PEQUENIN HUGGIES PAPEL HIGIENICO FAMILIA SCOTT CUCHILLA PRESTOBARBA GILLETTE '
                                'TALCO CREMA ACONDICIONADOR COPITOS ALGODON CURITAS ACETAMINOFEN DOLEX ALKA SELTZER SAL FRUTAS'),
    'LICORES Y CIGARRILLOS': (70000, 'CERVEZA POKER AGUILA CLUB COLOMBIA CORONA COSTENA PILSEN AGUARDIENTE ANTIOQUENO NECTAR CRISTAL RON '
                                     'MEDELLIN CALDAS VIEJO CIGARRILLO CIGARRILLOS MARLBORO LUCKY ROTHMANS BOSTON PIELROJA CHESTERFIELD VINO '
                                     'SMIRNOFF REFAJO COLA POLA'),
    'GALLETAS - REPOSTERIA Y PANADERIA': (10000, 'PAN TAJADO BIMBO COMAPAN GALLETA GALLETAS SALTIN DUCALES FESTIVAL NOEL WAFER TOSTADAS '
                                                 'PONQUE GANSITO CHOCORAMO MANTECADA ROSCON ACHIRAS CRACKENAS TOSTADA TOSTAO OREO TRIDENT'),
    'POLLO - CARNE Y PESCADO': (16000, 'SALCHICHA SALCHICHAS MORTADELA JAMON SALCHICHON CHORIZO BUTIFARRA ZENU RANCHERA SALAMI KABANO HUEVO'),
    'MASCOTAS': (12000, 'DOGCHOW CATCHOW CHUNKY DONKAT DOGOURMET MIRRINGO PEDIGREE WHISKAS GATARINA AGILITY RINGO ARENA'),
}
_PAL = {c: (tope, set(p.split())) for c, (tope, p) in BASICOS.items()}
def es_basico(nombre, categoria, precio):
    if categoria not in _PAL:
        return False
    tope, palabras = _PAL[categoria]
    if precio > tope:
        return False
    return bool(set(re.findall(r'[A-Z0-9]+', sin_acentos(nombre))) & palabras)


# ---------------------------------------------------------------- utilidades
def pedir(url, datos=None, cabeceras=None, intentos=3, binario=False):
    """GET (o POST si hay datos) con reintentos amables. Devuelve JSON, texto o bytes."""
    cab = {'User-Agent': AGENTE, 'Accept': 'application/json, text/html, image/*'}
    cab.update(cabeceras or {})
    cuerpo = json.dumps(datos).encode() if datos is not None else None
    if cuerpo is not None:
        cab['Content-Type'] = 'application/json'
    ultimo = None
    for i in range(intentos):
        try:
            req = urllib.request.Request(url, data=cuerpo, headers=cab, method='POST' if cuerpo is not None else 'GET')
            with urllib.request.urlopen(req, timeout=40) as r:
                b = r.read()
                if binario:
                    return b
                t = b.decode('utf-8')
                return json.loads(t) if 'json' in (r.headers.get('Content-Type') or '') else t
        except urllib.error.HTTPError as e:
            if e.code < 500 and e.code != 429:
                raise                                   # error del pedido: reintentar no sirve
            ultimo = e
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            ultimo = e
        time.sleep(5 * (i + 1))                         # el servidor está ocupado: esperar más cada vez
    raise ultimo


def codigo_valido(c):
    """Código de barras EAN-8, UPC-A, EAN-13 o GTIN-14 con dígito de control correcto."""
    if not re.fullmatch(r'\d{8}|\d{12,14}', c):
        return False
    digitos = [int(d) for d in c]
    control = digitos.pop()
    suma = sum(d * (3 if i % 2 == 0 else 1) for i, d in enumerate(reversed(digitos)))
    return (10 - suma % 10) % 10 == control


def limpiar_codigo(c):
    return re.sub(r'\s+', '', str(c or ''))


def leer_codigos(ruta):
    with open(ruta, encoding='utf-8-sig') as f:
        return {limpiar_codigo(x) for x in re.split(r'[\s,;]+', f.read()) if x.strip()}


def leer_csv(ruta):
    """Lee el CSV aunque Excel lo haya guardado con ';' o ',' y en otra codificación."""
    for cod in ('utf-8-sig', 'cp1252'):
        try:
            with open(ruta, encoding=cod, newline='') as f:
                texto = f.read()
            break
        except UnicodeDecodeError:
            continue
    primera = texto.splitlines()[0] if texto else ''
    sep = ';' if primera.count(';') >= primera.count(',') else ','
    filas = list(csv.DictReader(io.StringIO(texto), delimiter=sep))
    return [{(k or '').strip().lower(): (v or '').strip() for k, v in f.items()} for f in filas]


def a_numero(t):
    """'2500', '2.500', '2,500.00', '2500,5' -> número. Devuelve None si no se entiende."""
    t = re.sub(r'[^\d.,]', '', str(t or ''))
    if not t:
        return None
    if ',' in t and '.' in t:                           # el último separador es el decimal
        t = t.replace('.', '').replace(',', '.') if t.rfind(',') > t.rfind('.') else t.replace(',', '')
    elif ',' in t:
        t = t.replace(',', '.') if len(t.split(',')[-1]) in (1, 2) else t.replace(',', '')
    elif t.count('.') > 1 or (t.count('.') == 1 and len(t.split('.')[-1]) == 3):
        t = t.replace('.', '')                          # 2.500 = dos mil quinientos
    try:
        return float(t)
    except ValueError:
        return None


# ---------------------------------------------------------------- 1) bajar el catálogo
def categorias_de_la_tienda(args):
    html = pedir(f'{args.base_tienda}/{args.telefono}/')
    slugs = []
    for s in re.findall(r'/collections/([a-z0-9-]+)/', html if isinstance(html, str) else ''):
        if s not in slugs and s not in CATEGORIAS_IGNORADAS:
            slugs.append(s)
    return slugs


def productos_de(args, categoria, limite_total=None):
    """Recorre una categoría (o todo el catálogo si categoria es None) de 100 en 100."""
    offset, total, vistos = 0, None, 0
    while True:
        q = {'limit': args.por_pagina, 'offset': offset}
        if categoria:
            q['collection'] = categoria
        datos = pedir(f'{args.base_api}/{args.tienda}/products?' + urllib.parse.urlencode(q))
        nombre = datos.get('name') or categoria or 'Todo'
        total = datos.get('total_products', total)
        lote = datos.get('products') or []
        for p in lote:
            yield nombre, p
            vistos += 1
            if limite_total and vistos >= limite_total:
                return
        offset += len(lote)
        print(f'    {nombre}: {offset} de {total or "?"}', flush=True)
        if not lote or len(lote) < args.por_pagina or (total and offset >= total):
            return
        time.sleep(args.pausa)


def bajar(args):
    os.makedirs(args.carpeta, exist_ok=True)
    solo = leer_codigos(args.codigos) if args.codigos else None
    print(f'Buscando las categorías de {args.base_tienda} …', flush=True)
    cats = categorias_de_la_tienda(args)
    if args.categorias:
        pedidas = [c.strip() for c in args.categorias.split(',') if c.strip()]
        faltan = [c for c in pedidas if c not in cats]
        if faltan:
            print('  No existen estas categorías: ' + ', '.join(faltan))
            print('  Las que hay: ' + ', '.join(cats))
            sys.exit(1)
        cats = pedidas
    print('  Categorías: ' + ', '.join(cats), flush=True)

    productos, descartados, fuera = {}, [], {}

    def agregar(categoria, p):
        codigo = limpiar_codigo(p.get('sku'))
        nombre = re.sub(r'\s+', ' ', str(p.get('name') or '')).strip()
        if not codigo_valido(codigo):
            descartados.append({'codigo': codigo, 'nombre': nombre, 'motivo': 'código de barras inválido o vacío'})
            return
        if solo is not None and codigo not in solo:
            return
        if codigo in productos:                         # ya estaba (un producto puede estar en varias categorías)
            return
        if not p.get('active', 1):
            return
        precio = int(round(float(p.get('price') or 0)))
        if args.perfil == 'barrio':
            motivo = motivo_fuera(nombre, categoria, precio) or ('' if es_basico(nombre, categoria, precio) else 'no es básico')
            if motivo:
                if codigo not in fuera:
                    fuera[codigo] = {'codigo': codigo, 'nombre': nombre, 'precio': precio, 'categoria': categoria, 'motivo': motivo}
                return
            fuera.pop(codigo, None)                     # en otra categoría sí calificó
        fotos = sorted(p.get('product_images') or [], key=lambda f: f.get('order') or 0)
        oferta = p.get('discount_price') or 0
        productos[codigo] = {
            'codigo': codigo, 'nombre': nombre, 'precio': precio,
            'categoria': categoria, 'precio_oferta': int(round(float(oferta))) if oferta else '',
            'foto_url': f'{args.base_fotos}/{fotos[0]["picture_url"]}' if fotos and fotos[0].get('picture_url') else '',
        }

    for c in cats:
        print(f'  Bajando {c} …', flush=True)
        for nombre, p in productos_de(args, c, args.limite):
            agregar(nombre, p)
        time.sleep(args.pausa)
    if not args.categorias:                             # productos que no están en ninguna categoría
        print('  Revisando productos sin categoría …', flush=True)
        for _, p in productos_de(args, None, args.limite):
            agregar('', p)

    filas = sorted(productos.values(), key=lambda f: (f['categoria'] or 'zzz', f['nombre']))
    ruta = os.path.join(args.carpeta, 'catalogo.csv')
    with open(ruta, 'w', encoding='utf-8-sig', newline='') as f:     # con BOM y ';' para que Excel lo abra bien
        w = csv.DictWriter(f, COLUMNAS, delimiter=';')
        w.writeheader()
        w.writerows(filas)
    if descartados:
        with open(os.path.join(args.carpeta, 'descartados.csv'), 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.DictWriter(f, ['codigo', 'nombre', 'motivo'], delimiter=';')
            w.writeheader()
            w.writerows(descartados)
    if fuera:
        with open(os.path.join(args.carpeta, 'fuera_del_perfil.csv'), 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.DictWriter(f, ['codigo', 'nombre', 'precio', 'categoria', 'motivo'], delimiter=';')
            w.writeheader()
            w.writerows(sorted(fuera.values(), key=lambda x: (x['categoria'], x['nombre'])))
    con_foto = sum(1 for f in filas if f['foto_url'])
    print(f'\nListo: {len(filas)} productos ({con_foto} con foto, ≈ {con_foto * KB_POR_FOTO // 1024} MB en Supabase) en {ruta}')
    if fuera:
        print(f'{len(fuera)} no parecen de tienda de barrio y quedaron en fuera_del_perfil.csv (usa --perfil todo para bajar todo).')
    if descartados:
        print(f'{len(descartados)} sin código de barras válido quedaron fuera (ver descartados.csv).')
    print('Ábrelo en Excel, deja solo lo que vendes, pon tus precios y luego usa:  subir')


# ---------------------------------------------------------------- 2) subir a la base de datos de la app
class Supabase:
    def __init__(self, url, clave_publica, clave_tienda):
        self.url = url.rstrip('/')
        self.cab = {'apikey': clave_publica}
        if clave_publica.startswith('eyJ'):
            self.cab['Authorization'] = 'Bearer ' + clave_publica
        self.clave = clave_tienda

    def rpc(self, fn, **params):
        params['p_clave'] = self.clave
        try:
            return pedir(f'{self.url}/rest/v1/rpc/{fn}', params, self.cab)
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read().decode()).get('message', '')
            except Exception:
                msg = ''
            if e.code == 401:
                msg = 'Supabase no acepta la clave pública (revisa que esté completa y sea del mismo proyecto).'
            elif e.code == 403:
                msg = 'Clave de la tienda incorrecta.'
            elif e.code == 404:
                msg = f'No existe la función {fn}: ¿ejecutaste supabase/esquema.sql?'
            raise RuntimeError(msg or f'Error {e.code}') from None


def preparar_foto(datos):
    """Igual que la app: máximo 400 px, fondo blanco y JPEG calidad 70. Devuelve un data URL."""
    from PIL import Image
    img = Image.open(io.BytesIO(datos))
    img.load()
    if img.mode in ('RGBA', 'LA', 'P'):
        img = img.convert('RGBA')
        fondo = Image.new('RGB', img.size, (255, 255, 255))
        fondo.paste(img, mask=img.split()[-1])
        img = fondo
    else:
        img = img.convert('RGB')
    img.thumbnail((LADO_FOTO, LADO_FOTO))
    for calidad in (CALIDAD_JPEG, 55, 40):
        b = io.BytesIO()
        img.save(b, 'JPEG', quality=calidad, optimize=True)
        url = 'data:image/jpeg;base64,' + base64.b64encode(b.getvalue()).decode()
        if len(url) <= MAX_FOTO:
            return url
    raise ValueError('la foto sigue siendo demasiado grande')


def foto_local(carpeta, codigo, url):
    """Baja la foto una sola vez y la guarda ya reducida (sirve para repetir sin volver a bajarla)."""
    ruta = os.path.join(carpeta, codigo + '.txt')
    if os.path.exists(ruta):
        with open(ruta, encoding='ascii') as f:
            return f.read(), False
    data_url = preparar_foto(pedir(url, binario=True))
    with open(ruta, 'w', encoding='ascii') as f:
        f.write(data_url)
    return data_url, True


def subir(args):
    clave_publica = (args.clave_publica or os.environ.get('CAJA_CLAVE_PUBLICA', '')).strip()
    url = (args.url or os.environ.get('CAJA_URL', '')).strip()
    if not args.prueba:
        if not url or not clave_publica:
            sys.exit('Faltan --url y --clave-publica (o las variables CAJA_URL y CAJA_CLAVE_PUBLICA).')
        if clave_publica.startswith('sb_secret_'):
            sys.exit('Esa es la clave SECRETA de Supabase. Usa la publishable (sb_publishable_…) o la anon.')
    filas = leer_csv(args.csv)
    if not filas or 'codigo' not in filas[0]:
        sys.exit(f'{args.csv} no tiene la columna "codigo".')

    # revisar el archivo antes de tocar nada
    validas, problemas = [], []
    for n, f in enumerate(filas, start=2):
        codigo, nombre, precio = limpiar_codigo(f.get('codigo')), f.get('nombre', ''), a_numero(f.get('precio'))
        if not codigo:
            continue
        if not nombre or precio is None or precio < 0:
            problemas.append(f'fila {n} ({codigo}): falta el nombre o el precio no es un número')
            continue
        validas.append({'codigo': codigo, 'nombre': nombre, 'precio': round(precio, 2), 'foto_url': f.get('foto_url', '')})
    if problemas:
        print('Revisa estas filas del archivo (no se subirá nada hasta corregirlas):')
        print('\n'.join('  ' + p for p in problemas[:30]))
        sys.exit(1)

    existentes = {}
    sb = None
    if not args.prueba:
        clave_tienda = args.clave_tienda or os.environ.get('CAJA_CLAVE_TIENDA') or getpass.getpass('Clave de la tienda: ')
        sb = Supabase(url, clave_publica, clave_tienda.strip())
        print('Conectando con tu base de datos …', flush=True)
        try:
            existentes = {p['codigo']: p for p in (sb.rpc('obtener_productos') or [])}
        except RuntimeError as e:
            sys.exit('✗ ' + str(e))
        print(f'  Ya tienes {len(existentes)} productos.')

    nuevos = [f for f in validas if f['codigo'] not in existentes]
    a_actualizar = [f for f in validas if f['codigo'] in existentes and args.actualizar]
    fotos = [f for f in validas if f['foto_url'] and not args.sin_fotos and
             (args.reemplazar_fotos or not (existentes.get(f['codigo']) or {}).get('tiene_foto'))]
    print(f'  En el archivo: {len(validas)} productos. Nuevos: {len(nuevos)}. '
          f'{"A actualizar: " + str(len(a_actualizar)) + ". " if args.actualizar else ""}'
          f'Fotos por subir: {len(fotos)} (≈ {len(fotos) * KB_POR_FOTO // 1024} MB).')
    if len(fotos) > 5000 and not args.si and not args.prueba:
        print('  Ojo: el plan gratis de Supabase tiene 500 MB en total para ventas y fotos.')
        if input('  ¿Subir todas esas fotos? Escribe "si" para seguir: ').strip().lower() not in ('si', 'sí'):
            sys.exit('No se subió nada. Puedes filtrar el archivo o usar --sin-fotos.')

    errores, hechos, total_bytes = [], 0, 0
    for f in nuevos + a_actualizar:
        try:
            if sb:
                sb.rpc('guardar_producto', p_codigo=f['codigo'], p_nombre=f['nombre'], p_precio=f['precio'])
            hechos += 1
        except RuntimeError as e:
            errores.append({'codigo': f['codigo'], 'nombre': f['nombre'], 'error': str(e)})
            if 'clave' in str(e).lower():
                break                                   # con la clave mal no tiene caso seguir
        if hechos % 100 == 0 and hechos:
            print(f'  Productos: {hechos} de {len(nuevos) + len(a_actualizar)}', flush=True)
    print(f'  Productos guardados: {hechos}.', flush=True)

    carpeta_fotos = os.path.join(os.path.dirname(os.path.abspath(args.csv)), 'fotos')
    os.makedirs(carpeta_fotos, exist_ok=True)
    con_error = {e['codigo'] for e in errores}
    subidas = 0
    for i, f in enumerate(fotos, start=1):
        if f['codigo'] in con_error:
            continue
        try:
            data_url, bajada = foto_local(carpeta_fotos, f['codigo'], f['foto_url'])
            total_bytes += len(data_url)
            if sb:
                sb.rpc('guardar_foto', p_codigo=f['codigo'], p_foto=data_url)
            subidas += 1
            if bajada:
                time.sleep(args.pausa_fotos)            # no saturar el servidor de fotos
        except Exception as e:                          # foto rota o que ya no existe: se sigue con las demás
            errores.append({'codigo': f['codigo'], 'nombre': f['nombre'], 'error': f'foto: {e}'})
        if i % 50 == 0:
            print(f'  Fotos: {i} de {len(fotos)}', flush=True)

    print(f'\n{"Prueba terminada (no se subió nada)" if args.prueba else "Listo"}: '
          f'{hechos} productos y {subidas} fotos ({total_bytes / 1024 / 1024:.1f} MB).')
    if errores:
        ruta = os.path.join(os.path.dirname(os.path.abspath(args.csv)), 'errores_subida.csv')
        with open(ruta, 'w', encoding='utf-8-sig', newline='') as fe:
            w = csv.DictWriter(fe, ['codigo', 'nombre', 'error'], delimiter=';')
            w.writeheader()
            w.writerows(errores)
        print(f'{len(errores)} con problemas: ver {ruta}. Puedes volver a correr subir: lo que ya subió se salta.')
    if not args.prueba:
        print('En cada celular toca el botón de arriba (sincronizar) para ver los productos nuevos.')


# ---------------------------------------------------------------- línea de comandos
def main():
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    ap = argparse.ArgumentParser(description='Importa productos con foto desde una tienda Ecometri a la app.')
    sub = ap.add_subparsers(dest='paso', required=True)

    b = sub.add_parser('bajar', help='baja el catálogo a importacion/catalogo.csv')
    b.add_argument('--perfil', choices=['barrio', 'todo'], default='barrio',
                   help='barrio (por defecto): solo lo de una tienda de barrio no muy grande; todo: el catálogo completo')
    b.add_argument('--categorias', help='solo estas categorías, separadas por coma (ej. snacks,bebidas-y-refrescos)')
    b.add_argument('--codigos', help='archivo con tus códigos de barras: solo baja esos')
    b.add_argument('--carpeta', default='importacion')
    b.add_argument('--pausa', type=float, default=2.0, help='segundos entre pedidos (default 2)')
    b.add_argument('--por-pagina', type=int, default=100)
    b.add_argument('--limite', type=int, help='máximo de productos por categoría (para probar)')
    b.add_argument('--tienda', default=TIENDA)
    b.add_argument('--telefono', default=TELEFONO)
    b.add_argument('--base-tienda', default=BASE_TIENDA)
    b.add_argument('--base-api', default=BASE_API)
    b.add_argument('--base-fotos', default=BASE_FOTOS)

    s = sub.add_parser('subir', help='sube productos y fotos a tu base de datos de Supabase')
    s.add_argument('--csv', default=os.path.join('importacion', 'catalogo.csv'))
    s.add_argument('--url', help='URL del proyecto de Supabase (https://xxxx.supabase.co)')
    s.add_argument('--clave-publica', help='la publishable (sb_publishable_…) o la anon. NUNCA la secreta')
    s.add_argument('--clave-tienda', help='mejor no ponerla aquí: si falta, se pide sin mostrarla')
    s.add_argument('--actualizar', action='store_true', help='cambiar nombre y precio de los que ya tienes')
    s.add_argument('--reemplazar-fotos', action='store_true', help='poner foto también a los que ya tenían')
    s.add_argument('--sin-fotos', action='store_true', help='subir solo nombre y precio')
    s.add_argument('--prueba', action='store_true', help='hacer todo menos subir (baja y prepara las fotos)')
    s.add_argument('--si', action='store_true', help='no preguntar antes de subir muchas fotos')
    s.add_argument('--pausa-fotos', type=float, default=0.3)

    args = ap.parse_args()
    try:
        bajar(args) if args.paso == 'bajar' else subir(args)
    except KeyboardInterrupt:
        sys.exit('\nDetenido. Puedes volver a correrlo: lo que ya se subió se salta.')


if __name__ == '__main__':
    main()
