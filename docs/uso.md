# Uso diario

Esta misma guía está dentro de la app, en la pestaña **Ayuda**.

## La pantalla

Arriba está el nombre de la caja y el **estado de la sincronización**. Abajo está la **barra de navegación**, al alcance del pulgar:

<p align="center"><img src="img/vender.jpg" alt="Pantalla Vender" width="260"></p>

| Pestaña | Para qué sirve |
|---|---|
| **Vender** | Escanear, armar el carrito y cobrar. |
| **Productos** | Ver el catálogo, buscar y editar precio, nombre o foto. |
| **Resumen** | Cuánto se vendió (todos los celulares) y las ventas de este celular. Desde aquí se abre el **📊 Análisis**. |
| **Ajustes** | Datos de conexión, nombre de la caja y envíos pendientes. |
| **Ayuda** | Guía paso a paso y lista de primeros pasos. |

## Vender

1. En **Vender** toca **📷 Escanear** y apunta al código de barras a unos 10–15 cm, con buena luz.
2. Suena un bip y el producto aparece en el carrito. Escanear otra vez el mismo producto suma 1.
3. Ajusta las cantidades con **−** y **+**. Si bajas a 0, el producto sale del carrito. El total y el botón **Cobrar** siempre están a la vista en la barra de abajo.
4. Si un código no se deja leer, escríbelo en el cuadro **Código** y toca **Agregar**.

**Con lector USB o Bluetooth**: toca el cuadro **Código** y dispara el lector. Estos lectores "escriben" el código y pulsan Enter, así que cada lectura se agrega sola.

## Cobrar

1. Toca **Cobrar** en la barra de abajo.
2. Toca la forma de pago: **💵 Efectivo**, **💳 Tarjeta** o **📲 Transferencia**.
3. En efectivo, toca **Exacto** o el billete con que paga el cliente (o escribe la cantidad). El cambio aparece en verde; si falta dinero, en rojo.
4. Toca **Confirmar venta**.

<p align="center"><img src="img/cobrar.jpg" alt="Ventana de cobro" width="260"></p>

**Vaciar** (arriba del carrito) borra el carrito sin registrar nada.

## Productos, precios y fotos

- **Dar de alta**: escanea el producto. Si es nuevo, la app pide nombre y precio.
- **Editar**: toca el producto en el carrito o en la pestaña **Productos**. La ficha se abre con el cursor en el precio.
- **Foto**: en la ficha, **📷 Tomar foto** abre la cámara y **🖼 Galería** usa una foto guardada. **↻** la gira y **Quitar** la borra.
  - Las fotos se reducen a 400 px y se comprimen solas (unos 20–60 KB cada una).
  - Así suben rápido aunque la señal sea mala.
- **Precios**: un precio nuevo cuenta para las ventas que siguen. Las ventas anteriores conservan el precio con el que se hicieron.
- **Existencias**: se cargan en Supabase (columna `stock` de la tabla `productos`) y se descuentan con cada venta.

Todos los cambios llegan a los demás celulares, incluso los que se hacen sin internet: se suben al volver la conexión.

## Sin internet

La app está hecha para seguir vendiendo cuando falla la señal. El botón de la esquina indica el estado:

| Botón | Significado | Qué hacer |
|---|---|---|
| 🟢 `Al día` | Todo está en la base de datos. | Nada. |
| 🟡 `3 pendientes` | Hay ventas o cambios esperando subir. | Nada: se suben solos cada 30 segundos. |
| 🟡 `⟳ Subiendo…` | Se están enviando ahora mismo. | Esperar. |
| 🔴 `Sin conexión` | No hay internet. | Seguir vendiendo normal. |
| 🔴 `⚠ Clave incorrecta` | La clave de la tienda cambió o está mal escrita. | Corregirla en Ajustes. |
| 🔴 `⚠ Error` | El servidor no respondió bien. | Ver el detalle en Ajustes. |
| 🔴 `⚙ Configurar` | Faltan los datos de conexión. | Llenar Ajustes. |

Tocar el botón fuerza la sincronización en ese momento.

> [!IMPORTANT]
> **No borres los datos del navegador ni desinstales la app mientras haya pendientes.** Esas ventas solo existen en ese celular hasta que se suben.

## Ver cuánto se ha vendido

- **Resumen → Ver**: total de hoy, ayer, los últimos 7 días o el mes, de **todos** los celulares. Incluye el desglose por forma de pago y los más vendidos.
- Abajo está la lista de ventas hechas en **este** celular, cada una con su estado: subida o pendiente.
- **📊 Análisis de datos y pronósticos**: ver [analisis.md](analisis.md).
- **Desde la computadora**: en Supabase abre el **SQL Editor** y ejecuta:
  ```sql
  select * from ventas_detalle order by fecha desc;
  ```
  El resultado se puede descargar como CSV y abrir en Excel.

## Varios celulares

1. Abre la misma dirección de la app en cada celular.
2. Escribe los mismos datos de conexión, pero un **nombre de caja o vendedor distinto** en cada uno.
3. El catálogo, los precios y las fotos se comparten. El análisis muestra cuánto vendió cada caja.

## Problemas comunes

| Problema | Solución |
|---|---|
| **La cámara no abre** | Da permiso de cámara al navegador. La app debe abrirse con `https://`. |
| **La cámara no lee** | Más luz, aleja un poco el celular y mantenlo quieto. Si la cámara no enfoca de cerca, usa un lector USB o Bluetooth. |
| **Se queda en "pendientes"** | Revisa el internet y toca el botón de estado. Si nadie usó la app en 7 días, el proyecto de Supabase se pausó: reactívalo en supabase.com con **Restore project**. |
| **Dice "con error"** | El servidor rechazó un dato, por ejemplo un precio inválido. En **Ajustes** ves el detalle; con **Descartar errores** lo quitas de la cola. |
| **Otro celular no ve un producto nuevo** | Toca el botón de estado para sincronizar. El catálogo también se actualiza solo. |
| **La app se ve vieja después de actualizar** | Ciérrala por completo y vuelve a abrirla con internet. |
