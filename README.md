# Caja: registro de ventas con código de barras

App web para registrar las ventas de una tienda escaneando códigos de barras con el celular. Está pensada para **celulares viejos** y guarda todo en una base de datos **Supabase**. Incluye un **panel de análisis de datos** y un **notebook de ciencia de datos** en Python.

No se instala desde ninguna tienda de apps: se abre en el navegador y se agrega a la pantalla de inicio.

<p align="center">
  <img src="docs/img/vender.jpg" alt="Pantalla Vender: carrito y barra de cobro" width="230">
  <img src="docs/img/cobrar.jpg" alt="Cobrar: forma de pago, billetes rápidos y cambio" width="230">
  <img src="docs/img/resumen.jpg" alt="Resumen de ventas del mes" width="230">
</p>

## Qué hace

| | |
|---|---|
| 📷 **Escanea** | Lee códigos con la cámara o con un lector USB/Bluetooth. |
| 📶 **Funciona sin internet** | Abre al instante aunque no haya señal. Cada venta se guarda primero en el celular y se sube sola cuando vuelve la conexión, sin duplicarse. |
| 🔁 **No duplica ventas** | Cada venta lleva un identificador único: aunque un envío se repita, cuenta una sola vez. |
| 🏷️ **Productos** | Un código desconocido se da de alta al momento. Precio, nombre y foto se editan desde cualquier celular. |
| 📦 **Existencias** | Se descuentan con cada venta y el análisis avisa cuándo resurtir. |
| 📊 **Resumen** | Total de hoy, ayer, la semana o el mes, por forma de pago, y productos más vendidos. Toca una venta de este celular para ver sus productos y cantidades. |
| 🔬 **Análisis** | Tendencia, pronóstico, horas pico, ABC/Pareto, productos que se compran juntos, días atípicos, efecto de los precios. |
| ❓ **Ayuda** | Guía paso a paso dentro de la app, con una lista de primeros pasos que se palomea sola. |
| 📱 **Varios celulares** | Todos comparten el mismo catálogo y las mismas ventas. |

## Empezar en 3 pasos

1. **Base de datos**: crea un proyecto gratis en [Supabase](https://supabase.com) y ejecuta [`supabase/esquema.sql`](supabase/esquema.sql) en el SQL Editor.
2. **Publicar la app**: sube la carpeta [`app/`](app/) a Netlify Drop, o activa GitHub Pages en este repositorio (ya trae el flujo que la publica).
3. **Cada celular**: abre la dirección y escribe en **Ajustes** la URL de Supabase, la clave pública y la clave de la tienda.

La guía completa está en **[docs/instalacion.md](docs/instalacion.md)**.

## Documentación

| Documento | Para quién | Contenido |
|---|---|---|
| [Instalación](docs/instalacion.md) | Dueño de la tienda | Crear la base de datos, publicar la app, configurar celulares, actualizar. |
| [Uso diario](docs/uso.md) | Quien atiende la caja | Vender, cobrar, productos y fotos, trabajar sin internet, problemas comunes. |
| [Importar catálogo](docs/importar-catalogo.md) | Dueño de la tienda | Cargar de una vez cientos de productos con foto desde una tienda en línea. |
| [Análisis de datos](docs/analisis.md) | Dueño / analista | Qué muestra el panel, cómo se calcula cada cosa y cómo usar el notebook. |
| [Arquitectura](docs/arquitectura.md) | Desarrolladores | Cómo está hecho: modelo de datos, API, seguridad, sincronización, fotos. |
| [Desarrollo y pruebas](docs/desarrollo.md) | Desarrolladores | Servidor local, pruebas de la base de datos, datos de ejemplo, convenciones. |
| [Cambios](CHANGELOG.md) | Todos | Historial de versiones. |

## Estructura del repositorio

```
app/                    La app web (lo único que se publica)
  index.html, app.js, styles.css      caja: vender, productos, resumen, ajustes, ayuda
  analisis.html, analisis.js/.css     panel de análisis de datos
  sw.js, manifest.json, icon*         funcionamiento sin internet e instalación
supabase/esquema.sql    Tablas, seguridad y funciones (se ejecuta en Supabase)
analisis/               Notebook de ciencia de datos y generador de datos de ejemplo
pruebas/                Servidor local con PostgreSQL real y pruebas de la base de datos
docs/                   Documentación
.github/workflows/      Publicación automática en GitHub Pages
```

## Tecnología

- **Frontend**: HTML, CSS y JavaScript sin frameworks ni compilación, escrito al estilo ES5 para que funcione en Android 5+ y iOS 11+. Usa un service worker para funcionar sin conexión, localStorage como cola de envíos e IndexedDB para las fotos.
- **Lectura de códigos**: [html5-qrcode](https://github.com/mebjas/html5-qrcode). Se carga solo cuando se abre la cámara.
- **Backend**: [Supabase](https://supabase.com) (PostgreSQL). Las tablas están cerradas y todo pasa por funciones `SECURITY DEFINER` que exigen la clave de la tienda.
- **Análisis**:
  - en SQL (agregados, ABC, canasta);
  - en JavaScript (Holt-Winters, detección de atípicos, punto de reorden);
  - en Python (pandas, scikit-learn, statsmodels).

## Licencia

[MIT](LICENSE).
