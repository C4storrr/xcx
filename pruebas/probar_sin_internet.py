"""
Prueba de punta a punta del modo sin internet, con un navegador real (Edge o Chrome instalado).

    pip install -r pruebas/requirements.txt playwright
    python pruebas/probar_sin_internet.py            # usa Edge; con --chrome usa Chrome
    python pruebas/probar_sin_internet.py --ver      # muestra el navegador mientras prueba

Qué comprueba:
  1. La app se guarda en el celular (service worker) la primera vez que se abre con internet.
  2. En "modo avión" la app abre igual, avisa que no hay internet y deja vender.
  3. Las ventas quedan guardadas aunque se cierre y se vuelva a abrir la app sin internet.
  4. El resumen sin internet muestra las ventas de este celular.
  5. Al volver la conexión, las ventas se suben solas a la base de datos, una sola vez.
  6. Con señal muy débil (todo tarda 8 s), la app abre al instante desde lo guardado.
  7. Cuando se publica una versión nueva, se descarga en segundo plano y se usa al volver a abrir.
"""
import json, os, subprocess, sys, time, urllib.request

from playwright.sync_api import sync_playwright

AQUI = os.path.dirname(os.path.abspath(__file__))
PUERTO = 8799
URL = f'http://localhost:{PUERTO}'
fallos = 0


def revisar(cond, msg):
    global fallos
    print(('  OK   ' if cond else '  FALLA') + ' ' + msg, flush=True)
    if not cond:
        fallos += 1


def estado_servidor():
    with urllib.request.urlopen(f'http://127.0.0.1:{PUERTO}/__estado', timeout=5) as r:
        return json.load(r)


def avisar_servidor(ruta):
    req = urllib.request.Request(f'http://127.0.0.1:{PUERTO}{ruta}', data=b'', method='POST')
    with urllib.request.urlopen(req, timeout=5) as r:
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


def vender(page, codigos):
    for c in codigos:
        page.evaluate('c => window.caja.agregarCodigo(c)', c)
    page.click('#btnCobrar')
    page.click('#pagosRapidos button')          # "Exacto"
    page.click('#formCobro button[type=submit]')
    page.wait_for_timeout(300)


def main():
    canal = 'chrome' if '--chrome' in sys.argv else 'msedge'
    print('Iniciando servidor de prueba (PostgreSQL real)…', flush=True)
    srv = subprocess.Popen([sys.executable, '-u', os.path.join(AQUI, 'servidor_simulado.py'), str(PUERTO)],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
    try:
        if not esperar(lambda: estado_servidor() is not None, 90):
            print(srv.stdout.read() if srv.poll() is not None else '')
            raise SystemExit('El servidor de prueba no arrancó')

        with sync_playwright() as pw:
            nav = pw.chromium.launch(channel=canal, headless='--ver' not in sys.argv)
            ctx = nav.new_context(viewport={'width': 375, 'height': 812}, is_mobile=True, has_touch=True,
                                  service_workers='allow')
            page = ctx.new_page()
            errores_js = []
            page.on('pageerror', lambda e: errores_js.append(str(e)))

            print('\n1. Primera vez, con internet')
            page.goto(URL + '/index.html')
            page.evaluate("""() => localStorage.setItem('caja.cfg', JSON.stringify({
                url: location.origin, key: 'prueba', clave: '1234', vendedor: 'Caja prueba', moneda: '$', dispositivo: 'prueba01'}))""")
            page.reload()
            page.evaluate('() => navigator.serviceWorker.ready')
            revisar(esperar(lambda: page.evaluate("""async () => {
                const c = await caches.open((await caches.keys())[0] || 'x');
                return (await c.keys()).length >= 8; }""")), 'la app queda guardada en el celular (service worker + caché)')
            page.reload()   # ahora la página la controla el service worker
            revisar(page.evaluate('() => !!navigator.serviceWorker.controller'), 'la página la sirve el service worker')
            revisar(esperar(lambda: page.evaluate("() => Object.keys(JSON.parse(localStorage.getItem('caja.productos') || '{}')).length") == 2),
                    'el catálogo se guarda en el celular')

            print('\n2. Modo avión')
            ctx.set_offline(True)
            page.reload()
            revisar(page.title().startswith('Caja'), 'la app abre sin internet')
            page.wait_for_timeout(500)
            revisar(page.is_visible('#bannerSinRed'), 'aparece el aviso "Sin internet"')
            revisar('Sin conexión' in page.inner_text('#estadoSync'), 'el estado dice "Sin conexión"')
            vender(page, ['7501055363063', '7501055363063'])
            vender(page, ['7501000111206'])
            cola = page.evaluate("() => JSON.parse(localStorage.getItem('caja.cola') || '[]').length")
            revisar(cola == 2, f'las 2 ventas quedan guardadas en el celular (cola: {cola})')
            revisar('2 ventas guardadas' in page.inner_text('#bannerSinRedTexto'), 'el aviso dice cuántas ventas esperan')
            revisar(page.evaluate("() => JSON.parse(localStorage.getItem('caja.productos'))['7501055363063'].stock") == 22,
                    'las existencias se descuentan en el celular (24 → 22)')
            revisar(estado_servidor()['ventas'] == 0, 'la base de datos todavía no tiene las ventas')
            page.screenshot(path=os.path.join(AQUI, '..', 'docs', 'img', 'sin-internet.png'))

            print('\n3. Cerrar y volver a abrir la app sin internet')
            page.close()
            page = ctx.new_page()
            page.on('pageerror', lambda e: errores_js.append(str(e)))
            page.goto(URL + '/index.html')
            revisar(page.title().startswith('Caja'), 'la app vuelve a abrir sin internet')
            cola = page.evaluate("() => JSON.parse(localStorage.getItem('caja.cola') || '[]').length")
            revisar(cola == 2, 'las ventas pendientes siguen guardadas')

            print('\n4. Resumen sin internet')
            page.click('[data-tab=resumen]')
            page.click('#btnResumen')
            page.wait_for_timeout(800)
            texto = page.inner_text('#resumenServidor')
            revisar('este celular' in texto and '$52.00' in texto, 'muestra lo vendido en este celular ($52.00)')

            print('\n5. Vuelve la conexión')
            ctx.set_offline(False)
            revisar(esperar(lambda: estado_servidor()['ventas'] == 2, 20), 'las 2 ventas se suben solas a la base de datos')
            revisar(esperar(lambda: page.inner_text('#estadoSync').strip() == 'Al día'), 'el estado vuelve a "Al día"')
            revisar(not page.is_visible('#bannerSinRed'), 'desaparece el aviso "Sin internet"')
            hist = page.evaluate("() => JSON.parse(localStorage.getItem('caja.historial')).map(v => v.estado)")
            revisar(hist == ['enviada', 'enviada'], f'el historial marca las ventas como enviadas ({hist})')
            stock = estado_servidor()['productos']['7501055363063']['stock']
            revisar(stock == 22, f'la base de datos descontó las existencias una sola vez (stock {stock})')
            page.evaluate('() => window.caja.sincronizar()')
            page.wait_for_timeout(1000)
            revisar(estado_servidor()['ventas'] == 2, 'sincronizar otra vez no duplica ventas')

            print('\n6. Señal muy débil (los archivos tardan 8 s en llegar)')
            avisar_servidor('/__lento')
            t0 = time.time()
            page.reload()
            dt = time.time() - t0
            revisar(page.title().startswith('Caja') and dt < 3, f'la app abre al instante desde lo guardado ({dt:.1f} s)')
            avisar_servidor('/__lento')

            print('\n7. Se publica una versión nueva de la app')
            avisar_servidor('/__nueva_version')
            page.reload()
            marca = "() => !!document.querySelector('meta[name=version-prueba]')"
            revisar(not page.evaluate(marca), 'mientras tanto abre la versión guardada, sin esperar')
            page.evaluate("() => navigator.serviceWorker.controller.postMessage('revisar-actualizacion')")
            nueva_en_cache = """async () => {
                const r = await caches.match('index.html');
                return !!r && (await r.text()).includes('version-prueba'); }"""
            revisar(esperar(lambda: page.evaluate(nueva_en_cache), 20), 'descarga la versión nueva en segundo plano')
            page.reload()
            revisar(page.evaluate(marca), 'al volver a abrir la app ya usa la versión nueva')
            revisar(page.evaluate("() => typeof window.caja === 'object'"), 'la versión nueva arranca bien')

            revisar(not errores_js, 'sin errores de JavaScript' + (f': {errores_js}' if errores_js else ''))
            nav.close()
    finally:
        srv.terminate()

    print('\n' + ('TODO CORRECTO' if not fallos else f'{fallos} PRUEBA(S) FALLARON'))
    sys.exit(1 if fallos else 0)


if __name__ == '__main__':
    main()
