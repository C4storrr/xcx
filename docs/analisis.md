# Análisis de datos

Hay dos herramientas:

| | Panel en la app | Notebook de Python |
|---|---|---|
| **Dónde** | Celular o computadora, en **Resumen → 📊 Análisis** | Computadora, con Jupyter o VS Code |
| **Para** | Decisiones del día a día | Análisis a fondo y experimentos |
| **Necesita** | Internet | Python y unas librerías |
| **Archivo** | [`app/analisis.html`](../app/analisis.html) | [`analisis/analisis_ventas.ipynb`](../analisis/analisis_ventas.ipynb) |

Las dos leen las ventas de **todos** los celulares desde Supabase.

---

## Panel en la app

Arriba se elige el **periodo** y cuántos **días tarda el proveedor** en surtir.

- Los periodos de 7, 30 y 90 días terminan **ayer**, para no comparar contra un día a medias.
- Toca cualquier gráfica para ver el detalle. **Ver tabla** muestra los números exactos.
- Respeta el tema claro u oscuro del celular.

<p align="center">
  <img src="img/analisis-tendencia.jpg" alt="Tendencia y pronóstico" width="260">
  <img src="img/analisis-abc.jpg" alt="ABC y resurtido" width="260">
</p>

### Qué muestra y cómo se calcula

| Sección | Qué responde | Cómo se calcula |
|---|---|---|
| **Indicadores** | ¿Cómo voy contra el periodo anterior? | Total, tickets, ticket promedio, artículos por ticket y venta por día, contra un periodo igual de largo justo antes. |
| **Tendencia y pronóstico** | ¿Cuánto voy a vender los próximos días? | Holt-Winters aditivo con tendencia amortiguada y estacionalidad semanal (ver abajo). |
| **Días atípicos** | ¿Qué días fueron raros? | Días cuyo error contra el modelo pasa de 3 desviaciones robustas. |
| **¿Cuándo se vende más?** | ¿A qué hora y qué día hay más clientes? | Mapa de calor de tickets por día de la semana y hora local. |
| **ABC (Pareto)** | ¿Qué productos importan de verdad? | Productos ordenados por ingreso: **A** hasta el 80% acumulado, **B** hasta el 95% y **C** el resto. |
| **Resurtido** | ¿Qué pido, cuándo y cuánto? | Punto de reorden con inventario de seguridad (ver abajo). |
| **Se compran juntos** | ¿Qué conviene acomodar cerca o promocionar juntos? | Reglas de asociación ordenadas por apalancamiento (ver abajo). |
| **Cambios de precio** | ¿Subir el precio bajó la venta? | Unidades por cada 100 tickets de la tienda, antes y después, con elasticidad de punto medio. |
| **Dinero parado** | ¿Qué no se movió? | Productos sin ventas en el periodo × existencias × precio. |
| **Formas de pago y cajas** | ¿Cómo pagan? ¿Cuánto vende cada caja? | Participación por método de pago, ventas y ticket promedio por vendedor. |

### Pronóstico

1. **Serie completa**: venta diaria del periodo. Los días sin ventas cuentan como 0, porque omitirlos inflaría el promedio.
2. **Modelo**: Holt-Winters aditivo con:
   - nivel, tendencia amortiguada (φ = 0.9) y estacionalidad de 7 días;
   - parámetros α, β y γ elegidos por búsqueda en rejilla, minimizando el error cuadrático.
3. **Atípicos**: con el modelo ajustado se calculan los residuos y su desviación robusta, σ = 1.4826 × MAD. Los días con |z| > 3 se marcan como atípicos y se reemplazan por el valor esperado. Así un apagón o la Nochebuena no deforman el pronóstico.
4. **Prueba hacia atrás**:
   - se entrena sin las últimas 2 semanas;
   - se pronostica ese tramo y se compara contra lo que de verdad pasó;
   - lo mismo se hace con el método ingenuo "igual que la semana pasada";
   - la métrica es el **WAPE** (suma de errores absolutos ÷ suma de ventas);
   - se usa el método que se equivocó menos.
5. **Rango probable** (aprox. 80%): ±1.28·σ·√(1 + k·α²), que se abre con cada día *k* hacia adelante.

### Resurtido

Para cada producto con existencias, con *d* = demanda media diaria, *σ* = su desviación estándar (contando los días con 0 ventas) y *L* = días de entrega:

```
inventario de seguridad = 1.65 · σ · √L                (≈ 95% de días sin agotarse)
punto de reorden        = d · L + inventario de seguridad
pedido sugerido         = d · (L + 7) + inventario de seguridad − existencia
```

| Estado | Condición |
|---|---|
| ⛔ **Agotado** | existencia ≤ 0 |
| ⛔ **Pedir hoy** | la existencia alcanza menos días que la entrega |
| ⚠️ **Pedir pronto** | existencia ≤ punto de reorden |
| ✅ **Suficiente** | lo demás |

### Productos que se compran juntos

Para cada par A–B, con *N* tickets en total:

| Medida | Fórmula | Significa |
|---|---|---|
| Soporte | tickets(A y B) / N | Qué tan común es el par. |
| Confianza A→B | tickets(A y B) / tickets(A) | De quienes llevan A, cuántos llevan B. |
| Lift | confianza A→B / (tickets(B) / N) | Cuántas veces más de lo que daría la casualidad. |
| Apalancamiento | soporte − soporte(A)·soporte(B) | Tickets "extra" que explica la relación. |

Ordenar solo por lift engaña: un par visto 3 veces puede tener un lift enorme por pura casualidad. Por eso:

- se exige un mínimo de **max(5, 0.5% de los tickets)** apariciones;
- se pide **lift > 1.2**;
- el orden es por **apalancamiento**.

### Cambios de precio

Comparar "unidades por día" antes y después engaña si toda la tienda vendió más o menos, por ejemplo en temporada alta. El panel compara las **unidades por cada 100 tickets de la tienda** y calcula la elasticidad de punto medio:

```
elasticidad = (% cambio en unidades por 100 tickets) / (% cambio en precio)
```

Con un solo cambio de precio y pocas semanas de datos, tómalo como una pista, no como una certeza.

---

## Notebook de ciencia de datos

[`analisis/analisis_ventas.ipynb`](../analisis/analisis_ventas.ipynb) repite el análisis del panel con más profundidad y agrega técnicas que no caben en un celular.

<p align="center"><img src="img/notebook-pronostico.png" alt="Pronóstico del notebook" width="640"></p>

| # | Pregunta | Técnica |
|---|---|---|
| 1 | ¿Cómo van las ventas? | Indicadores, promedio móvil de 7 días |
| 2 | ¿Cuándo se vende más? | Mapa de calor día × hora normalizado por número de días |
| 3 | ¿Qué productos importan? | Curva de Pareto y clasificación ABC |
| 4 | ¿Qué se compra junto? | Reglas de asociación: soporte, confianza, lift y apalancamiento |
| 5 | ¿Qué tipos de producto tengo? | **K-means** sobre rotación, ingreso, regularidad y variabilidad; *k* elegido por silueta |
| 6 | ¿Qué días fueron raros? | **Descomposición STL robusta** y z-score modificado (umbral 3.5) |
| 7 | ¿Cuánto voy a vender? | **Validación cruzada temporal** (4 bloques de 14 días) entre promedio, ingenuo estacional y ETS; rango del 80% a partir de los errores reales |
| 8 | ¿Afectó el precio? | **Regresión log-log** de unidades por 100 tickets, controlando día de la semana y tendencia, con intervalo de confianza |
| 9 | ¿Cuándo resurtir? | Punto de reorden y **simulación Monte Carlo** (bootstrap de 5,000 escenarios) del riesgo de agotarse |
| 10 | Resumen | Hallazgos en texto y exportación a CSV |

### Cómo usarlo

1. Instala Python 3.10 o más reciente y las librerías:
   ```bash
   pip install -r analisis/requirements.txt
   ```
2. Abre el notebook:
   ```bash
   cd analisis
   jupyter notebook analisis_ventas.ipynb
   ```
   También se puede abrir directamente en VS Code.
3. En la celda de **Configuración** elige la fuente:
   - `FUENTE = 'demo'`: usa 90 días de ventas inventadas, para probarlo sin datos propios. Si no existen, se generan solos.
   - `FUENTE = 'supabase'`: escribe `SUPABASE_URL`, `SUPABASE_KEY` (la **clave pública**, nunca la `service_role`) y `CLAVE_TIENDA`.
4. **Run All**. Al final imprime los hallazgos principales y guarda los CSV en `analisis/resultados/`.

Para no escribir las claves en el archivo, también se pueden pasar como variables de entorno:

```powershell
$env:CAJA_FUENTE = "supabase"
$env:CAJA_SUPABASE_URL = "https://xxxx.supabase.co"
$env:CAJA_SUPABASE_KEY = "clave-publica"
$env:CAJA_CLAVE = "clave-de-la-tienda"
jupyter notebook analisis/analisis_ventas.ipynb
```

> [!CAUTION]
> Si escribes tus claves dentro del notebook, **no lo subas a GitHub** con ellas. Usa las variables de entorno o bórralas antes de hacer commit.

### Cómo obtiene los datos

Usa las mismas funciones que la app, con la clave de la tienda:

- `exportar_ventas(desde, hasta, límite, desplazamiento)`: un renglón por artículo vendido. Se pide en páginas de 1,000 porque Supabase no devuelve más de 1,000 filas por llamada.
- `obtener_productos()`: el catálogo con existencias.

### Datos de ejemplo

[`analisis/generar_datos_demo.py`](../analisis/generar_datos_demo.py) crea 90 días de ventas realistas, siempre iguales gracias a la semilla fija. Incluyen patrones conocidos, para comprobar que el análisis los encuentra:

- fines de semana más fuertes, horas pico y crecimiento de 0.4% diario;
- Nochebuena (× 1.9) y Navidad (× 0.45);
- un apagón (× 0.25);
- pares que se compran juntos (pan dulce + leche, hielo + cerveza…);
- una subida de precio del refresco de cola con efecto en la demanda;
- productos que nunca se venden.

```bash
python analisis/generar_datos_demo.py          # escribe analisis/datos_demo/
```
