"""Genera ventas de DEMOSTRACIÓN realistas para una tiendita, para probar el panel y el notebook.

Patrones que incluye (para que el análisis tenga algo que descubrir):
  * más venta viernes-domingo y en tres picos del día (desayuno, comida, tarde)
  * ligera tendencia al alza y un pico en Nochebuena
  * un día con apagón (venta muy baja) -> anomalía
  * productos que se compran juntos (pan dulce + leche, cerveza + hielo, ...)
  * el refresco de cola sube de precio a mitad del periodo y se vende algo menos
  * productos del catálogo que nunca se venden y otros a punto de agotarse

Uso:  python analisis/generar_datos_demo.py [dias] [fecha_final AAAA-MM-DD]
Crea analisis/datos_demo/ventas_demo.csv, productos_demo.csv y datos_demo.json
"""
import csv, json, math, os, random, sys, uuid
from datetime import date, datetime, timedelta, timezone

TZ = timezone(timedelta(hours=-6))          # hora de la tienda (Ciudad de México)
SEMILLA = 2026

# codigo, nombre, precio, categoría, popularidad, existencia final deseada (None = sin control)
CATALOGO = [
    ('7501055363063', 'Refresco cola 600ml', 18.5, 'bebidas', 10, 30),
    ('7501055300075', 'Refresco naranja 600ml', 17.0, 'bebidas', 4, 25),
    ('7501086801046', 'Agua natural 1L', 12.0, 'bebidas', 6, 40),
    ('7501000913008', 'Jugo de mango 1L', 26.0, 'bebidas', 2, 12),
    ('7501064191367', 'Cerveza clara 355ml', 22.0, 'cerveza', 7, 48),
    ('7501064191374', 'Cerveza oscura 355ml', 24.0, 'cerveza', 3, 3),
    ('7501020515329', 'Bolsa de hielo 5kg', 30.0, 'cerveza', 2, None),
    ('7500478018123', 'Cacahuates japoneses', 15.0, 'botanas', 3, 20),
    ('7501011115507', 'Papas fritas sal 45g', 19.0, 'botanas', 6, 35),
    ('7501011115514', 'Papas fritas chile 45g', 19.0, 'botanas', 4, 2),
    ('7501030440227', 'Galletas María', 12.0, 'galletas', 3, 30),
    ('7501000111206', 'Galletas de chocolate', 18.0, 'galletas', 3, 24),
    ('7501020600016', 'Leche entera 1L', 28.0, 'lacteos', 8, 18),
    ('7501020600023', 'Leche deslactosada 1L', 30.0, 'lacteos', 3, 10),
    ('7501020601013', 'Yogurt fresa 1L', 34.0, 'lacteos', 2, 8),
    ('7501040094045', 'Queso fresco 400g', 55.0, 'lacteos', 2, 6),
    ('7509999000017', 'Pan dulce (pieza)', 9.5, 'panaderia', 9, None),
    ('7509999000024', 'Bolillo (pieza)', 3.0, 'panaderia', 8, None),
    ('7501030421011', 'Pan de caja grande', 48.0, 'panaderia', 3, 9),
    ('7509999000031', 'Huevo (kg)', 42.0, 'basicos', 5, None),
    ('7509999000048', 'Tortillas (kg)', 24.0, 'basicos', 8, None),
    ('7501052471017', 'Frijol negro 1kg', 38.0, 'basicos', 2, 15),
    ('7501052472014', 'Arroz 1kg', 32.0, 'basicos', 2, 18),
    ('7501003124050', 'Aceite 1L', 45.0, 'basicos', 2, 14),
    ('7501003340016', 'Azúcar 1kg', 36.0, 'basicos', 2, 16),
    ('7501058611222', 'Café soluble 120g', 85.0, 'basicos', 2, 7),
    ('7501035908114', 'Sopa instantánea', 14.0, 'basicos', 4, 40),
    ('7501199400101', 'Atún en lata', 22.0, 'basicos', 3, 24),
    ('7501058710505', 'Chiles en lata', 18.0, 'basicos', 2, 20),
    ('7501026005688', 'Papel higiénico 4 rollos', 32.0, 'limpieza', 3, 20),
    ('7501025403010', 'Jabón de trastes', 26.0, 'limpieza', 2, 12),
    ('7501199470104', 'Detergente 1kg', 42.0, 'limpieza', 2, 10),
    ('7501035906011', 'Cloro 1L', 18.0, 'limpieza', 1, 15),
    ('7501199999990', 'Chicles menta', 2.5, 'dulces', 5, None),
    ('7501000600014', 'Chocolate barra', 16.0, 'dulces', 3, 30),
    ('7501199800024', 'Paletas de dulce', 4.0, 'dulces', 3, None),
    ('7501200000016', 'Pilas AA (2)', 38.0, 'otros', 1, 10),
    ('7501300000015', 'Veladora', 25.0, 'otros', 1, 12),
    # productos que casi no se venden o nada (dinero parado)
    ('7501400000014', 'Insecticida aerosol', 75.0, 'otros', 0.15, 8),
    ('7501500000013', 'Foco ahorrador', 55.0, 'otros', 0, 12),
    ('7501600000012', 'Shampoo 750ml', 68.0, 'limpieza', 0, 9),
    ('7501700000011', 'Encendedor', 12.0, 'otros', 0, 25),
]

# "si compra X, con esta probabilidad también lleva Y"
ACOMPANA = {
    '7509999000017': [('7501020600016', 0.35), ('7501058611222', 0.04)],   # pan dulce -> leche, café
    '7509999000024': [('7501040094045', 0.10), ('7501058710505', 0.12)],   # bolillo -> queso, chiles
    '7501064191367': [('7501020515329', 0.30), ('7500478018123', 0.30)],   # cerveza -> hielo, cacahuates
    '7501064191374': [('7501020515329', 0.25), ('7500478018123', 0.25)],
    '7501055363063': [('7501011115507', 0.30), ('7501011115514', 0.15)],   # refresco -> papas
    '7509999000031': [('7509999000048', 0.40), ('7501052471017', 0.12)],   # huevo -> tortillas, frijol
    '7501030421011': [('7501020600016', 0.25)],                            # pan de caja -> leche
    '7501035908114': [('7501055363063', 0.20)],                            # sopa -> refresco
}

MULT_DIA = {0: 0.90, 1: 0.85, 2: 0.90, 3: 0.95, 4: 1.15, 5: 1.35, 6: 1.20}   # lunes=0
HORAS = {7: 3, 8: 7, 9: 6, 10: 3, 11: 3, 12: 4, 13: 6, 14: 7, 15: 4, 16: 3, 17: 4, 18: 6, 19: 8, 20: 7, 21: 4}
SESGO_HORA = {'panaderia': {7: 3, 8: 3, 9: 2, 19: 1.8, 20: 1.8}, 'lacteos': {7: 2, 8: 2, 9: 1.5},
              'cerveza': {18: 2, 19: 2.5, 20: 3, 21: 3, 7: 0.1, 8: 0.1, 9: 0.2},
              'basicos': {13: 1.5, 14: 1.5}}
CANTIDAD_TIPICA = {'7509999000017': (1, 4), '7509999000024': (2, 8), '7501064191367': (1, 6),
                   '7501199999990': (1, 3), '7501199800024': (1, 4)}


def generar(dias=90, fin=None):
    rnd = random.Random(SEMILLA)
    fin = fin or (datetime.now(TZ).date() - timedelta(days=1))
    inicio = fin - timedelta(days=dias - 1)
    cambio_precio = inicio + timedelta(days=int(dias * 0.6))
    apagon = inicio + timedelta(days=int(dias * 0.35))
    precios = {c[0]: c[2] for c in CATALOGO}
    info = {c[0]: c for c in CATALOGO}
    codigos = [c[0] for c in CATALOGO]
    ventas, vendidos = [], {c: 0 for c in codigos}

    for d in range(dias):
        dia = inicio + timedelta(days=d)
        lam = 48 * MULT_DIA[dia.weekday()] * (1 + 0.004 * d)
        if dia.month == 12 and dia.day == 24: lam *= 1.9
        if dia.month == 12 and dia.day == 25: lam *= 0.45
        if dia == apagon: lam *= 0.25
        n_tickets = max(0, int(rnd.gauss(lam, math.sqrt(lam))))
        horas = list(HORAS)
        for _ in range(n_tickets):
            h = rnd.choices(horas, weights=[HORAS[x] for x in horas])[0]
            if dia == apagon and h >= 12: continue          # sin luz desde mediodía
            momento = datetime(dia.year, dia.month, dia.day, h, rnd.randrange(60), rnd.randrange(60), tzinfo=TZ)
            pesos = []
            for c in codigos:
                cat = info[c][3]
                w = info[c][4] * SESGO_HORA.get(cat, {}).get(h, 1.0)
                if c == '7501055363063' and dia >= cambio_precio: w *= (20.0 / 18.5) ** -1.6   # elasticidad
                pesos.append(w)
            carrito = {}
            for _ in range(rnd.choices([1, 2, 3, 4, 5], weights=[38, 30, 17, 10, 5])[0]):
                c = rnd.choices(codigos, weights=pesos)[0]
                lo, hi = CANTIDAD_TIPICA.get(c, (1, 2))
                carrito[c] = carrito.get(c, 0) + rnd.randint(lo, hi)
            for c in list(carrito):
                for otro, p in ACOMPANA.get(c, []):
                    if rnd.random() < p:
                        carrito[otro] = carrito.get(otro, 0) + 1
            items = []
            for c, q in carrito.items():
                precio = precios[c]
                if c == '7501055363063' and dia >= cambio_precio: precio = 20.0
                items.append({'codigo': c, 'nombre': info[c][1], 'precio': precio, 'cantidad': q})
                vendidos[c] += q
            ventas.append({
                'id': str(uuid.UUID(int=rnd.getrandbits(128), version=4)),
                'fecha': momento.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'),
                'metodo_pago': rnd.choices(['efectivo', 'tarjeta', 'transferencia'], weights=[70, 20, 10])[0],
                'vendedor': 'Caja 1 - María' if h < 15 else 'Caja 2 - Luis',
                'dispositivo': 'demo0001' if h < 15 else 'demo0002',
                'items': items,
            })

    productos = []
    for c in CATALOGO:
        final = c[5]
        productos.append({'codigo': c[0], 'nombre': c[1],
                          'precio': 20.0 if c[0] == '7501055363063' else c[2],
                          'stock_final': final,
                          'stock_inicial': None if final is None else final + vendidos[c[0]],
                          'categoria': c[3]})
    ventas.sort(key=lambda v: v['fecha'])
    return {'productos': productos, 'ventas': ventas,
            'meta': {'inicio': inicio.isoformat(), 'fin': fin.isoformat(), 'zona': 'America/Mexico_City',
                     'cambio_precio': cambio_precio.isoformat(), 'apagon': apagon.isoformat()}}


def guardar(datos, carpeta):
    os.makedirs(carpeta, exist_ok=True)
    with open(os.path.join(carpeta, 'datos_demo.json'), 'w', encoding='utf-8') as f:
        json.dump(datos, f, ensure_ascii=False)
    with open(os.path.join(carpeta, 'ventas_demo.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['venta_id', 'fecha', 'metodo_pago', 'vendedor', 'dispositivo',
                    'codigo', 'nombre', 'precio', 'cantidad', 'subtotal', 'total_venta'])
        for v in datos['ventas']:
            total = round(sum(i['precio'] * i['cantidad'] for i in v['items']), 2)
            for i in v['items']:
                w.writerow([v['id'], v['fecha'], v['metodo_pago'], v['vendedor'], v['dispositivo'], i['codigo'],
                            i['nombre'], i['precio'], i['cantidad'], round(i['precio'] * i['cantidad'], 2), total])
    with open(os.path.join(carpeta, 'productos_demo.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['codigo', 'nombre', 'precio', 'stock', 'categoria'])
        for p in datos['productos']:
            w.writerow([p['codigo'], p['nombre'], p['precio'], '' if p['stock_final'] is None else p['stock_final'],
                        p['categoria']])


if __name__ == '__main__':
    dias = int(sys.argv[1]) if len(sys.argv) > 1 else 90
    fin = date.fromisoformat(sys.argv[2]) if len(sys.argv) > 2 else None
    datos = generar(dias, fin)
    carpeta = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'datos_demo')
    guardar(datos, carpeta)
    n_items = sum(len(v['items']) for v in datos['ventas'])
    print(f"{len(datos['ventas'])} ventas, {n_items} renglones, {len(datos['productos'])} productos "
          f"({datos['meta']['inicio']} a {datos['meta']['fin']}) -> {carpeta}")
