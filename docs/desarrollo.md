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
- `GET /__estado`: muestra conteos de la base.

> [!TIP]
> El service worker solo se registra en `localhost` o con `https`. Si pruebas desde `127.0.0.1` no hay caché sin conexión, lo cual es útil para descartar problemas de caché.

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
- **Al cambiar archivos de `app/`**, sube `VERSION` en `app/sw.js`. Si agregas un archivo, súmalo a su lista de precarga.
- **Gráficas del panel**:
  - colores categóricos fijos (azul, naranja, aqua) y escala secuencial de un solo tono;
  - los estados siempre con icono y texto;
  - toda gráfica con su "Ver tabla" y tooltip.
- **Idioma**: interfaz, comentarios y documentación en español.

## Publicar una versión

1. Sube `VERSION` en `app/sw.js`.
2. Corre `python pruebas/probar_sql.py` si cambiaste el esquema.
3. Prueba la caja y el panel con `python pruebas/servidor_simulado.py --demo`.
4. Anota los cambios en [CHANGELOG.md](../CHANGELOG.md).
5. Haz commit y push a `main`: el flujo de GitHub Actions publica `app/` en GitHub Pages.
6. Si cambió el esquema, avisa que hay que volver a ejecutar `esquema.sql` en Supabase.
