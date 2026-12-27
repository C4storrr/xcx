"""Prueba supabase/esquema.sql en un PostgreSQL real y compara los resultados del análisis
contra un cálculo independiente con pandas.   Uso: python pruebas/probar_sql.py
Requisitos: pip install pixeltable-pgserver "psycopg[binary]" pandas
"""
import json, os, shutil, sys, tempfile
import pandas as pd
import psycopg
import pixeltable_pgserver as pgserver

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, AQUI)
sys.path.insert(0, os.path.join(AQUI, '..', 'analisis'))
from servidor_simulado import preparar_base, CLAVE          # noqa: E402
from generar_datos_demo import generar                      # noqa: E402

fallos = 0
def revisar(cond, msg):
    global fallos
    print(('  OK   ' if cond else '  FALLA') + ' ' + msg)
    if not cond: fallos += 1

def como_anon(con, sql, params=()):
    with con.transaction():
        con.execute('set local role anon')
        return con.execute(sql, params).fetchall()

carpeta = tempfile.mkdtemp(prefix='caja-pg-')
srv = pgserver.get_server(carpeta, cleanup_mode='stop')
con = psycopg.connect(srv.get_uri(), autocommit=True)
try:
    print('Cargando esquema (2 veces) y datos demo…')
    preparar_base(con, demo=True)
    datos = generar()
    meta = datos['meta']

    print('\nSeguridad')
    revisar(como_anon(con, 'select count(*) from ventas')[0][0] == 0, 'anon no puede leer la tabla ventas (RLS)')
    revisar(como_anon(con, 'select count(*) from config')[0][0] == 0, 'anon no puede leer la clave de la tienda')
    for sql, nombre in [("select _verificar_clave('1234')", '_verificar_clave'),
                        ("select * from _ventas_locales(now(), now(), null, 0)", '_ventas_locales')]:
        try:
            como_anon(con, sql); revisar(False, f'anon no puede ejecutar {nombre}')
        except psycopg.errors.InsufficientPrivilege:
            revisar(True, f'anon no puede ejecutar {nombre}')
    try:
        como_anon(con, "select analisis_ventas('mala', now() - interval '1 day', now())")
        revisar(False, 'clave incorrecta rechazada')
    except psycopg.Error as e:
        revisar(e.sqlstate == '28000', f'clave incorrecta rechazada con código 28000 (API -> 403)')

    print('\nVentas y productos')
    v0 = datos['ventas'][0]
    r = como_anon(con, 'select registrar_venta(%s, %s::jsonb)', (CLAVE, json.dumps(v0)))[0][0]
    revisar(r['duplicada'] is True, 'una venta repetida se ignora (no se duplica)')
    prods = como_anon(con, 'select obtener_productos(%s)', (CLAVE,))[0][0]
    revisar(isinstance(prods, list) and len(prods) == len(datos['productos']), f'obtener_productos devuelve {len(prods)} productos en un JSON')
    finales = {p['codigo']: p['stock_final'] for p in datos['productos']}
    revisar(all(p['stock'] == finales[p['codigo']] for p in prods), 'existencias descontadas correctamente en cada venta')

    print('\nExportación paginada')
    filas, desp = [], 0
    while True:
        pag = como_anon(con, 'select * from exportar_ventas(%s, %s::timestamptz, %s::timestamptz, 1000, %s)',
                        (CLAVE, '2000-01-01', '2100-01-01', desp))
        filas += pag; desp += 1000
        if len(pag) < 1000: break
    n_items = sum(len(v['items']) for v in datos['ventas'])
    revisar(len(filas) == n_items, f'exportar_ventas entrega los {n_items} renglones en {desp // 1000} páginas')

    print('\nAnálisis (comparado con pandas)')
    desde, hasta = meta['inicio'] + 'T00:00:00-06:00', meta['fin'] + 'T23:59:59.999-06:00'
    a = como_anon(con, 'select analisis_ventas(%s, %s::timestamptz, %s::timestamptz, %s)',
                  (CLAVE, desde, hasta, 'America/Mexico_City'))[0][0]
    df = pd.DataFrame([dict(i, venta=v['id'], fecha=v['fecha'], metodo=v['metodo_pago']) for v in datos['ventas'] for i in v['items']])
    df['fecha'] = pd.to_datetime(df['fecha']).dt.tz_convert('America/Mexico_City')
    df['subtotal'] = (df['precio'] * df['cantidad']).round(2)
    tickets = df.groupby('venta').agg(total=('subtotal', 'sum'), fecha=('fecha', 'first'))
    revisar(a['num_ventas'] == len(tickets), f"num_ventas = {a['num_ventas']}")
    revisar(abs(float(a['total']) - tickets['total'].sum()) < 0.01, f"total vendido = {a['total']}")
    revisar(abs(float(a['ticket_promedio']) - round(tickets['total'].mean(), 2)) < 0.011, f"ticket promedio = {a['ticket_promedio']}")
    revisar(a['dias'] == 90 and len(a['serie_diaria']) == 90, 'serie diaria con los 90 días (incluye días en 0)')
    por_dia = tickets.groupby(tickets['fecha'].dt.date)['total'].sum()
    revisar(all(abs(float(d['total']) - por_dia.get(pd.Timestamp(d['dia']).date(), 0)) < 0.01 for d in a['serie_diaria']),
            'total de cada día coincide (en hora local de la tienda)')
    ph = sum(h['ventas'] for h in a['por_hora'])
    revisar(ph == len(tickets), 'ventas por día/hora suman el total de tickets')
    top_hora = max(a['por_hora'], key=lambda h: h['ventas'])
    revisar(top_hora['dow'] in (5, 6, 7), f"hora pico cae en fin de semana (dow={top_hora['dow']}, {top_hora['hora']}h)")

    prod = {p['codigo']: p for p in a['productos']}
    q = df.groupby('codigo')['cantidad'].sum()
    revisar(all(prod[c]['cantidad'] == q[c] for c in q.index), 'unidades vendidas por producto coinciden')
    diaria = df.groupby(['codigo', df['fecha'].dt.date])['cantidad'].sum().unstack(fill_value=0)
    diaria = diaria.reindex(columns=pd.date_range(meta['inicio'], meta['fin']).date, fill_value=0)
    revisar(all(abs(float(prod[c]['desviacion_diaria']) - round(diaria.loc[c].std(ddof=1), 3)) < 0.002 for c in diaria.index),
            'desviación de la demanda diaria coincide (contando días sin venta)')
    ing = df.groupby('codigo')['subtotal'].sum().sort_values(ascending=False)
    previo = ing.cumsum().shift(fill_value=0) / ing.sum()
    clase = previo.apply(lambda x: 'A' if x < .8 else 'B' if x < .95 else 'C')
    revisar(all(prod[c]['clase'] == clase[c] for c in clase.index),
            f"clasificación ABC coincide (A={sum(clase == 'A')}, B={sum(clase == 'B')}, C={sum(clase == 'C')})")

    sin = {s['nombre'] for s in a['sin_movimiento']}
    revisar({'Foco ahorrador', 'Shampoo 750ml', 'Encendedor'} <= sin, f'productos sin movimiento: {sorted(sin)}')

    pares = {(p['nombre_a'], p['nombre_b']) for p in a['pares'][:10]} | {(p['nombre_b'], p['nombre_a']) for p in a['pares'][:10]}
    for x, y in [('Pan dulce (pieza)', 'Leche entera 1L'), ('Bolsa de hielo 5kg', 'Cerveza clara 355ml'),
                 ('Huevo (kg)', 'Tortillas (kg)')]:
        revisar((x, y) in pares, f'canasta detecta el par "{x}" + "{y}" entre los 10 primeros')
    minimo = max(5, -(-len(tickets) * 5 // 1000))
    revisar(all(p['veces'] >= minimo for p in a['pares']), f'ningún par con menos de {minimo} apariciones (descarta coincidencias)')
    revisar({a['pares'][0]['nombre_a'], a['pares'][0]['nombre_b']} == {'Pan dulce (pieza)', 'Leche entera 1L'},
            f"par con más impacto: {a['pares'][0]['nombre_a']} + {a['pares'][0]['nombre_b']} ({a['pares'][0]['veces']} veces)")
    p0 = a['pares'][0]
    t = df.groupby('venta')['codigo'].apply(set)
    na, nb = t.apply(lambda s: p0['codigo_a'] in s).sum(), t.apply(lambda s: p0['codigo_b'] in s).sum()
    nab = t.apply(lambda s: p0['codigo_a'] in s and p0['codigo_b'] in s).sum()
    revisar(abs(float(p0['lift']) - round(nab * len(t) / (na * nb), 2)) < 0.011, f"lift del par principal = {p0['lift']}")

    cp = {c['nombre']: c['tramos'] for c in a['cambios_precio']}
    tr = cp.get('Refresco cola 600ml', [])
    revisar(len(tr) == 2 and tr[1]['unidades_por_100_ventas'] < tr[0]['unidades_por_100_ventas'],
            'subir el precio del refresco redujo su venta relativa: ' +
            ', '.join(f"${x['precio']} -> {x['unidades_por_100_ventas']} u/100 ventas ({x['unidades_por_dia']} u/día)" for x in tr))
    revisar(sum(m['ventas'] for m in a['por_metodo']) == len(tickets), 'formas de pago suman el total')
    revisar(len(a['por_vendedor']) == 2, 'ventas por vendedor (2 cajas)')

    # zona horaria por desfase en minutos (navegadores viejos sin nombre de zona)
    b = como_anon(con, 'select analisis_ventas(%s, %s::timestamptz, %s::timestamptz, null, 360)', (CLAVE, desde, hasta))[0][0]
    revisar(b['serie_diaria'] == a['serie_diaria'], 'misma serie usando desfase de -6 h en vez del nombre de zona')
finally:
    con.close()
    shutil.rmtree(carpeta, ignore_errors=True)

print('\n' + ('TODO CORRECTO' if not fallos else f'{fallos} PRUEBA(S) FALLARON'))
sys.exit(1 if fallos else 0)
