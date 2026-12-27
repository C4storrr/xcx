/*
 * Panel de análisis de ventas.
 * Los cálculos pesados (sumas, ABC, canasta) los hace la base de datos con analisis_ventas();
 * aquí se hacen el pronóstico (Holt-Winters con estacionalidad semanal), la detección de días
 * atípicos y las recomendaciones de resurtido, y se dibujan las gráficas en SVG sin librerías.
 */
(function () {
  'use strict';

  // ------------------------------------------------------------------ utilidades
  function $(id) { return document.getElementById(id); }
  function leer(k, def) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } }
  var cfg = leer('caja.cfg', {});
  var MON = cfg.moneda || '$';
  var DIAS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
  var DIAS_LARGO = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
  var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var SVGNS = 'http://www.w3.org/2000/svg';

  function num(n) { return parseFloat(n) || 0; }
  function miles(s) { return s.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function dinero(n, dec) {
    var v = num(n), d = dec === undefined ? (Math.abs(v) < 1000 ? 2 : 0) : dec;
    var p = Math.abs(v).toFixed(d).split('.');
    return (v < 0 ? '-' : '') + MON + miles(p[0]) + (p[1] ? '.' + p[1] : '');
  }
  function entero(n) { return miles(String(Math.round(num(n)))); }
  function compacto(n) {
    var v = num(n);
    if (Math.abs(v) >= 1e6) return MON + (v / 1e6).toFixed(1).replace('.0', '') + 'M';
    if (Math.abs(v) >= 1e4) return MON + Math.round(v / 1e3) + 'K';
    return MON + miles(String(Math.round(v)));
  }
  function pct(x, dec) { return (num(x) * 100).toFixed(dec === undefined ? 0 : dec) + '%'; }
  function aFecha(s) { var p = String(s).substr(0, 10).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function dowLunes(d) { return (d.getDay() + 6) % 7; }
  function fCorta(d) { return d.getDate() + ' ' + MESES[d.getMonth()]; }
  function fDia(d) { return DIAS[dowLunes(d)].toLowerCase() + ' ' + fCorta(d); }
  function inicioDia(d) { var x = new Date(d.getTime()); x.setHours(0, 0, 0, 0); return x; }
  function sumarDias(d, n) { var x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
  function mismaFecha(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }

  // crea un elemento con texto seguro (los nombres de productos vienen de la base de datos)
  function el(tag, clase, texto) {
    var e = document.createElement(tag);
    if (clase) e.className = clase;
    if (texto !== undefined && texto !== null) e.textContent = texto;
    return e;
  }
  function svg(tag, attrs, padre) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) if (attrs.hasOwnProperty(k)) e.setAttribute(k, attrs[k]);
    if (padre) padre.appendChild(e);
    return e;
  }
  function texto(padre, x, y, t, attrs) {
    var a = attrs || {}; a.x = x; a.y = y;
    var e = svg('text', a, padre); e.textContent = t; return e;
  }
  // las gráficas se dibujan al ancho real del contenedor para que el texto no se encoja en celulares
  function ancho(cont) { return Math.max(300, Math.round(cont.clientWidth || 720)); }
  function css(nombre) { return getComputedStyle(document.body).getPropertyValue(nombre).trim(); }
  function oscuro() { return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches; }
  function vaciar(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }

  // tabla genérica: columnas [{t: título, num: bool}], filas = arreglos de valores (texto o nodo)
  function tabla(columnas, filas) {
    var cont = el('div', 'tabla-scroll'), t = el('table'), thead = el('thead'), tr = el('tr');
    columnas.forEach(function (c) { tr.appendChild(el('th', c.num ? 'num' : '', c.t)); });
    thead.appendChild(tr); t.appendChild(thead);
    var tb = el('tbody');
    filas.forEach(function (f) {
      var r = el('tr');
      f.forEach(function (v, i) {
        var td = el('td', columnas[i].num ? 'num' : '');
        if (v && v.nodeType) td.appendChild(v); else td.textContent = v == null ? '' : v;
        r.appendChild(td);
      });
      tb.appendChild(r);
    });
    t.appendChild(tb); cont.appendChild(t);
    return cont;
  }
  function estadoNodo(nivel, etiqueta) {      // estado = color + ícono + palabra (nunca solo color)
    var iconos = { good: '✓', warning: '⚠', serious: '⚠', critical: '⛔' };
    var s = el('span', 'estado');
    var i = el('i'); i.style.background = css('--' + nivel);
    s.appendChild(i); s.appendChild(document.createTextNode(iconos[nivel] + ' ' + etiqueta));
    return s;
  }

  // ------------------------------------------------------------------ tooltip (mouse, toque y teclado)
  var tip = $('tooltip'), tips = [];
  function filaTip(valor, etiqueta, color) {
    var d = el('div');
    if (color) { var k = el('i', 'tk'); k.style.borderTopColor = color; d.appendChild(k); }
    d.appendChild(el('span', 'tv', valor));
    if (etiqueta) { d.appendChild(document.createTextNode(' ')); d.appendChild(el('span', 'tl', etiqueta)); }
    return d;
  }
  function mostrarTip(nodos, x, y) {
    vaciar(tip);
    nodos.forEach(function (n) { tip.appendChild(n); });
    tip.className = 'tooltip';
    var w = tip.offsetWidth, h = tip.offsetHeight;
    var left = Math.min(Math.max(8, x + 14), window.innerWidth - w - 8);
    var top = y - h - 14; if (top < 8) top = y + 18;
    tip.style.left = left + 'px'; tip.style.top = top + 'px';
  }
  function ocultarTip() { tip.className = 'tooltip oculto'; }
  function registrarTip(nodo, fn) { nodo.setAttribute('data-tip', tips.length); nodo.setAttribute('tabindex', '0'); tips.push(fn); }
  function buscarTip(t) {
    while (t && t.getAttribute) { if (t.getAttribute('data-tip') != null) return t; t = t.parentNode; }
    return null;
  }
  function alPuntero(e) {
    var p = e.touches ? e.touches[0] : e;
    var t = buscarTip(e.target);
    if (t) mostrarTip(tips[+t.getAttribute('data-tip')](), p.clientX, p.clientY);
    else if (!e.target.getAttribute || e.target.getAttribute('data-cruz') == null) ocultarTip();
  }
  document.addEventListener('mousemove', alPuntero);
  document.addEventListener('touchstart', alPuntero);
  document.addEventListener('focusin', function (e) {
    var t = buscarTip(e.target);
    if (!t) return;
    var r = t.getBoundingClientRect();
    mostrarTip(tips[+t.getAttribute('data-tip')](), r.left + r.width / 2, r.top);
  });
  document.addEventListener('focusout', ocultarTip);
  window.addEventListener('scroll', ocultarTip);

  // ------------------------------------------------------------------ datos
  function rpc(fn, params) {
    return new Promise(function (resolve, reject) {
      if (!cfg.url || !cfg.key || !cfg.clave) { reject({ mensaje: 'Primero configura la conexión en la pestaña Ajustes de la caja.' }); return; }
      var xhr = new XMLHttpRequest();
      xhr.open('POST', cfg.url.replace(/\/+$/, '') + '/rest/v1/rpc/' + fn, true);
      xhr.timeout = 60000;
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.setRequestHeader('apikey', cfg.key);
      if (/^eyJ/.test(cfg.key)) xhr.setRequestHeader('Authorization', 'Bearer ' + cfg.key);
      xhr.onload = function () {
        var d = null; try { d = JSON.parse(xhr.responseText); } catch (e) { }
        if (xhr.status >= 200 && xhr.status < 300) resolve(d);
        else if (xhr.status === 404) reject({ mensaje: 'Falta la función ' + fn + ' en la base de datos: vuelve a ejecutar esquema.sql en Supabase.' });
        else reject({ mensaje: (d && d.message) || ('Error ' + xhr.status) });
      };
      xhr.onerror = xhr.ontimeout = function () { reject({ mensaje: 'Sin conexión con el servidor. El análisis necesita internet.' }); };
      params.p_clave = cfg.clave;
      xhr.send(JSON.stringify(params));
    });
  }
  function zona() {
    try { var z = Intl.DateTimeFormat().resolvedOptions().timeZone; if (z) return { p_tz: z }; } catch (e) { }
    return { p_offset_min: new Date().getTimezoneOffset() };
  }
  function rango(valor) {
    var hoy = inicioDia(new Date()), ini, fin;
    if (valor === 'mes') { ini = new Date(hoy.getFullYear(), hoy.getMonth(), 1); fin = sumarDias(hoy, 1); }
    else if (valor === 'mes_ant') { ini = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1); fin = new Date(hoy.getFullYear(), hoy.getMonth(), 1); }
    else { fin = hoy; ini = sumarDias(hoy, -(+valor)); }      // últimos N días completos (sin hoy)
    var dias = Math.round((fin - ini) / 864e5);
    return { ini: ini, fin: fin, dias: dias, prevIni: sumarDias(ini, -dias), prevFin: ini };
  }
  function pedir(desde, hasta) {
    var p = zona(); p.p_desde = desde.toISOString(); p.p_hasta = hasta.toISOString();
    return rpc('analisis_ventas', p);
  }

  // ------------------------------------------------------------------ ciencia de datos (en el navegador)
  // Holt-Winters aditivo con tendencia amortiguada y estacionalidad semanal (m = 7).
  function holtWinters(y, m, a, b, g, phi) {
    var n = y.length, L = 0, T = 0, S = [], aj = [], i;
    for (i = 0; i < m; i++) L += y[i] / m;
    var L2 = 0; for (i = m; i < 2 * m; i++) L2 += y[i] / m;
    T = (L2 - L) / m;
    for (i = 0; i < m; i++) S[i] = y[i] - L;
    var sse = 0;
    for (var t = m; t < n; t++) {
      var pred = L + phi * T + S[t - m];
      aj[t] = pred; sse += (y[t] - pred) * (y[t] - pred);
      var Ln = a * (y[t] - S[t - m]) + (1 - a) * (L + phi * T);
      T = b * (Ln - L) + (1 - b) * phi * T;
      S[t] = g * (y[t] - Ln) + (1 - g) * S[t - m];
      L = Ln;
    }
    return {
      sse: sse, ajustados: aj,
      pronosticar: function (h) {
        var r = [], acum = 0, f = 1;
        for (var k = 1; k <= h; k++) { f *= phi; acum += f; r.push(Math.max(0, L + acum * T + S[n - m + ((k - 1) % m)])); }
        return r;
      }
    };
  }
  function mejorHoltWinters(y) {
    var mejor = null;
    [0.1, 0.2, 0.3, 0.5].forEach(function (a) {
      [0.01, 0.05, 0.15].forEach(function (b) {
        [0.05, 0.15, 0.3].forEach(function (g) {
          var r = holtWinters(y, 7, a, b, g, 0.9);
          if (!mejor || r.sse < mejor.sse) { mejor = r; mejor.alfa = a; mejor.params = [a, b, g]; }
        });
      });
    });
    return mejor;
  }
  function mediana(arr) { var s = arr.slice().sort(function (a, b) { return a - b; }), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  // error porcentual ponderado: suma de errores / suma de ventas reales
  function wape(real, pron) { var e = 0, s = 0; for (var i = 0; i < real.length; i++) { e += Math.abs(real[i] - pron[i]); s += real[i]; } return s ? e / s : 0; }

  function modelar(serie) {
    // no usar el día de hoy (está incompleto)
    var hist = serie.filter(function (d) { return !mismaFecha(d.fecha, new Date()); });
    var y = hist.map(function (d) { return d.total; });
    if (y.length < 21) return null;
    var H = 14, prueba = Math.min(14, Math.floor(y.length / 4)), t;

    // 1) detectar días atípicos: lo que se aleja más de 3 desviaciones (robustas) de lo esperado
    var hw0 = mejorHoltWinters(y);
    var res = [];
    for (t = 7; t < y.length; t++) res.push(y[t] - hw0.ajustados[t]);
    var med = mediana(res);
    var sigma = 1.4826 * mediana(res.map(function (r) { return Math.abs(r - med); })) || 1;   // desviación robusta (MAD)
    var anomalias = [], limpia = y.slice();
    for (t = 7; t < y.length; t++) {
      var z = (y[t] - hw0.ajustados[t]) / sigma;
      if (Math.abs(z) > 3) {
        anomalias.push({ i: t, fecha: hist[t].fecha, real: y[t], esperado: Math.max(0, hw0.ajustados[t]), alta: z > 0 });
        limpia[t] = Math.max(0, hw0.ajustados[t]);   // 2) se reemplazan para que no "contagien" el pronóstico
      }
    }

    // 3) prueba hacia atrás con días normales: entrenar sin las últimas semanas y comparar con lo que pasó
    var entren = limpia.slice(0, limpia.length - prueba), real = limpia.slice(limpia.length - prueba);
    var hwPrueba = mejorHoltWinters(entren).pronosticar(prueba);
    var ingenuo = real.map(function (_, i) { return entren[entren.length - 7 + (i % 7)]; });   // "igual que la semana pasada"
    var errHW = wape(real, hwPrueba), errIng = wape(real, ingenuo);

    // 4) pronóstico final con la serie limpia, usando el método que salió más preciso
    var hw = mejorHoltWinters(limpia);
    var usarIngenuo = errIng < errHW;
    var valores = usarIngenuo
      ? (function () { var r = []; for (var k = 0; k < H; k++) r.push(limpia[limpia.length - 7 + (k % 7)]); return r; })()
      : hw.pronosticar(H);
    var ultimo = hist[hist.length - 1].fecha;
    var pron = valores.map(function (v, k) {
      var ancho = 1.28 * sigma * Math.sqrt(1 + k * hw.alfa * hw.alfa);    // rango aproximado del 80%
      return { fecha: sumarDias(ultimo, k + 1), valor: v, bajo: Math.max(0, v - ancho), alto: v + ancho };
    });
    return {
      pron: pron, ajustados: hw0.ajustados, anomalias: anomalias, nHist: hist.length,
      error: usarIngenuo ? errIng : errHW, errorIngenuo: errIng, errorHW: errHW, usarIngenuo: usarIngenuo,
      totalProximos7: valores.slice(0, 7).reduce(function (s, v) { return s + v; }, 0)
    };
  }

  // ------------------------------------------------------------------ gráfica de tendencia
  function ticks(max) {
    if (max <= 0) return [0, 1];
    var paso = Math.pow(10, Math.floor(Math.log(max / 4) / Math.LN10)), opciones = [1, 2, 2.5, 5, 10];
    for (var i = 0; i < opciones.length; i++) if (max / (paso * opciones[i]) <= 5) { paso *= opciones[i]; break; }
    var r = []; for (var v = 0; v <= max + paso * 0.001; v += paso) r.push(v);
    if (r[r.length - 1] < max) r.push(r[r.length - 1] + paso);
    return r;
  }

  function graficaTendencia(cont, serie, modelo) {
    vaciar(cont);
    var c1 = css('--series-1'), c2 = css('--series-2'), sup = css('--surface-1');
    var W = ancho(cont), Hh = W < 500 ? 220 : 250, ml = 52, mr = 10, mt = 10, mb = 26;
    var pron = modelo ? modelo.pron : [];
    var puntos = serie.map(function (d) { return { fecha: d.fecha, real: d.total, ventas: d.ventas }; })
      .concat(pron.map(function (p) { return { fecha: p.fecha, pron: p }; }));
    var N = puntos.length;
    var maxY = 0;
    puntos.forEach(function (p) { maxY = Math.max(maxY, p.real || 0, p.pron ? p.pron.alto : 0); });
    var tk = ticks(maxY); maxY = tk[tk.length - 1];
    function x(i) { return ml + (N <= 1 ? 0 : i * (W - ml - mr) / (N - 1)); }
    function y(v) { return mt + (Hh - mt - mb) * (1 - v / maxY); }
    var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + Hh, role: 'img', 'aria-label': 'Venta diaria y pronóstico' }, cont);
    tk.forEach(function (v) {
      svg('line', { x1: ml, x2: W - mr, y1: y(v), y2: y(v), 'class': v === 0 ? 'eje' : 'grid' }, s);
      texto(s, ml - 6, y(v) + 4, compacto(v), { 'text-anchor': 'end' });
    });
    var cada = Math.max(1, Math.ceil(N / Math.max(3, Math.floor(W / 95))));
    for (var i = 0; i < N; i += cada) texto(s, x(i), Hh - 8, fCorta(puntos[i].fecha), { 'text-anchor': 'middle' });

    var nReal = serie.length;
    if (pron.length) {
      var arriba = [], abajo = [];
      pron.forEach(function (p, k) { arriba.push(x(nReal + k) + ',' + y(p.alto)); abajo.unshift(x(nReal + k) + ',' + y(p.bajo)); });
      svg('polygon', { points: arriba.concat(abajo).join(' '), fill: c2, 'fill-opacity': 0.12 }, s);
      var dp = 'M' + x(nReal - 1) + ',' + y(serie[nReal - 1].total);
      pron.forEach(function (p, k) { dp += 'L' + x(nReal + k) + ',' + y(p.valor); });
      svg('path', { d: dp, fill: 'none', stroke: c2, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, s);
    }
    var d = '';
    serie.forEach(function (p, k) { d += (k ? 'L' : 'M') + x(k) + ',' + y(p.total); });
    svg('path', { d: d, fill: 'none', stroke: c1, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, s);
    if (modelo) modelo.anomalias.forEach(function (a) {
      var idx = -1;
      for (var k = 0; k < nReal; k++) if (mismaFecha(serie[k].fecha, a.fecha)) idx = k;
      if (idx >= 0) svg('circle', { cx: x(idx), cy: y(a.real), r: 5, fill: css(a.alta ? '--warning' : '--critical'), stroke: sup, 'stroke-width': 2 }, s);
    });

    // cruz que sigue al puntero y lista todas las series de ese día
    var cruz = svg('line', { y1: mt, y2: Hh - mb, 'class': 'cruz', visibility: 'hidden' }, s);
    var punto = svg('circle', { r: 4, fill: c1, stroke: sup, 'stroke-width': 2, visibility: 'hidden' }, s);
    var capa = svg('rect', { x: ml, y: mt, width: W - ml - mr, height: Hh - mt - mb, fill: 'transparent', 'data-cruz': '1' }, s);
    function mover(e) {
      var p = e.touches ? e.touches[0] : e, r = s.getBoundingClientRect();
      var px = (p.clientX - r.left) * W / r.width;
      var idx = Math.max(0, Math.min(N - 1, Math.round((px - ml) * (N - 1) / (W - ml - mr))));
      var q = puntos[idx], v = q.real !== undefined ? q.real : q.pron.valor;
      cruz.setAttribute('x1', x(idx)); cruz.setAttribute('x2', x(idx)); cruz.setAttribute('visibility', 'visible');
      punto.setAttribute('cx', x(idx)); punto.setAttribute('cy', y(v)); punto.setAttribute('fill', q.real !== undefined ? c1 : c2);
      punto.setAttribute('visibility', 'visible');
      var filas = [el('div', 'tl', fDia(q.fecha))];
      if (q.real !== undefined) {
        filas.push(filaTip(dinero(q.real), 'vendido · ' + q.ventas + ' ventas', c1));
        if (modelo && modelo.ajustados[idx] !== undefined && idx < modelo.nHist) filas.push(el('div', 'tl', 'Esperado por el modelo: ' + dinero(Math.max(0, modelo.ajustados[idx]))));
      } else {
        filas.push(filaTip(dinero(q.pron.valor), 'pronóstico', c2));
        filas.push(el('div', 'tl', 'Rango probable: ' + dinero(q.pron.bajo) + ' – ' + dinero(q.pron.alto)));
      }
      mostrarTip(filas, p.clientX, p.clientY);
    }
    function salir() { cruz.setAttribute('visibility', 'hidden'); punto.setAttribute('visibility', 'hidden'); ocultarTip(); }
    capa.addEventListener('mousemove', mover);
    capa.addEventListener('touchstart', mover);
    capa.addEventListener('touchmove', mover);
    capa.addEventListener('mouseleave', salir);
  }

  // ------------------------------------------------------------------ mapa de calor día × hora
  function rampa() {
    return oscuro()
      ? ['#0e3d7e', '#0f4a96', '#1757ac', '#1b64be', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7']
      : ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
  }
  function colorRampa(t) {
    var r = rampa(), i = Math.min(r.length - 1, Math.floor(t * r.length));
    return r[Math.max(0, i)];
  }
  function mapaCalor(cont, porHora) {
    vaciar(cont);
    var hMin = 23, hMax = 0, maxV = 0, celdas = {};
    porHora.forEach(function (c) {
      hMin = Math.min(hMin, c.hora); hMax = Math.max(hMax, c.hora); maxV = Math.max(maxV, c.ventas);
      celdas[c.dow + '-' + c.hora] = c;
    });
    if (!porHora.length) { cont.appendChild(el('div', 'sub', 'Sin ventas en el periodo.')); return; }
    var cols = hMax - hMin + 1, W = ancho(cont), ml = 36, mt = 18, ch = 26;
    var cw = (W - ml) / cols, Hh = mt + 7 * ch;
    var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + Hh, role: 'img', 'aria-label': 'Ventas por día de la semana y hora' }, cont);
    var paso = cw < 30 ? (cw < 16 ? 3 : 2) : 1;
    for (var h = hMin; h <= hMax; h += paso) texto(s, ml + (h - hMin + 0.5) * cw, 12, h + 'h', { 'text-anchor': 'middle' });
    for (var d = 1; d <= 7; d++) {
      texto(s, 0, mt + (d - 1) * ch + ch / 2 + 4, DIAS[d - 1]);
      for (h = hMin; h <= hMax; h++) {
        var c = celdas[d + '-' + h];
        var r = svg('rect', {
          x: ml + (h - hMin) * cw + 1, y: mt + (d - 1) * ch + 1, width: Math.max(1, cw - 2), height: ch - 2, rx: 2,
          fill: c ? colorRampa(c.ventas / maxV) : css('--grid')
        }, s);
        (function (dd, hh, cc) {
          registrarTip(r, function () {
            return [el('div', 'tl', DIAS_LARGO[dd - 1] + ' de ' + hh + ':00 a ' + hh + ':59'),
              filaTip(cc ? cc.ventas + ' ventas' : 'Sin ventas', cc ? dinero(cc.total) : '')];
          });
        })(d, h, c);
      }
    }
    $('escalaBarra').style.background = 'linear-gradient(to right,' + rampa().join(',') + ')';
  }

  // ------------------------------------------------------------------ barras horizontales (productos)
  function barrasProductos(cont, productos, colores) {
    vaciar(cont);
    var top = productos.slice(0, 15), W = ancho(cont), ml = Math.min(170, Math.round(W * 0.38)), mr = 52, fila = 28, grosor = 16;
    var maxCar = Math.max(8, Math.floor((ml - 12) / 6));
    var Hh = top.length * fila + 4, max = top.length ? num(top[0].total) : 1;
    var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + Hh, role: 'img', 'aria-label': 'Productos con más ingreso' }, cont);
    svg('line', { x1: ml, x2: ml, y1: 0, y2: Hh, 'class': 'eje' }, s);
    top.forEach(function (p, i) {
      var y0 = i * fila + (fila - grosor) / 2, w = Math.max(2, (W - ml - mr) * num(p.total) / max), x1 = ml + w;
      var nombre = p.nombre.length > maxCar ? p.nombre.substr(0, maxCar - 1) + '…' : p.nombre;
      texto(s, ml - 8, y0 + grosor / 2 + 4, nombre, { 'text-anchor': 'end' });
      var r = Math.min(4, w / 2);
      var dpath = 'M' + ml + ',' + y0 + 'H' + (x1 - r) + 'Q' + x1 + ',' + y0 + ' ' + x1 + ',' + (y0 + r) +
        'V' + (y0 + grosor - r) + 'Q' + x1 + ',' + (y0 + grosor) + ' ' + (x1 - r) + ',' + (y0 + grosor) + 'H' + ml + 'Z';
      var barra = svg('path', { d: dpath, fill: colores[p.clase] }, s);
      texto(s, x1 + 6, y0 + grosor / 2 + 4, compacto(p.total), { 'class': 'valor' });
      var hit = svg('rect', { x: 0, y: i * fila, width: W, height: fila, fill: 'transparent' }, s);
      registrarTip(hit, function () {
        return [el('div', 'tl', p.nombre + ' · clase ' + p.clase),
          filaTip(dinero(p.total), 'de ingreso', colores[p.clase]),
          el('div', 'tl', entero(p.cantidad) + ' unidades en ' + entero(p.tickets) + ' ventas')];
      });
    });
  }

  function barraSegmentada(cont, leyenda, partes) {      // partes: [{nombre, valor, color, nota}]
    vaciar(cont); vaciar(leyenda);
    var total = partes.reduce(function (s, p) { return s + p.valor; }, 0) || 1;
    partes.forEach(function (p) {
      if (p.valor <= 0) return;
      var share = p.valor / total, b = el('div');
      b.style.width = (share * 100) + '%'; b.style.background = p.color;
      if (share >= 0.08) b.textContent = pct(share);
      registrarTip(b, function () { return [el('div', 'tl', p.nombre), filaTip(pct(share, 1), p.nota || '', p.color)]; });
      cont.appendChild(b);
      var l = el('span'), i = el('i', 'caja'); i.style.background = p.color;
      l.appendChild(i); l.appendChild(document.createTextNode(p.nombre)); leyenda.appendChild(l);
    });
  }

  // ------------------------------------------------------------------ secciones
  function deltaNodo(actual, previo, etiquetaPrevio) {
    var d = el('div', 'delta');
    if (!previo) { if (etiquetaPrevio !== 'antes') d.textContent = 'Sin datos del periodo anterior para comparar'; return d; }
    var cambio = (actual - previo) / previo;
    var s = el('span', cambio >= 0 ? 'sube' : 'baja', (cambio >= 0 ? '▲ +' : '▼ ') + pct(cambio, 1));
    d.appendChild(s); d.appendChild(document.createTextNode(' vs ' + etiquetaPrevio));
    return d;
  }

  function pintarIndicadores(a, p, r) {
    var etiqueta = r.dias + ' días anteriores';
    $('rangoTexto').textContent = fCorta(aFecha(a.desde)) + ' – ' + fCorta(aFecha(a.hasta)) + ' ' + aFecha(a.hasta).getFullYear() +
      ' · ' + a.dias + ' días';
    $('heroTotal').textContent = dinero(a.total, 0);
    var hd = $('heroDelta'); vaciar(hd); hd.appendChild(deltaNodo(num(a.total), num(p.total), etiqueta));
    var tiles = $('tiles'); vaciar(tiles);
    [['Ventas (tickets)', entero(a.num_ventas), num(a.num_ventas), num(p.num_ventas)],
      ['Ticket promedio', dinero(a.ticket_promedio), num(a.ticket_promedio), num(p.ticket_promedio)],
      ['Artículos por ticket', num(a.articulos_por_ticket).toFixed(1), num(a.articulos_por_ticket), num(p.articulos_por_ticket)],
      ['Venta promedio por día', dinero(num(a.total) / a.dias, 0), num(a.total) / a.dias, num(p.total) / (p.dias || 1)]
    ].forEach(function (t) {
      var d = el('div', 'tile');
      d.appendChild(el('div', 'tile-label', t[0])); d.appendChild(el('div', 'tile-valor', t[1]));
      d.appendChild(deltaNodo(t[2], t[3], 'antes'));
      tiles.appendChild(d);
    });
  }

  function pintarTendencia(a) {
    var serie = a.serie_diaria.map(function (d) { return { fecha: aFecha(d.dia), total: num(d.total), ventas: d.ventas }; });
    var modelo = modelar(serie);
    var ley = $('leyTendencia'); vaciar(ley);
    function item(clase, color, t) { var s = el('span'), i = el('i', clase); i.style.borderTopColor = color; i.style.background = clase === 'banda' ? color : ''; s.appendChild(i); s.appendChild(document.createTextNode(t)); ley.appendChild(s); }
    item('linea', css('--series-1'), 'Venta diaria');
    if (modelo) { item('linea', css('--series-2'), 'Pronóstico 14 días'); item('banda', css('--series-2'), 'Rango probable (80%)'); }
    graficaTendencia($('gTendencia'), serie, modelo);

    var sub = $('subPronostico'), lista = vaciar($('anomalias'));
    if (!modelo) {
      sub.textContent = 'Elige un periodo de al menos 3 semanas para ver el pronóstico y los días atípicos.';
    } else {
      sub.textContent = 'Próximos 7 días: se esperan unos ' + dinero(modelo.totalProximos7, 0) + '. ' +
        'Probado contra las últimas semanas, en un día normal el pronóstico se equivoca en promedio ' + pct(modelo.error) +
        (modelo.usarIngenuo ? ' (se usa "igual que la semana pasada" porque resultó más preciso que el modelo).'
          : ' (repetir la semana pasada se equivocaría ' + pct(modelo.errorIngenuo) + ').');
      modelo.anomalias.forEach(function (x) {
        var li = el('li');
        li.appendChild(estadoNodo(x.alta ? 'warning' : 'critical', x.alta ? 'Día atípico alto' : 'Día atípico bajo'));
        li.appendChild(document.createTextNode(' ' + fDia(x.fecha) + ': se vendieron ' + dinero(x.real, 0) +
          ' cuando lo normal era ~' + dinero(x.esperado, 0) + '. ' +
          (x.alta ? '¿Hubo un evento o promoción? Vale la pena repetirlo.' : '¿Cerraste temprano, faltó mercancía o hubo un problema?')));
        lista.appendChild(li);
      });
    }
    var filas = serie.map(function (d) { return [fDia(d.fecha), d.ventas, dinero(d.total), '']; });
    if (modelo) modelo.pron.forEach(function (p) { filas.push([fDia(p.fecha), '', '', dinero(p.valor, 0) + ' (' + dinero(p.bajo, 0) + '–' + dinero(p.alto, 0) + ')']); });
    var t = vaciar($('tTendencia'));
    t.appendChild(tabla([{ t: 'Día' }, { t: 'Ventas', num: true }, { t: 'Total', num: true }, { t: 'Pronóstico', num: true }], filas));
  }

  function pintarHoras(a) {
    mapaCalor($('gHoras'), a.por_hora);
    var porDia = [0, 0, 0, 0, 0, 0, 0, 0], porHoraT = {}, top = null;
    a.por_hora.forEach(function (c) {
      porDia[c.dow] += num(c.total); porHoraT[c.hora] = (porHoraT[c.hora] || 0) + c.ventas;
      if (!top || c.ventas > top.ventas) top = c;
    });
    var mejorDia = 1; for (var d = 2; d <= 7; d++) if (porDia[d] > porDia[mejorDia]) mejorDia = d;
    var peorDia = 1; for (d = 2; d <= 7; d++) if (porDia[d] < porDia[peorDia]) peorDia = d;
    var horas = Object.keys(porHoraT).sort(function (x, y) { return porHoraT[y] - porHoraT[x]; });
    $('subHoras').textContent = top
      ? 'El momento más fuerte es el ' + DIAS_LARGO[top.dow - 1] + ' a las ' + top.hora + ':00. ' +
        'El mejor día es el ' + DIAS_LARGO[mejorDia - 1] + ' y el más flojo el ' + DIAS_LARGO[peorDia - 1] +
        '. Horas con más clientes: ' + horas.slice(0, 3).map(function (h) { return h + ':00'; }).join(', ') +
        ' (buen momento para tener todo surtido y dos personas en caja).'
      : '';
    var filas = a.por_hora.slice().sort(function (x, y) { return x.dow - y.dow || x.hora - y.hora; })
      .map(function (c) { return [DIAS[c.dow - 1], c.hora + ':00', c.ventas, dinero(c.total)]; });
    vaciar($('tHoras')).appendChild(tabla([{ t: 'Día' }, { t: 'Hora' }, { t: 'Ventas', num: true }, { t: 'Total', num: true }], filas));
  }

  function pintarABC(a) {
    var colores = { A: css('--series-1'), B: css('--series-2'), C: css('--series-3') };
    var cuenta = { A: 0, B: 0, C: 0 }, ingreso = { A: 0, B: 0, C: 0 }, total = 0;
    a.productos.forEach(function (p) { cuenta[p.clase]++; ingreso[p.clase] += num(p.total); total += num(p.total); });
    barraSegmentada($('segABC'), $('leyABC'), ['A', 'B', 'C'].map(function (k) {
      return { nombre: 'Clase ' + k + ' · ' + cuenta[k] + ' productos', valor: ingreso[k], color: colores[k], nota: 'del ingreso' };
    }));
    var n = a.productos.length;
    $('subABC').textContent = n
      ? cuenta.A + ' de ' + n + ' productos vendidos (' + pct(cuenta.A / n) + ') generan el ' + pct(ingreso.A / total) +
        ' del ingreso: que nunca falten. Los ' + cuenta.C + ' productos de clase C aportan solo el ' + pct(ingreso.C / total) +
        '; revisa si vale la pena tenerlos o pedir menos.'
      : 'Sin ventas en el periodo.';
    barrasProductos($('gProductos'), a.productos, colores);
    vaciar($('tProductos')).appendChild(tabla(
      [{ t: 'Producto' }, { t: 'Clase' }, { t: 'Unidades', num: true }, { t: 'Ingreso', num: true }, { t: '% acumulado', num: true }, { t: 'Ventas', num: true }],
      a.productos.map(function (p) { return [p.nombre, p.clase, entero(p.cantidad), dinero(p.total), pct(p.participacion_acumulada, 1), entero(p.tickets)]; })));
  }

  // Punto de reorden con inventario de seguridad: d·L + z·σ·√L  (z = 1.65 → 95% de días sin agotarse)
  function pintarResurtido(a) {
    var L = Math.max(1, parseInt($('entrega').value, 10) || 3), Z = 1.65, COBERTURA = 7;
    var filas = [], sinControl = 0, alertas = 0;
    a.productos.forEach(function (p) {
      if (p.stock == null) { sinControl++; return; }
      var dmd = num(p.demanda_diaria), sd = num(p.desviacion_diaria), st = num(p.stock);
      var seguridad = Z * sd * Math.sqrt(L), reorden = dmd * L + seguridad;
      var dias = dmd > 0 ? st / dmd : Infinity;
      var pedido = Math.max(0, Math.ceil(dmd * (L + COBERTURA) + seguridad - st));
      var nivel, etiqueta;
      if (st <= 0) { nivel = 'critical'; etiqueta = 'Agotado'; }
      else if (dias < L) { nivel = 'critical'; etiqueta = 'Pedir hoy'; }
      else if (st <= reorden) { nivel = 'warning'; etiqueta = 'Pedir pronto'; }
      else { nivel = 'good'; etiqueta = 'Suficiente'; }
      if (nivel !== 'good') alertas++;
      filas.push({ orden: nivel === 'good' ? 1 : 0, dias: dias, fila: [p.nombre, estadoNodo(nivel, etiqueta), entero(st), dmd.toFixed(1),
        dias === Infinity ? '—' : (dias < 1 ? '< 1' : Math.floor(dias)), Math.ceil(reorden), pedido || '—'] });
    });
    filas.sort(function (x, y) { return x.orden - y.orden || x.dias - y.dias; });
    $('subResurtido').textContent = alertas
      ? alertas + ' producto(s) necesitan pedido. Cálculo con entrega en ' + L + ' día(s), inventario para ' + COBERTURA +
        ' días más y un colchón de seguridad para no agotarse el 95% de los días (según qué tanto varía la venta de cada producto).'
      : 'Todo tiene existencia suficiente para los próximos días.';
    var cont = vaciar($('tResurtido'));
    var cols = [{ t: 'Producto' }, { t: 'Estado' }, { t: 'Existencia', num: true }, { t: 'Venta/día', num: true }, { t: 'Alcanza (días)', num: true },
      { t: 'Pedir al llegar a', num: true }, { t: 'Pedido sugerido', num: true }];
    var urgentes = filas.filter(function (f) { return f.orden === 0; }), resto = filas.filter(function (f) { return f.orden === 1; });
    if (urgentes.length) cont.appendChild(tabla(cols, urgentes.map(function (f) { return f.fila; })));
    if (resto.length) {
      var det = el('details'); det.appendChild(el('summary', '', 'Ver los ' + resto.length + ' productos con existencia suficiente'));
      det.appendChild(tabla(cols, resto.map(function (f) { return f.fila; }))); cont.appendChild(det);
    }
    if (sinControl) cont.appendChild(el('p', 'sub', sinControl + ' producto(s) no llevan control de existencias (se puede activar poniendo la existencia en la tabla productos de Supabase).'));
  }

  function pintarPares(a) {
    var lista = vaciar($('pares'));
    if (!a.pares.length) { lista.appendChild(el('li', '', 'Todavía no hay suficientes ventas para encontrar patrones confiables.')); }
    a.pares.slice(0, 6).forEach(function (p) {
      var ab = num(p.confianza_a_b) >= num(p.confianza_b_a);
      var de = ab ? p.nombre_a : p.nombre_b, a2 = ab ? p.nombre_b : p.nombre_a, conf = ab ? p.confianza_a_b : p.confianza_b_a;
      var li = el('li');
      li.appendChild(document.createTextNode('Cuando llevan ')); li.appendChild(el('b', '', de));
      li.appendChild(document.createTextNode(', el ' + pct(conf) + ' también lleva ')); li.appendChild(el('b', '', a2));
      li.appendChild(document.createTextNode(' — ' + num(p.lift).toFixed(1) + ' veces más de lo normal (' + entero(p.veces) + ' tickets).'));
      lista.appendChild(li);
    });
    vaciar($('tPares')).appendChild(tabla(
      [{ t: 'Producto A' }, { t: 'Producto B' }, { t: 'Juntos', num: true }, { t: 'Soporte', num: true }, { t: 'Confianza A→B', num: true }, { t: 'Confianza B→A', num: true }, { t: 'Lift', num: true }],
      a.pares.map(function (p) { return [p.nombre_a, p.nombre_b, entero(p.veces), pct(p.soporte, 1), pct(p.confianza_a_b), pct(p.confianza_b_a), num(p.lift).toFixed(2)]; })));
  }

  function pintarPrecios(a) {
    var cont = vaciar($('tPrecios'));
    if (!a.cambios_precio.length) { cont.appendChild(el('p', 'sub', 'No hubo cambios de precio en este periodo.')); return; }
    var filas = [];
    a.cambios_precio.forEach(function (c) {
      c.tramos.forEach(function (t, i) {
        var efecto = '';
        if (i > 0) {
          var pr = c.tramos[i - 1], p0 = num(pr.precio), p1 = num(t.precio), q0 = num(pr.unidades_por_100_ventas), q1 = num(t.unidades_por_100_ventas);
          var dq = (q1 - q0) / ((q1 + q0) / 2), dp = (p1 - p0) / ((p1 + p0) / 2), e = dp ? dq / dp : 0;   // elasticidad (punto medio)
          efecto = (q1 >= q0 ? '+' : '') + pct((q1 - q0) / (q0 || 1), 1) + ' de venta relativa · elasticidad ' + e.toFixed(1) +
            (e < -1 ? ' (muy sensible al precio)' : e < 0 ? ' (poco sensible)' : ' (no bajó: otros factores pesaron más)');
        }
        filas.push([i === 0 ? c.nombre : '', dinero(t.precio), fCorta(aFecha(t.desde)) + ' – ' + fCorta(aFecha(t.hasta)),
          num(t.unidades_por_dia).toFixed(1), num(t.unidades_por_100_ventas).toFixed(1), efecto]);
      });
    });
    cont.appendChild(tabla([{ t: 'Producto' }, { t: 'Precio', num: true }, { t: 'Periodo' }, { t: 'Unid./día', num: true }, { t: 'Unid. por 100 ventas', num: true }, { t: 'Efecto' }], filas));
    cont.appendChild(el('p', 'sub', 'La elasticidad indica cuánto cambia la venta por cada 1% que cambia el precio. Con pocas semanas de datos tómalo como una pista, no como una certeza.'));
  }

  function pintarParados(a) {
    var cont = vaciar($('tParados'));
    if (!a.sin_movimiento.length) { cont.appendChild(el('p', 'sub', 'Todos los productos del catálogo tuvieron ventas.')); return; }
    var valor = a.sin_movimiento.reduce(function (s, p) { return s + num(p.valor_inventario); }, 0);
    if (valor > 0) cont.appendChild(el('p', 'sub', 'Hay ' + dinero(valor, 0) + ' en mercancía (a precio de venta) que no se movió. Considera una promoción o dejar de surtirlos.'));
    cont.appendChild(tabla([{ t: 'Producto' }, { t: 'Existencia', num: true }, { t: 'Precio', num: true }, { t: 'Valor parado', num: true }, { t: 'Última venta' }],
      a.sin_movimiento.map(function (p) {
        return [p.nombre, p.stock == null ? '—' : entero(p.stock), dinero(p.precio), p.stock == null ? '—' : dinero(p.valor_inventario, 0),
          p.ultima_venta ? fCorta(new Date(p.ultima_venta)) + ' ' + new Date(p.ultima_venta).getFullYear() : 'Nunca'];
      })));
  }

  function pintarPagos(a) {
    var orden = { efectivo: '--series-1', tarjeta: '--series-2', transferencia: '--series-3' };   // color fijo por forma de pago
    var nombres = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia' };
    barraSegmentada($('segPago'), $('leyPago'), Object.keys(orden).map(function (k) {
      var m = null; a.por_metodo.forEach(function (x) { if (x.metodo_pago === k) m = x; });
      return { nombre: nombres[k], valor: m ? num(m.total) : 0, color: css(orden[k]), nota: m ? 'del ingreso · ' + m.ventas + ' ventas' : '' };
    }));
    vaciar($('tVendedores')).appendChild(tabla([{ t: 'Caja / vendedor' }, { t: 'Ventas', num: true }, { t: 'Total', num: true }, { t: 'Ticket promedio', num: true }],
      a.por_vendedor.map(function (v) { return [v.vendedor, entero(v.ventas), dinero(v.total, 0), dinero(v.ticket_promedio)]; })));
  }

  // ------------------------------------------------------------------ carga
  var ultimo = null;
  function pintarTodo() {
    if (!ultimo) return;
    tips = [];
    var a = ultimo.a;
    pintarIndicadores(a, ultimo.p, ultimo.r);
    pintarTendencia(a); pintarHoras(a); pintarABC(a); pintarResurtido(a);
    pintarPares(a); pintarPrecios(a); pintarParados(a); pintarPagos(a);
  }
  function cargar() {
    var r = rango($('periodo').value), main = $('contenido'), msg = $('mensaje');
    msg.className = 'nota'; msg.textContent = 'Calculando…';
    main.className = ultimo ? 'cargando' : 'oculto';           // al recargar se conserva lo anterior atenuado
    Promise.all([pedir(r.ini, r.fin), pedir(r.prevIni, r.prevFin)]).then(function (res) {
      ultimo = { a: res[0], p: res[1], r: r };
      msg.textContent = res[0].num_ventas ? '' : 'No hay ventas en este periodo.';
      main.className = '';
      pintarTodo();
    }, function (err) {
      msg.className = 'nota error'; msg.textContent = err.mensaje || 'Error al consultar';
      main.className = ultimo ? '' : 'oculto';
    });
  }
  $('btnActualizar').onclick = cargar;
  $('periodo').onchange = cargar;
  $('entrega').onchange = function () { if (ultimo) pintarResurtido(ultimo.a); };
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', pintarTodo); else if (mq.addListener) mq.addListener(pintarTodo);
  }
  var t, anchoPrevio = window.innerWidth;
  window.addEventListener('resize', function () {
    clearTimeout(t);
    t = setTimeout(function () { ocultarTip(); if (window.innerWidth !== anchoPrevio) { anchoPrevio = window.innerWidth; pintarTodo(); } }, 200);
  });
  cargar();
})();
