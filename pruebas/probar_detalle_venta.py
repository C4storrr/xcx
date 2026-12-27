"""
Prueba del detalle de una venta ("Ventas de este celular" → tocar una venta), con un navegador real.

    python pruebas/probar_detalle_venta.py           # usa Edge; con --chrome usa Chrome; --ver muestra el navegador

Qué comprueba:
  1. Al tocar una venta se ven sus productos, cantidades, precios, total, pago y cambio.
  2. Funciona sin internet con las ventas que todavía no se suben.
  3. Las ventas hechas antes de esta versión (sin productos guardados) los piden al servidor,
     y después se pueden ver también sin internet.
"""
import json, os, subprocess, sys, time, urllib.request

from playwright.sync_api import sync_playwright

AQUI = os.path.dirname(os.path.abspath(__file__))
PUERTO = 8798
URL = f'http://localhost:{PUERTO}'
COLA, GALLETAS = '7501055363063', '7501000111206'
fallos = 0


def revisar(cond, msg):
    global fallos
    print(('  OK   ' if cond else '  FALLA') + ' ' + msg, flush=True)
    if not cond:
        fallos += 1


def estado_servidor():
    with urllib.request.urlopen(f'http://127.0.0.1:{PUERTO}/__estado', timeout=5) as r:
        return json.load(r)


def esperar(cond, segundos=15):
    fin = time.time() + segundos
    while time.time() < fin:
        try:
            if cond():
                return True
        except Exception:
            pass
        time.sleep(0.3)
    return False


def vender(page, codigos, pago=None):
    page.click('[data-tab=vender]')
    for c in codigos:
        page.evaluate('c => window.caja.agregarCodigo(c)', c)
    page.click('#btnCobrar')
    if pago is None:
        page.click('#pagosRapidos button')          # "Exacto"
    else:
        page.fill('#formCobro [name=pago]', str(pago))
    page.click('#formCobro button[type=submit]')
    page.wait_for_timeout(300)


def abrir_venta(page, n=0):
    page.click('[data-tab=resumen]')
    page.locator('#historial li').nth(n).click()
    page.wait_for_selector('#modalVenta:not(.oculto)')


def cerrar_venta(page):
    page.click('#modalVenta [data-cerrar]')


def main():
    canal = 'chrome' if '--chrome' in sys.argv else 'msedge'
    print('Iniciando servidor de prueba (PostgreSQL real)…', flush=True)
    srv = subprocess.Popen([sys.executable, '-u', os.path.join(AQUI, 'servidor_simulado.py'), str(PUERTO)],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
    try:
        if not esperar(lambda: estado_servidor() is not None, 90):
            raise SystemExit('El servidor de prueba no arrancó')
        with sync_playwright() as pw:
            nav = pw.chromium.launch(channel=canal, headless='--ver' not in sys.argv)
            ctx = nav.new_context(viewport={'width': 375, 'height': 812}, is_mobile=True, has_touch=True,
                                  service_workers='allow')
            page = ctx.new_page()
            errores_js = []
            page.on('pageerror', lambda e: errores_js.append(str(e)))
            page.goto(URL + '/index.html')
            page.evaluate("""() => localStorage.setItem('caja.cfg', JSON.stringify({
                url: location.origin, key: 'prueba', clave: '1234', vendedor: 'Caja 1 - María', moneda: '$', dispositivo: 'prueba01'}))""")
            page.reload()
            page.evaluate('() => navigator.serviceWorker.ready')
            page.reload()   # para abrir sin internet, la página la debe servir el service worker
            esperar(lambda: page.evaluate("() => Object.keys(JSON.parse(localStorage.getItem('caja.productos') || '{}')).length") == 2)

            print('\n1. Venta con internet, pagada con $100')
            vender(page, [COLA, COLA, GALLETAS], pago=100)
            revisar(esperar(lambda: estado_servidor()['ventas'] == 1), 'la venta se sube al servidor')
            page.wait_for_timeout(500)
            abrir_venta(page)
            texto = page.inner_text('#modalVenta')
            filas = page.locator('#ventaItems li:not(.total-linea)')
            revisar(filas.count() == 2, f'se ven los 2 productos de la venta ({filas.count()})')
            revisar('Refresco cola 600ml' in texto and 'Galletas Marías' in texto, 'con sus nombres')
            refresco = page.locator('#ventaItems li', has_text='Refresco').inner_text()
            revisar('2×' in refresco and '$37.00' in refresco, 'cantidad y subtotal: 2× refresco = $37.00')
            revisar('$18.50 c/u' in texto, 'precio por pieza')
            revisar('3 artículos' in texto and '$52.00' in page.inner_text('#ventaTotal'), 'total $52.00 de 3 artículos')
            revisar('Pagó con' in texto and '$100.00' in texto and '$48.00' in texto, 'pagó con $100.00, cambio $48.00')
            revisar('Caja 1 - María' in texto and 'Efectivo' in texto, 'forma de pago y quién vendió')
            revisar('ya está en el servidor' in texto, 'dice que ya está en el servidor')
            page.evaluate("() => document.getElementById('aviso').style.display = 'none'")   # captura limpia
            page.wait_for_timeout(600)                                                         # que termine la animación
            page.screenshot(path=os.path.join(AQUI, '..', 'docs', 'img', 'detalle-venta.png'))
            page.evaluate("() => document.getElementById('aviso').style.display = ''")
            cerrar_venta(page)
            revisar(page.is_hidden('#modalVenta'), 'el botón Cerrar cierra la ventana')

            print('\n2. Venta sin internet')
            ctx.set_offline(True)
            page.evaluate("() => window.dispatchEvent(new Event('offline'))")
            vender(page, [GALLETAS])
            abrir_venta(page)
            texto = page.inner_text('#modalVenta')
            revisar('Galletas Marías' in texto and '1×' in texto, 'se ve el producto sin internet')
            revisar('pendiente de subir' in texto, 'dice que está pendiente de subir')
            revisar('Pagó con' not in texto, 'con "Exacto" no muestra pago ni cambio')
            cerrar_venta(page)

            print('\n3. Venta hecha antes de esta versión (sin productos guardados en el celular)')
            page.evaluate("""() => { const h = JSON.parse(localStorage.getItem('caja.historial'));
                h.forEach(v => { if (v.estado === 'enviada') { delete v.items; delete v.pago; delete v.vendedor; } });
                localStorage.setItem('caja.historial', JSON.stringify(h)); }""")
            page.reload()
            abrir_venta(page, 1)
            revisar('solo se pueden ver con conexión' in page.inner_text('#ventaInfo'), 'sin internet explica que hace falta conexión')
            cerrar_venta(page)
            ctx.set_offline(False)
            page.evaluate("() => window.dispatchEvent(new Event('online'))")
            revisar(esperar(lambda: estado_servidor()['ventas'] == 2), 'al volver la señal se sube la venta pendiente')
            abrir_venta(page, 1)
            revisar(esperar(lambda: page.locator('#ventaItems li:not(.total-linea)').count() == 2),
                    'con internet trae los productos del servidor')
            revisar('2×' in page.locator('#ventaItems li', has_text='Refresco').inner_text(), 'con las cantidades correctas')
            cerrar_venta(page)
            ctx.set_offline(True)
            page.reload()
            abrir_venta(page, 1)
            revisar(page.locator('#ventaItems li:not(.total-linea)').count() == 2, 'después se ven también sin internet')
            cerrar_venta(page)
            abrir_venta(page, 0)
            revisar('Galletas Marías' in page.inner_text('#ventaItems'),
                    'la venta que estaba pendiente conserva sus productos al subirse')

            revisar(not errores_js, 'sin errores de JavaScript' + (': ' + '; '.join(errores_js) if errores_js else ''))
            nav.close()
    finally:
        srv.terminate()
        try:
            srv.wait(10)
        except Exception:
            srv.kill()
    print('\n' + ('TODO CORRECTO' if not fallos else f'{fallos} FALLA(S)'))
    sys.exit(1 if fallos else 0)


if __name__ == '__main__':
    main()
