# Instalación

Tiempo total: unos 20 minutos. No necesitas saber programar.

1. [Crear la base de datos en Supabase](#1-crear-la-base-de-datos)
2. [Publicar la app](#2-publicar-la-app)
3. [Configurar cada celular](#3-configurar-cada-celular)
4. [Cargar productos](#4-cargar-productos)
5. [Actualizar a una versión nueva](#5-actualizar-a-una-versión-nueva)

---

## 1. Crear la base de datos

1. Crea una cuenta gratis en [supabase.com](https://supabase.com) y luego un **proyecto nuevo**. Elige la región más cercana a tu tienda.
2. Abre **SQL Editor → New query**.
3. Pega **todo** el contenido de [`supabase/esquema.sql`](../supabase/esquema.sql) y pulsa **Run**.
4. En esa misma ventana define la **clave de la tienda**. Es la "contraseña" que pedirá cada celular:
   ```sql
   update config set clave_tienda = 'una-clave-dificil', nombre_tienda = 'Mi Tienda';
   ```
5. Ve a **Project Settings → API** (o **API Keys**) y copia estos dos datos:
   - **Project URL**: algo como `https://abcdxyz.supabase.co`.
   - **Clave pública**: la `anon` (empieza con `eyJ…`) o la `publishable` (empieza con `sb_publishable_…`).

> [!WARNING]
> **Nunca** pongas en la app la clave `service_role` ni la `secret`: esas claves saltan toda la seguridad.

### Seguridad, en pocas palabras

- Las tablas quedan **cerradas**: con la URL y la clave pública nadie puede leerlas ni modificarlas directamente.
- La app solo puede llamar a las funciones del esquema, y **cada una exige la clave de la tienda**.
- **Si se pierde un celular** o se va un empleado, cambia la clave con el `update` del paso 4. Escribe la nueva en los demás celulares.

Los detalles técnicos están en [arquitectura.md](arquitectura.md#seguridad).

## 2. Publicar la app

La cámara del celular **solo funciona si la página se abre con `https://`**. Cualquiera de estas opciones es gratis y lo da.

### Opción A: Netlify Drop (la más fácil)

1. Entra a [app.netlify.com/drop](https://app.netlify.com/drop).
2. Arrastra la carpeta **`app`**: solo esa, no todo el repositorio.
3. Te da una dirección como `https://nombre-raro.netlify.app`. En la configuración del sitio puedes cambiarle el nombre.

### Opción B: GitHub Pages (si el código está en GitHub)

El repositorio ya trae el flujo [`.github/workflows/pages.yml`](../.github/workflows/pages.yml), que publica la carpeta `app/` cada vez que subes cambios a la rama `main`.

1. En GitHub abre tu repositorio y entra a **Settings → Pages**.
2. En **Build and deployment → Source** elige **GitHub Actions**.
3. Sube cualquier cambio a `main`, o entra a **Actions → Publicar app en GitHub Pages → Run workflow**.
4. La app queda en `https://TU-USUARIO.github.io/NOMBRE-DEL-REPO/`.

> [!NOTE]
> Con una cuenta gratuita, GitHub Pages solo funciona en repositorios **públicos**. Es seguro: el código no contiene ninguna clave. Cada celular escribe sus datos de conexión en Ajustes y se guardan solo en ese celular.

### Opción C: Cloudflare Pages u otro hosting

Sirve cualquier hosting de archivos estáticos con https. Sube el contenido de `app/`: no hace falta compilar nada.

## 3. Configurar cada celular

1. Abre la dirección de la app en **Chrome** (Android) o **Safari** (iPhone).
2. La primera vez se abre la pestaña **Ayuda** con una lista de primeros pasos. Toca **Ajustes**.
3. Escribe:
   - **URL de Supabase** y **clave pública** del paso 1.5.
   - **Clave de la tienda** del paso 1.4.
   - **Nombre del vendedor / caja**: distinto en cada celular, por ejemplo `Caja 1 - María`. Sirve para saber quién vendió qué.
   - **Símbolo de moneda**, si no es `$`.
4. Pulsa **Guardar y probar conexión**. Debe decir `✓ Conexión correcta`. Si no, el mensaje rojo dice qué dato revisar.
5. Instálala como app:
   - **Android**: menú **⋮ → Agregar a pantalla de inicio**.
   - **iPhone**: botón **Compartir → Agregar a inicio**.

### Conectar más celulares

No hay límite: todos los celulares usan **los mismos tres datos** (URL, clave pública y clave de la tienda) y cada uno un nombre de caja distinto.

- La clave pública es larga. En vez de escribirla a mano, cópiala desde Ajustes del celular que ya funciona (o desde Supabase), mándatela por WhatsApp y pégala en el otro celular.
- La app corrige sola lo que suelen meter los teclados: mayúscula al inicio, espacios, saltos de línea, la URL sin `https://` o con `/rest/v1` al final, e incluso la dirección del panel de Supabase.
- La **clave de la tienda** sí se escribe exactamente igual que en Supabase, con las mismas mayúsculas.
- Si por error pegas la clave **secreta** (`sb_secret_…`), la app la rechaza y no la guarda.

### Requisitos del celular

- Android 5 o más reciente con Chrome actualizado, o iPhone con iOS 11 o más reciente.
- Si la cámara no enfoca de cerca (pasa en muchos celulares baratos), conviene un **lector de códigos USB (con adaptador OTG) o Bluetooth**. Se consiguen económicos y leen al instante.

## 4. Cargar productos

Hay dos formas, y se pueden combinar:

- **Sobre la marcha**: escanea un producto. Si la app no lo conoce, pide nombre y precio y lo da de alta para todos los celulares.
- **De golpe**: en Supabase entra a **Table Editor → productos → Insert → Import data from CSV**. El archivo debe tener las columnas:

  ```csv
  codigo,nombre,precio,stock
  7501055363063,Refresco cola 600ml,18.50,24
  7501000111206,Galletas Marías,15.00,
  ```

  Deja `stock` vacío en los productos cuyas existencias no quieras controlar.

- **Con foto, desde una tienda en línea**: el script `herramientas/importar_catalogo.py` baja unos 3.000 productos típicos de tienda de barrio con su foto. Los revisas en Excel y los sube. Ver [importar-catalogo.md](importar-catalogo.md).

## 5. Actualizar a una versión nueva

1. **Base de datos**: vuelve a pegar y ejecutar **completo** `supabase/esquema.sql` en el SQL Editor. Es seguro: no borra datos, solo agrega o actualiza tablas y funciones.
2. **App**: vuelve a publicar la carpeta `app/`. Con GitHub Pages basta con subir los cambios a `main`.
3. **Los celulares se actualizan solos**:
   - al abrir la app con internet, revisa en segundo plano si hay cambios y los descarga;
   - la versión nueva se ve **la siguiente vez** que se abre la app;
   - mientras tanto se sigue usando la anterior, así que nunca se queda a medias.

> [!TIP]
> Si agregas un archivo nuevo a `app/`, súmalo a la lista `LOCALES` de [`app/sw.js`](../app/sw.js) para que también funcione sin internet.

## Plan gratuito de Supabase

- **Espacio**: 500 MB, suficiente para años de ventas de una tienda y unas 10,000 fotos de productos.
- **Pausa por inactividad**: los proyectos gratis **se pausan si pasan 7 días sin uso**. Con ventas diarias no pasa. Si cierras una semana, al volver entra a supabase.com y pulsa **Restore project**.
- **Mientras está pausado no se pierde nada**: las ventas se quedan guardadas en los celulares y se suben cuando el proyecto vuelve.
