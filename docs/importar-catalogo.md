# Importar productos con foto desde una tienda en línea

El script [`herramientas/importar_catalogo.py`](../herramientas/importar_catalogo.py) carga de una vez cientos de productos (código de barras, nombre, precio y foto) en tu base de datos. Así no tienes que darlos de alta uno por uno desde el celular.

Viene preparado para **Supermercado Mercafacil** (La Calera), que vende en línea con la plataforma Ecometri. Sus precios son parecidos a los de una tienda de barrio de la zona. Por ejemplo, la Papa Margarita Pollo 36 g está a $2.500.

> [!IMPORTANT]
> Los datos y las fotos son de esa tienda. Úsalos solo para tu catálogo interno (la app no es pública) y no los publiques en otro lado.
> El script pide con pausas para no cargar su servidor. Bájalo de vez en cuando, por ejemplo una vez al mes para revisar precios, no todos los días.

## Qué necesitas

- Python 3.9 o más reciente en tu computadora.
- Instalar una librería, una sola vez:
  ```bash
  pip install -r herramientas/requirements.txt
  ```
- Los datos de conexión que pusiste en **Ajustes** de la app: la URL de Supabase, la clave pública y la clave de la tienda.

## Paso 1: bajar el catálogo

```bash
python herramientas/importar_catalogo.py bajar
```

Tarda unos 5 minutos (hace pausas a propósito). Crea la carpeta `importacion/` con estos archivos:

| Archivo | Qué tiene |
|---|---|
| `catalogo.csv` | Los productos que suele vender una **tienda de barrio no muy grande**: unos 3.000. Columnas: `codigo;nombre;precio;categoria;precio_oferta;foto_url`. |
| `fuera_del_perfil.csv` | Lo que quedó fuera y por qué: mayoreo (pacas, arrobas, displays, combos), productos especiales o importados, tamaños muy grandes, precio alto o algo que no es básico. Si quieres algo de aquí, copia la fila a `catalogo.csv`. |
| `descartados.csv` | Productos sin código de barras válido. Esos no se pueden escanear. |

Opciones:

- `--perfil todo`: baja el catálogo completo (unos 8.200 productos con código válido).
- `--categorias snacks,bebidas-y-refrescos`: solo esas categorías. Las que hay: `lacteos-huevos-y-refrigerados`, `bebidas-y-refrescos`, `pollo-carne-y-pescado`, `mascotas`, `licores-y-cigarrillos`, `hogar-y-limpieza`, `despensa`, `galletas-reposteria-y-panaderia`, `cuidado-personal` y `snacks`.
- `--codigos mis_codigos.txt`: solo los códigos de ese archivo, uno por línea. Sirve si ya tienes la lista de lo que vendes.

## Paso 2: revisar en Excel

Abre `importacion/catalogo.csv` con Excel:

1. **Borra las filas de lo que no vendes.**
2. **Cambia los precios por los tuyos.** El script entiende `2500`, `2.500` y `2500,00`.
3. Guarda con **Guardar como → CSV**. No importa si Excel lo guarda con `;` o con `,`.

## Paso 3: probar sin subir

```bash
python herramientas/importar_catalogo.py subir --prueba
```

Revisa el archivo, baja las fotos y las prepara, pero **no sube nada**. Al final dice cuántas fotos son y cuánto espacio ocuparían.

## Paso 4: subir

```bash
python herramientas/importar_catalogo.py subir --url https://xxxx.supabase.co --clave-publica sb_publishable_...
```

- Te pide la **clave de la tienda**. No se ve mientras la escribes.
- Usa la **clave pública**, la misma de Ajustes. Si pones la secreta (`sb_secret_…`), el script la rechaza.
- Crea los productos y les pone la foto, reducida a 400 px igual que la app.
- En cada celular toca el botón de arriba para sincronizar, y aparecen los productos nuevos con su foto.

### Es seguro repetirlo

- Los productos que **ya tienes no se tocan**: ni el nombre ni el precio.
- Solo se pone foto a los que **no tenían**.
- Si se corta el internet o lo detienes, vuelve a correrlo y sigue donde iba. Las fotos ya bajadas se guardan en `importacion/fotos/`.

Opciones:

| Opción | Para qué |
|---|---|
| `--actualizar` | Cambiar también nombre y precio de los productos que ya tienes. Úsala con cuidado: pone los precios del archivo. |
| `--reemplazar-fotos` | Cambiar la foto también a los que ya tenían. |
| `--sin-fotos` | Subir solo nombre y precio. |

## Espacio en Supabase

Cada foto ocupa unos **13 KB**. Los 3.000 productos de tienda de barrio con foto son unos **40 MB** de los 500 MB del plan gratis. Si subes más de 5.000 fotos, el script pregunta antes de seguir.

## Usar otra tienda Ecometri

Cambia `TIENDA` y `TELEFONO` al inicio del script por los que salen en la dirección de esa tienda (`https://TIENDA.ecometri.shop/TELEFONO/...`). Las listas del perfil "tienda de barrio" (`BASICOS`, `MAYOREO`, `ESPECIAL` y los topes de precio) están en el mismo archivo y se pueden ajustar.
