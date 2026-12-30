"""
Prueba de varios celulares conectados a la misma tienda, con un navegador real.

    python pruebas/probar_varios_celulares.py        # usa Edge; con --chrome usa Chrome; --ver muestra el navegador

Qué comprueba:
  1. Tres celulares se conectan a la vez y venden; el servidor recibe las tres ventas.
  2. Los datos se aceptan aunque el teclado del celular ponga mayúscula al inicio, agregue espacios
     o corte la clave en dos líneas, y aunque la URL se escriba sin https://.
  3. Un producto dado de alta en un celular aparece en los demás.
  4. Los errores de conexión dicen en español qué revisar, y la clave secreta se rechaza.
"""
import json, os, subprocess, sys, time, urllib.request

from playwright.sync_api import sync_playwright

AQUI = os.path.dirname(os.path.abspath(__file__))
PUERTO = 8797
URL = f'http://localhost:{PUERTO}'
CLAVE_PUBLICA = 'sb_publishable_Prueba123'          # la que acepta servidor_simulado.py
COLA = '7501055363063'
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


def configurar(page, url, key, clave, vendedor):
    """Llena Ajustes como lo haría una persona y devuelve el resultado de 'Guardar y probar conexión'."""
    page.click('[data-tab=ajustes]')
    page.fill('[name=url]', url)
    page.fill('[name=key]', key)
    page.fill('[name=clave]', clave)
    page.fill('[name=vendedor]', vendedor)
    page.click('#formAjustes button[type=submit]')
    esperar(lambda: page.inner_text('#resultadoAjustes').startswith(('✓', '✗')), 25)
    return page.inner_text('#resultadoAjustes')


def vender(page, codigo):
    page.click('[data-tab=vender]')
    page.evaluate('c => window.caja.agregarCodigo(c)', codigo)
    page.click('#btnCobrar')
    page.click('#pagosRapidos button')
    page.click('#formCobro button[type=submit]')
    page.wait_for_timeout(300)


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
            errores_js = []

            def celular():
                ctx = nav.new_context(viewport={'width': 375, 'height': 812}, is_mobile=True, has_touch=True,
                                      service_workers='block')
                page = ctx.new_page()
                page.on('pageerror', lambda e: errores_js.append(str(e)))
                page.goto(URL + '/index.html')
                return page

            print('\n1. Tres celulares, cada uno escrito a su manera')
            c1, c2, c3 = celular(), celular(), celular()
            r = configurar(c1, URL, CLAVE_PUBLICA, '1234', 'Caja 1 - María')
            revisar(r.startswith('✓ Conexión correcta'), f'celular 1, datos copiados tal cual: {r}')
            r = configurar(c2, f'localhost:{PUERTO}/', 'Sb_publishable_Prueba123 ', ' 1234 ', 'Caja 2 - José')
            revisar(r.startswith('✓ Conexión correcta'),
                    f'celular 2, con mayúscula al inicio, espacios y la URL sin http://: {r}')
            revisar(c2.input_value('[name=key]') == CLAVE_PUBLICA, 'la app corrige la clave pública y la muestra corregida')
            revisar(c2.input_value('[name=url]') == URL, 'la app completa la URL')
            r = configurar(c3, URL + '/rest/v1/', 'sb_publishable_\nPrueba123', '1234', 'Caja 3 - Ana')
            revisar(r.startswith('✓ Conexión correcta'), f'celular 3, clave pegada en dos líneas y URL con /rest/v1: {r}')
            for c in (c1, c2, c3):
                vender(c, COLA)
            revisar(esperar(lambda: estado_servidor()['ventas'] == 3), 'el servidor recibe las ventas de los tres celulares')

            print('\n2. Lo que da de alta un celular aparece en los demás')
            c2.click('[data-tab=vender]')
            c2.evaluate('c => window.caja.agregarCodigo(c)', '7500000000017')
            c2.wait_for_selector('#modalProducto:not(.oculto)')
            c2.fill('#formProducto [name=nombre]', 'Agua 1L')
            c2.fill('#formProducto [name=precio]', '12')
            c2.click('#formProducto button[type=submit]')
            revisar(esperar(lambda: '7500000000017' in estado_servidor()['productos']), 'el producto nuevo llega al servidor')
            c1.evaluate('() => window.caja.sincronizar(true)')
            revisar(esperar(lambda: c1.evaluate("() => !!JSON.parse(localStorage.getItem('caja.productos'))['7500000000017']")),
                    'el celular 1 ya lo tiene en su catálogo')

            print('\n3. Errores claros')
            c4 = celular()
            r = configurar(c4, URL, 'sb_publishable_OtraClave', '1234', 'Caja 4')
            revisar('no acepta la clave pública' in r, f'clave pública equivocada: {r}')
            r = configurar(c4, URL, CLAVE_PUBLICA, 'abcd', 'Caja 4')
            revisar('Clave de la tienda incorrecta' in r and 'mayúsculas' in r, f'clave de la tienda equivocada: {r}')
            r = configurar(c4, 'https://no-existe.invalid', CLAVE_PUBLICA, '1234', 'Caja 4')
            revisar('revisa la URL' in r, f'URL equivocada: {r}')
            r = configurar(c4, URL, 'sb_secret_abcdef123', '1234', 'Caja 4')
            revisar('SECRETA' in r and c4.input_value('[name=key]') == '', f'la clave secreta se rechaza y se borra: {r}')
            revisar(c4.evaluate("() => JSON.parse(localStorage.getItem('caja.cfg')).key") == '',
                    'la clave secreta no queda guardada en el celular')
            c4.click('[data-tab=ajustes]')
            c4.fill('[name=url]', 'https://supabase.com/dashboard/project/abcdefghijklmnop')
            c4.fill('[name=key]', CLAVE_PUBLICA)
            c4.click('#formAjustes button[type=submit]')
            revisar(c4.input_value('[name=url]') == 'https://abcdefghijklmnop.supabase.co',
                    'si pegan la dirección del panel de Supabase, se convierte en la URL del proyecto')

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
