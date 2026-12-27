# Arquitectura

## Vista general

```mermaid
flowchart LR
    subgraph Celular["Celular (navegador)"]
        UI["app.js<br/>Vender · Productos · Resumen · Ajustes · Ayuda"]
        LS[("localStorage<br/>config, catálogo,<br/>cola de envíos, historial")]
        IDB[("IndexedDB<br/>fotos")]
        SW["sw.js<br/>service worker"]
        PANEL["analisis.js<br/>panel de análisis"]
        UI <--> LS
        UI <--> IDB
        SW -. cache .-> UI
    end
    subgraph Supabase
        API["PostgREST<br/>/rest/v1/rpc/*"]
        FN["Funciones SECURITY DEFINER<br/>(verifican la clave de tienda)"]
        DB[("PostgreSQL<br/>tablas con RLS cerrado")]
        API --> FN --> DB
    end
    NB["Notebook Python<br/>pandas · scikit-learn · statsmodels"]
    UI -- "RPC (XHR) + clave pública" --> API
    PANEL -- "analisis_ventas" --> API
    NB -- "exportar_ventas<br/>obtener_productos" --> API
```

- **No hay servidor propio**: la app son archivos estáticos y toda la lógica de servidor vive en funciones de PostgreSQL dentro de Supabase.
- **No hay compilación**: lo que está en `app/` es exactamente lo que se publica.

## Archivos

| Archivo | Responsabilidad |
|---|---|
| [`app/index.html`](../app/index.html) | Estructura de la caja: 5 pestañas y modales de producto y cobro. |
| [`app/app.js`](../app/app.js) | Toda la lógica de la caja: llamadas RPC, cola de envíos, escáner, catálogo, fotos, carrito, cobro, resumen y ayuda. |
| [`app/styles.css`](../app/styles.css) | Estilos sin variables CSS ni grid, para navegadores viejos. |
| [`app/sw.js`](../app/sw.js) | Service worker: precarga y estrategia de caché. |
| [`app/analisis.html` · `.js` · `.css`](../app/analisis.html) | Panel de análisis: gráficas SVG propias, pronóstico y tablas. |
| [`supabase/esquema.sql`](../supabase/esquema.sql) | Tablas, índices, RLS, funciones, permisos y vista. Idempotente. |

## Modelo de datos

```mermaid
erDiagram
    config {
        int id PK "siempre 1"
        text clave_tienda
        text nombre_tienda
    }
    productos {
        text codigo PK "código de barras"
        text nombre
        numeric precio
        int stock "null = sin control"
        bool tiene_foto
        int foto_version
        timestamptz actualizado
    }
    producto_fotos {
        text codigo PK, FK
        text foto "data:image/jpeg;base64"
        timestamptz actualizado
    }
    ventas {
        uuid id PK "lo genera el celular"
        timestamptz fecha "hora del cobro"
        numeric total
        int articulos
        text metodo_pago
        text vendedor
        text dispositivo
        timestamptz recibido "hora de llegada"
    }
    venta_items {
        bigint id PK
        uuid venta_id FK
        text codigo
        text nombre "copia al vender"
        numeric precio "copia al vender"
        int cantidad
        numeric subtotal
    }
    productos ||--o| producto_fotos : "tiene"
    ventas ||--|{ venta_items : "contiene"
```

Decisiones:

- **`venta_items` copia el nombre y el precio**: cambiar un precio no altera las ventas pasadas. Tampoco hay llave foránea a `productos`, para que una venta nunca falle por un producto que no existe todavía en el servidor.
- **Las fotos van en una tabla aparte**: bajar el catálogo sigue siendo rápido aunque haya miles de fotos. `foto_version` le dice al celular si su copia está vieja.
- **`fecha` y `recibido` son distintas**: una venta hecha sin internet conserva la hora real del cobro.

## API

Todo se llama como `POST {SUPABASE_URL}/rest/v1/rpc/{función}` con el encabezado `apikey: <clave pública>`. Si la clave es un JWT (`eyJ…`), también se manda `Authorization: Bearer <clave>`. Todas reciben `p_clave` (la clave de la tienda).

| Función | Parámetros (además de `p_clave`) | Devuelve |
|---|---|---|
| `obtener_productos` | — | Catálogo completo como un solo `jsonb`. Así se evita el límite de 1,000 filas de PostgREST. |
| `guardar_producto` | `p_codigo`, `p_nombre`, `p_precio` | Alta o actualización del producto. |
| `registrar_venta` | `p_venta jsonb` `{id, fecha, metodo_pago, vendedor, dispositivo, items:[{codigo, nombre, precio, cantidad}]}` | `{id, duplicada}`. |
| `resumen_ventas` | `p_desde`, `p_hasta` | Totales, desglose por forma de pago y más vendidos. |
| `guardar_foto` | `p_codigo`, `p_foto` (data URL JPEG, ≤ 600,000 caracteres; vacío = quitar) | Nueva `foto_version`. |
| `obtener_fotos` | `p_codigos text[]` (hasta 50) | `[{codigo, foto, foto_version}]`. |
| `analisis_ventas` | `p_desde`, `p_hasta`, `p_tz` (zona horaria) o `p_offset_min` | Un `jsonb` con todo lo que usa el panel (ver abajo). Periodo máximo: 400 días. |
| `exportar_ventas` | `p_desde`, `p_hasta`, `p_limite` (≤ 1000), `p_desplazamiento` | Un renglón por artículo vendido, paginado. |

Errores: la clave incorrecta lanza `errcode 28000`, que PostgREST devuelve como **HTTP 403**. Los datos inválidos devuelven **HTTP 400**.

## Seguridad

1. **RLS activado sin políticas** en todas las tablas: con la clave pública no se puede hacer `select`, `insert`, `update` ni `delete` directo.
2. **Solo funciones `SECURITY DEFINER`**:
   - corren con permisos del dueño y `search_path` fijo;
   - lo primero que hacen es llamar a `_verificar_clave(p_clave)`.
3. **Permisos mínimos**:
   - `execute` solo para las funciones públicas, a `anon` y `authenticated`;
   - las auxiliares (`_verificar_clave`, `_a_local`, `_ventas_locales`) están revocadas;
   - la vista `ventas_detalle` usa `security_invoker` y no es accesible para `anon`.
4. **El servidor recalcula**: el total de la venta se recalcula a partir de los artículos y no se confía en el que manda el celular. Las fotos se validan con una expresión regular y un tamaño máximo.
5. **El código no tiene secretos**: la URL, la clave pública y la clave de tienda se escriben en cada celular y se guardan en su `localStorage`.
6. **Rotación de la clave**: `update config set clave_tienda = '…'` deja fuera de inmediato a cualquier celular con la clave vieja.

> [!NOTE]
> Este modelo es una clave compartida por tienda, no un usuario por empleado. Es una decisión a propósito, para que configurar un celular sea simple. Para cuentas individuales, el siguiente paso sería Supabase Auth con políticas RLS por usuario.

## Sincronización sin conexión

```mermaid
sequenceDiagram
    participant C as Cajero
    participant A as app.js
    participant Q as Cola (localStorage)
    participant S as Supabase
    C->>A: Confirmar venta
    A->>A: id = UUID nuevo
    A->>Q: agregar {tipo: venta, datos}
    A-->>C: carrito vacío (al instante)
    loop cada 30 s, al volver la red, al volver a la app, tras cada venta o al tocar el estado
        A->>Q: tomar el primero
        A->>S: registrar_venta(id, …)
        alt éxito o duplicada
            S-->>A: ok
            A->>Q: quitar
        else sin red / servidor caído / clave incorrecta
            S--xA: error
            A->>A: reintentar después (se conserva)
        else datos inválidos (400)
            S-->>A: error
            A->>Q: mover a "errores" (no traba la cola)
        end
    end
    A->>S: obtener_productos (catálogo actualizado)
```

- **Guardado seguro**: la venta se escribe en la cola de `localStorage` **antes** de vaciar el carrito. Si el celular no tiene espacio y no se puede guardar, el carrito se conserva y se avisa.
- **Almacenamiento permanente**: al arrancar, la app pide `navigator.storage.persist()`. Con eso el navegador no borra la cola aunque el celular se quede sin espacio (Chrome lo concede a las apps instaladas en la pantalla de inicio).
- **Detección de "sin internet"**: `navigator.onLine` más el resultado del último intento. Muestra el aviso amarillo con las ventas pendientes, y el Resumen se calcula con el historial local.
- **Idempotencia**: el `id` de la venta lo genera el celular. `registrar_venta` hace `insert … on conflict (id) do nothing`: si la respuesta se perdió y se reintenta, la venta no se duplica ni se descuenta dos veces el inventario.
- **Orden**: la cola se procesa en orden (FIFO), con tres tipos de elementos: `venta`, `producto` y `foto`.
- **Catálogo**: después de subir la cola se baja el catálogo. Los cambios locales pendientes se mezclan encima, para que no "regrese" un precio viejo.
- **Fotos**:
  - se reducen a 400 px en un `<canvas>` y se guardan como JPEG con calidad 0.7 en IndexedDB (o en memoria si no hay IndexedDB);
  - se marcan como subidas solo si no cambiaron mientras se enviaban;
  - las ajenas se piden por lotes de hasta 50 y solo cuando la miniatura entra en pantalla (`IntersectionObserver`).

## Service worker

Estrategia **"primero lo guardado"**, pensada para señal mala:

```mermaid
sequenceDiagram
    participant P as Página
    participant W as sw.js
    participant C as Caché (copia guardada)
    participant S as Servidor de la app
    P->>W: abrir index.html
    W->>C: buscar
    C-->>W: copia guardada
    W-->>P: responde al instante (con o sin señal)
    par en segundo plano
        W->>S: ¿cambió algún archivo? (petición condicional, 304 si no)
        alt hay cambios y se descargaron todos
            W->>C: reemplazar la copia completa
        else sin red o falta alguno
            W->>W: no tocar nada, revisar la próxima vez
        end
    end
    Note over P,C: la versión nueva se usa la siguiente vez que se abre la app
```

- **Archivos de la app**:
  - siempre se sirven desde la caché, así que abren al instante aunque no haya señal o la señal sea tan débil que nada carga;
  - al abrir la app (como máximo cada 5 minutos) se revisa en segundo plano si el servidor tiene archivos distintos;
  - solo si se descargaron **todos** se reemplaza la copia: nunca se mezcla el `index.html` de una versión con el `app.js` de otra.
- **Primera instalación**: precarga todos los archivos con `cache: 'reload'`, para no guardar copias viejas de la caché HTTP.
- **Librería del escáner** (jsDelivr): primero la caché, porque nunca cambia (versión fija `2.3.8`).
- **Supabase** y las rutas `/rest/` y `/__*`: no pasan por el service worker.
- **`VERSION`** solo nombra la caché. No hace falta cambiarla al modificar archivos: cambiarla obliga a descargar todo desde cero. Si se agrega un archivo a la app, hay que sumarlo a `LOCALES`.

Todo esto lo comprueba [`pruebas/probar_sin_internet.py`](../pruebas/probar_sin_internet.py) con un navegador real.

## Análisis en SQL (`analisis_ventas`)

Una sola llamada devuelve todo lo que necesita el panel. Así el celular no descarga ventas individuales.

- **Hora local**: convierte con la zona horaria (`p_tz`) o con un desfase en minutos (`p_offset_min`), según lo que permita el navegador.
- **`serie_diaria`**: todos los días del periodo, incluidos los que tuvieron 0 ventas (`generate_series`).
- **`por_hora`**: tickets y total por día de la semana (1 = lunes) y hora.
- **`productos`**:
  - cantidad, ingreso, tickets, días con venta;
  - **demanda diaria media y su desviación estándar contando los días en 0**, con la identidad Σx² / n − x̄²;
  - clase ABC con funciones de ventana.
- **`pares`**: auto-unión de `venta_items` por ticket, con un mínimo de apariciones, lift > 1.2 y orden por apalancamiento.
- **`cambios_precio`**: tramos de precio por producto, con unidades por día y **unidades por cada 100 tickets de la tienda**.
- **`sin_movimiento`**, **`por_metodo`**, **`por_vendedor`**.

Las pruebas de [`pruebas/probar_sql.py`](../pruebas/probar_sql.py) comparan cada uno de estos números contra un cálculo independiente en pandas.

## Compatibilidad con celulares viejos

- JavaScript al estilo ES5: `var`, funciones normales, `XMLHttpRequest`, sin `?.`, sin `async/await` y sin módulos. Sí usa `Promise`, que existe desde Android 5 (Chrome) e iOS 8.
- CSS con prefijos `-webkit-` para flexbox y sin variables ni grid en la caja. El panel de análisis sí usa variables CSS, porque es una pantalla de consulta.
- La librería del escáner se carga solo al abrir la cámara, y la cámara se apaga al cambiar de pestaña o al bloquear la pantalla, para ahorrar batería.
