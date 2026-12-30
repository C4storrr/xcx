# Desarrollo y pruebas

## Probar todo en tu computadora, sin Supabase

[`pruebas/servidor_simulado.py`](../pruebas/servidor_simulado.py) levanta un **PostgreSQL 16 real** embebido (no hay que instalar Postgres) y carga ahí [`supabase/esquema.sql`](../supabase/esquema.sql). Delante pone un mini-PostgREST que atiende `/rest/v1/rpc/*` igual que Supabase y además sirve la carpeta `app/`.

```bash
pip install -r pruebas/requirements.txt
python pruebas/servidor_simulado.py              # base vacía con 2 productos de ejemplo
python pruebas/servidor_simulado.py --demo       # + 90 días de ventas de ejemplo (para el panel de análisis)
python pruebas/servidor_simulado.py 9000 --demo  # en otro puerto
```

Abre http://localhost:8787 y en **Ajustes** escribe:

| Campo | Valor |
|---|---|
| URL de Supabase | `http://localhost:8787` |
| Clave pública | `prueba` (cualquier texto) |
| Clave de la tienda | `1234` |

Productos de ejemplo: `7501055363063` (refresco, con existencias) y `7501000111206` (galletas, sin control de existencias).

Qué imita el servidor:

- Corre cada función con `set local role anon`, igual que Supabase con la clave pública.
- Corta los resultados en 1,000 filas, como PostgREST.
- Traduce los errores al mismo código HTTP: 403 por clave incorrecta, 400 por datos inválidos y 404 si la función no existe.
- Ejecuta el esquema **dos veces** al arrancar, para comprobar que se puede repetir sin errores.

Rutas de depuración:

- `POST /__offline`: simula que se cae el servidor, para probar la cola sin conexión. Llamarla otra vez lo restablece.
- `POST /__lento`: simula señal muy débil. Los archivos de la app tardan 8 s en llegar.
- `POST /__nueva_version`: simula que se publicó una versión nueva. Sirve `index.html` con una marca.
- `GET /__estado`: muestra conteos de la base y el estado de los interruptores anteriores.

> [!TIP]
> El service worker se registra en `https`, `localhost` y `127.0.0.1`. Como sirve primero la copia guardada, después de editar un archivo hay que **abrir la app dos veces** para ver el cambio. También puedes borrar los datos del sitio en las herramientas del navegador.

## Prueba del modo sin internet (navegador real)

```bash
pip install -r pruebas/requirements.txt playwright
python pruebas/probar_sin_internet.py            # usa Microsoft Edge; con --chrome usa Google Chrome
python pruebas/probar_sin_internet.py --ver      # para ver el navegador mientras prueba
```

Usa el Edge o Chrome que ya tengas instalado, sin descargar otro navegador. Arranca su propio servidor de prueba y comprueba:

1. La app queda guardada en el celular la primera vez que se abre.
2. En **modo avión** abre igual, muestra el aviso "Sin internet", deja vender y descuenta existencias.
3. Las ventas siguen guardadas después de cerrar y volver a abrir la app sin internet.
4. El Resumen sin internet muestra lo vendido en ese celular.
5. Al volver la conexión las ventas se suben solas, **una sola vez**, y el inventario se descuenta una sola vez.
6. Con **señal muy débil** la app abre al instante.
7. Una **versión nueva** se descarga en segundo plano y se usa al volver a abrir la app.

Termina con `TODO CORRECTO`. También guarda la captura `docs/img/sin-internet.png`.

### Varios celulares

```bash
python pruebas/probar_varios_celulares.py        # mismas opciones: --chrome, --ver
```

Conecta tres celulares a la vez (uno con mayúscula al inicio y espacios, otro con la clave en dos líneas y la URL con `/rest/v1`), vende desde los tres, da de alta un producto en uno y comprueba que llega a los demás. También revisa los mensajes de clave pública, clave de la tienda y URL equivocadas, y que la clave secreta se rechace. El servidor de prueba solo acepta las claves públicas de `CLAVES_PUBLICAS`, igual que Supabase responde `401 Invalid API key`.

### Detalle de una venta

```bash
python pruebas/probar_detalle_venta.py           # mismas opciones: --chrome, --ver
```

Comprueba que al tocar una venta en "Ventas de este celular" se ven productos, cantidades, precios, total, pago y cambio; que funciona sin internet; y que las ventas de versiones anteriores (sin productos guardados) los traen del servidor con `exportar_ventas` y luego quedan disponibles sin internet. Guarda la captura `docs/img/detalle-venta.png`.

## Pruebas de la base de datos

```bash
python pruebas/probar_sql.py
```

Levanta su propio PostgreSQL temporal, carga los datos de ejemplo y comprueba:

- **Seguridad**:
  - sin la clave de tienda todo se rechaza;
  - `anon` no puede leer tablas directo ni llamar a las funciones auxiliares.
- **Ventas**:
  - una venta repetida no se duplica;
  - las existencias quedan bien descontadas después de miles de ventas;
  - el catálogo completo llega en una sola respuesta, sin el límite de 1,000 filas.
- **Paginación** de `exportar_ventas`: todas las páginas suman el total de renglones.
- **Análisis**: cada cifra de `analisis_ventas` se compara contra un cálculo independiente en pandas:
  - totales, serie diaria, mapa de horas;
  - demanda media y su desviación, clases ABC;
  - pares de la canasta y efecto del cambio de precio.

Termina con `TODO CORRECTO` o con la lista de lo que falló.

## Prueba del importador de catálogo

```bash
pip install -r herramientas/requirements.txt
python pruebas/probar_importar_catalogo.py
```

No toca ninguna tienda real. Levanta una tienda Ecometri falsa (categorías, API con páginas y fotos PNG/JPEG) y el servidor de prueba de la app. Comprueba:

- el filtro de tienda de barrio;
- la limpieza y validación de códigos;
- leer un CSV guardado por Excel (con `;`, en cp1252 y con precios como `2.800`);
- que `--prueba` no suba nada;
- que las fotos queden en JPEG de 400 px con fondo blanco;
- que repetirlo no duplique ni cambie precios;
- `--actualizar` y el rechazo de claves equivocadas o de la clave secreta.

## Datos de ejemplo

```bash
python analisis/generar_datos_demo.py                 # 90 días que terminan ayer
python analisis/generar_datos_demo.py 180 2026-12-31  # 180 días que terminan en esa fecha
```

Escribe en `analisis/datos_demo/`:

- `datos_demo.json`: productos y ventas en el formato de `registrar_venta`;
- `ventas_demo.csv`: las mismas columnas que `exportar_ventas`;
- `productos_demo.csv`.

La semilla es fija, así que dos corridas con los mismos parámetros dan los mismos datos. Los patrones que incluye se listan en [analisis.md](analisis.md#datos-de-ejemplo).

## Ejecutar el notebook sin abrir Jupyter

```bash
pip install -r analisis/requirements.txt nbconvert ipykernel
jupyter nbconvert --to notebook --execute --inplace analisis/analisis_ventas.ipynb
```

## Convenciones

- **Sin compilación ni dependencias en la app**: cualquier archivo de `app/` debe funcionar tal cual en Chrome de Android 5 y Safari de iOS 11.
  - JavaScript estilo ES5: `var`, `function`, `XMLHttpRequest`, sin `?.`, sin `=>` y sin `async`.
  - CSS con prefijos `-webkit-` para flexbox.
- **Texto que viene de datos**: siempre con `esc()` al armar HTML, o con `textContent`. Nunca concatenar texto del usuario sin escapar.
- **Esquema idempotente**: todo cambio en `esquema.sql` debe poder ejecutarse sobre una base existente sin perder datos.
  - Usa `create … if not exists`, `alter … add column if not exists` y `create or replace function`.
  - Si cambia el tipo que devuelve una función, `drop function if exists` antes de crearla.
- **Funciones nuevas**:
  - `security definer`, `set search_path = public`;
  - `perform _verificar_clave(p_clave)` como primera línea;
  - `revoke … from public` y `grant execute … to anon, authenticated`.
- **Archivos de `app/`**: si agregas uno, súmalo a `LOCALES` en `app/sw.js`. No hace falta cambiar `VERSION`: los celulares detectan los cambios solos.
- **Gráficas del panel**:
  - colores categóricos fijos (azul, naranja, aqua) y escala secuencial de un solo tono;
  - los estados siempre con icono y texto;
  - toda gráfica con su "Ver tabla" y tooltip.
- **Idioma**: interfaz, comentarios y documentación en español.

## Publicar una versión

1. Corre `python pruebas/probar_sql.py` si cambiaste el esquema, y `python pruebas/probar_sin_internet.py`, `python pruebas/probar_detalle_venta.py` y `python pruebas/probar_varios_celulares.py` si tocaste la app.
2. Si agregaste archivos a `app/`, súmalos a `LOCALES` en `app/sw.js`.
3. Revisa a mano la caja y el panel con `python pruebas/servidor_simulado.py --demo`.
4. Anota los cambios en [CHANGELOG.md](../CHANGELOG.md).
5. Haz commit y push a `main`: el flujo de GitHub Actions publica `app/` en GitHub Pages.
6. Si cambió el esquema, avisa que hay que volver a ejecutar `esquema.sql` en Supabase.
