# Cambios

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/). El número de versión es el de `VERSION` en `app/sw.js`.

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
