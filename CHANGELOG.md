# Cambios

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/). El número de versión es el de `VERSION` en `app/sw.js`.

## Herramientas - 2026-12-29

### Agregado
- **`herramientas/importar_catalogo.py`**: importa productos con código de barras, nombre, precio y foto desde una tienda en línea Ecometri (Supermercado Mercafacil).
  - Un perfil "tienda de barrio" deja unos 3.000 productos básicos.
  - El resultado se revisa en Excel antes de subirlo.
  - Sube a la base de datos con las mismas funciones que usa la app, con fotos de 400 px.
  - Repetirlo es seguro: no cambia tus precios.
  - Ver [docs/importar-catalogo.md](docs/importar-catalogo.md).
- Prueba automática `pruebas/probar_importar_catalogo.py`.

## [caja-v6.2] - 2026-12-29

### Corregido
- **Conectar otro celular fallaba por cómo escribe el teclado**: la app ahora corrige la mayúscula que el teclado pone al inicio de la clave pública, los espacios y saltos de línea, la URL sin `https://` o con `/rest/v1`, y la dirección del panel de Supabase. Los campos de Ajustes ya no se autocorrigen.
- El navegador ya no bloquea la URL escrita sin `https://`.

### Agregado
- Mensajes claros en español cuando falla la conexión: clave pública rechazada, clave de la tienda incorrecta o URL que no responde.
- La app rechaza la clave **secreta** de Supabase y no la guarda.
- Prueba automática `pruebas/probar_varios_celulares.py`.

## [caja-v6.1] - 2026-12-26

### Agregado
- **Detalle de cada venta**: en Resumen → "Ventas de este celular", al tocar una venta se ven sus productos con cantidad, precio por pieza y subtotal, además del total, la forma de pago, quién vendió y el pago y cambio en efectivo. Funciona sin internet.
- Las ventas hechas con versiones anteriores traen sus productos del servidor la primera vez que se abren. No hace falta volver a ejecutar `esquema.sql`.
- Prueba automática `pruebas/probar_detalle_venta.py`.

## [caja-v6] - 2026-12-26

### Agregado
- **Aviso "Sin internet"** en la pantalla Vender, con el número de ventas guardadas que esperan subir.
- **Resumen sin internet**: muestra lo vendido en ese celular.
- **Almacenamiento permanente** (`navigator.storage.persist()`): el navegador no borra las ventas pendientes aunque falte espacio.
- La app sincroniza también al volver a ella. Ajustes muestra la hora de la última sincronización correcta.
- Prueba automática `pruebas/probar_sin_internet.py` con un navegador real:
  - modo avión;
  - cerrar y reabrir sin internet;
  - reconexión sin duplicados;
  - señal débil;
  - actualización de versión.

### Cambiado
- **El service worker sirve primero la copia guardada**:
  - la app abre al instante aunque la señal sea muy mala;
  - las versiones nuevas se descargan completas en segundo plano y se usan al volver a abrir;
  - ya no hace falta cambiar `VERSION` en cada publicación.

### Corregido
- Si el celular no tiene espacio para guardar una venta, ya no se vacía el carrito: se avisa y se conserva.
- El aviso flotante ya no se parte en dos líneas sin necesidad.

## [caja-v5] - 2026-12-26

### Cambiado
- **Nuevo diseño de la caja**:
  - navegación abajo con iconos;
  - carrito con nombres completos y contador más grande;
  - barra de cobro fija con el total siempre a la vista;
  - ventanas que suben desde abajo;
  - resumen con cifras, barras por forma de pago y ranking;
  - ajustes agrupados en tarjetas.
- **Cobro más rápido**: botones grandes para la forma de pago, montos rápidos ("Exacto" y billetes) y el cambio resaltado en verde o rojo.
- **Productos**: etiqueta de existencias ("Quedan 3", "Agotado").
- Si el teclado en pantalla encoge la vista, se esconden la navegación y la barra de cobro.

## [caja-v4] - 2026-12-26

### Agregado
- Pestaña **Ayuda**: guía paso a paso y lista de primeros pasos que se palomea sola. Se abre la primera vez que se usa la app.
- Documentación completa en `docs/` y publicación automática en GitHub Pages.

### Corregido
- Cambiar de pestaña ya no borra las clases propias de cada sección.
- El servidor de prueba vuelve a traer los 2 productos de ejemplo.

## [caja-v3] - 2026-12-26

### Agregado
- **Panel de análisis** (`analisis.html`):
  - indicadores, tendencia y pronóstico Holt-Winters con prueba hacia atrás, días atípicos;
  - mapa de calor por hora, ABC/Pareto, resurtido, productos que se compran juntos;
  - efecto de los cambios de precio, dinero parado, formas de pago y cajas.
- Funciones SQL `analisis_ventas` y `exportar_ventas`.
- Notebook `analisis/analisis_ventas.ipynb`:
  - K-means, STL, validación cruzada temporal;
  - elasticidad log-log;
  - simulación Monte Carlo de agotamiento.
- Generador de datos de ejemplo y pruebas SQL contra PostgreSQL real comparadas con pandas.

### Cambiado
- `obtener_productos` devuelve un solo JSON, para no topar con el límite de 1,000 filas.
- El servidor de prueba usa PostgreSQL real y escucha en IPv4 e IPv6.

## [caja-v2] - 2026-12-26

### Agregado
- **Fotos de productos**: cámara o galería, giro, compresión a 400 px, carga diferida por lotes y funcionamiento sin conexión.
- **Edición de precio y nombre** tocando el producto en el carrito o en la pestaña Productos.

## [caja-v1] - 2026-12-26

### Agregado
- Caja con lectura de códigos por cámara o lector USB/Bluetooth, carrito, cobro con cálculo de cambio.
- Funcionamiento sin conexión con cola de envíos y ventas idempotentes por UUID.
- Alta de productos desconocidos, existencias, resumen de ventas y varios celulares.
- Esquema de Supabase con RLS cerrado y funciones protegidas por clave de tienda.
