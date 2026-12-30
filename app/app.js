/*
 * Caja - Registro de ventas con código de barras.
 * Escrito en JavaScript "clásico" (var, function, XMLHttpRequest) para que funcione
 * también en celulares viejos. Todo se guarda primero en el celular y luego se sube
 * a Supabase, así que la app sigue vendiendo aunque se caiga el internet.
 */
(function () {
  'use strict';

  var LIB_ESCANER = 'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js';
  var CADA_SYNC_MS = 30000;              // intentar subir pendientes cada 30 s
  var CADA_PRODUCTOS_MS = 10 * 60000;    // bajar catálogo cada 10 min
  var MAX_HISTORIAL = 150;
  var MAX_LISTA_PRODUCTOS = 200;

  var K = {
    cfg: 'caja.cfg', prod: 'caja.productos', prodFecha: 'caja.productosFecha',
    cola: 'caja.cola', errores: 'caja.errores', hist: 'caja.historial', carrito: 'caja.carrito',
    ultimaSubida: 'caja.ultimaSubida'
  };

  // ------------------------------------------------------------------ utilidades
  function $(id) { return document.getElementById(id); }
  function leer(k, def) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; }
  }
  function guardar(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch (e) { aviso('El celular no tiene espacio para guardar datos', true); return false; }
  }
  function esc(t) {
    return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function centavos(n) { return Math.round((parseFloat(n) || 0) * 100); }
  function dinero(n) {
    var s = (Math.round((parseFloat(n) || 0) * 100) / 100).toFixed(2);
    var partes = s.split('.');
    partes[0] = partes[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (cfg.moneda || '$') + partes.join('.');
  }
  function dos(n) { return (n < 10 ? '0' : '') + n; }
  function fechaCorta(iso) {
    var d = new Date(iso);
    return dos(d.getDate()) + '/' + dos(d.getMonth() + 1) + ' ' + dos(d.getHours()) + ':' + dos(d.getMinutes());
  }
  function uuid() {
    var b = new Array(16), i;
    var c = window.crypto || window.msCrypto;
    if (c && c.getRandomValues) { var u = new Uint8Array(16); c.getRandomValues(u); for (i = 0; i < 16; i++) b[i] = u[i]; }
    else { for (i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256); }
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = [];
    for (i = 0; i < 16; i++) h.push((b[i] + 0x100).toString(16).substr(1));
    return h.slice(0, 4).join('') + '-' + h.slice(4, 6).join('') + '-' + h.slice(6, 8).join('') + '-' +
      h.slice(8, 10).join('') + '-' + h.slice(10).join('');
  }

  var temporizadorAviso = null;
  function aviso(msg, error) {
    var el = $('aviso');
    el.textContent = msg;
    el.className = 'aviso' + (error ? ' error' : '');
    clearTimeout(temporizadorAviso);
    temporizadorAviso = setTimeout(function () { el.className = 'aviso oculto'; }, error ? 4500 : 2200);
  }

  // Pitido corto al escanear (WebAudio; si no existe, no pasa nada)
  var audio = null;
  function sonido(ok) {
    try {
      if (!audio) { var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; audio = new AC(); }
      var o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = ok ? 1500 : 400;
      g.gain.value = 0.15;
      o.connect(g); g.connect(audio.destination);
      o.start(0); o.stop(audio.currentTime + (ok ? 0.08 : 0.25));
    } catch (e) { /* sin sonido */ }
    if (navigator.vibrate) { try { navigator.vibrate(ok ? 60 : [80, 60, 80]); } catch (e) { } }
  }

  // ------------------------------------------------------------------ almacén de fotos (IndexedDB)
  // Las fotos no caben en localStorage, así que se guardan en IndexedDB. Cada entrada es
  // { foto: 'data:image/jpeg;base64,...', v: versión del servidor, pendiente: true si falta subirla }.
  // Si el navegador no tiene IndexedDB se guardan solo en memoria.
  var fotos = (function () {
    var memoria = {}, abierta = null;
    function abrir() {
      if (abierta) return abierta;
      abierta = new Promise(function (resolve) {
        try {
          var r = window.indexedDB.open('caja-fotos', 1);
          r.onupgradeneeded = function () { r.result.createObjectStore('fotos'); };
          r.onsuccess = function () { resolve(r.result); };
          r.onerror = function () { resolve(null); };
        } catch (e) { resolve(null); }
      });
      return abierta;
    }
    function operar(modo, fn) {
      return abrir().then(function (db) {
        if (!db) return undefined;
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction('fotos', modo), q = fn(tx.objectStore('fotos'));
            tx.oncomplete = function () { resolve(q && q.result); };
            tx.onerror = tx.onabort = function () { resolve(undefined); };
          } catch (e) { resolve(undefined); }
        });
      });
    }
    return {
      leer: function (c) {
        return operar('readonly', function (s) { return s.get(c); })
          .then(function (r) { return r || memoria[c] || null; });
      },
      poner: function (c, v) { memoria[c] = v; return operar('readwrite', function (s) { return s.put(v, c); }); },
      borrar: function (c) { delete memoria[c]; return operar('readwrite', function (s) { return s.delete(c); }); }
    };
  })();

  // Reduce la foto a 400 px y la comprime en JPEG (≈25-40 KB) para que suba rápido y ocupe poco.
  var LADO_FOTO = 400;
  function dibujarEnCanvas(img, girar) {
    var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    var s = Math.min(1, LADO_FOTO / Math.max(w, h));
    w = Math.round(w * s); h = Math.round(h * s);
    var c = document.createElement('canvas'), ctx = c.getContext('2d');
    if (girar) {
      c.width = h; c.height = w;
      ctx.translate(h, 0); ctx.rotate(Math.PI / 2);
    } else { c.width = w; c.height = h; }
    ctx.drawImage(img, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.7);
  }
  function cargarImagen(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('No se pudo leer la imagen')); };
      img.src = src;
    });
  }
  function procesarArchivo(archivo) {
    var URLs = window.URL || window.webkitURL;
    var url = URLs.createObjectURL(archivo);
    return cargarImagen(url).then(function (img) {
      var r = dibujarEnCanvas(img, false); URLs.revokeObjectURL(url); return r;
    }, function (e) { URLs.revokeObjectURL(url); throw e; });
  }
  function girarFoto(dataUrl) {
    return cargarImagen(dataUrl).then(function (img) { return dibujarEnCanvas(img, true); });
  }

  // ------------------------------------------------------------------ estado
  var cfg = leer(K.cfg, { moneda: '$' });
  if (!cfg.dispositivo) { cfg.dispositivo = uuid().substr(0, 8); guardar(K.cfg, cfg); }
  var productos = leer(K.prod, {});      // { codigo: {codigo, nombre, precio, stock} }
  var cola = leer(K.cola, []);           // [{tipo: 'venta'|'producto', datos}]
  var errores = leer(K.errores, []);     // elementos que el servidor rechazó
  var historial = leer(K.hist, []);      // ventas hechas en este celular
  var carrito = leer(K.carrito, []);     // [{codigo, nombre, precio, cantidad}]

  var sincronizando = false;
  var ultimoError = null;
  var ultimoAgregado = null;

  function configurado() { return !!(cfg.url && cfg.key && cfg.clave); }

  // ------------------------------------------------------------------ Supabase (API REST)
  function rpc(fn, params) {
    return new Promise(function (resolve, reject) {
      if (!configurado()) { reject({ tipo: 'config', mensaje: 'Falta configurar la conexión en Ajustes' }); return; }
      var xhr = new XMLHttpRequest();
      xhr.open('POST', cfg.url.replace(/\/+$/, '') + '/rest/v1/rpc/' + fn, true);
      xhr.timeout = 20000;
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.setRequestHeader('apikey', cfg.key);
      if (/^eyJ/.test(cfg.key)) xhr.setRequestHeader('Authorization', 'Bearer ' + cfg.key);
      xhr.onload = function () {
        var datos = null;
        try { datos = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch (e) { }
        if (xhr.status >= 200 && xhr.status < 300) { resolve(datos); return; }
        var msg = (datos && (datos.message || datos.msg || datos.error)) || ('Error ' + xhr.status);
        var tipo = (xhr.status === 401 || xhr.status === 403) ? 'clave' : 'servidor';
        if (xhr.status === 401 || (/api key/i.test(msg) && xhr.status < 500)) {
          msg = 'Supabase no acepta la clave pública. Cópiala otra vez completa (empieza con sb_publishable_ o eyJ) ' +
            'y revisa que la URL sea la del mismo proyecto.';
        } else if (xhr.status === 403 && /clave de tienda/i.test(msg)) {
          msg = 'Clave de la tienda incorrecta. Escríbela igual que en Supabase (cuentan las mayúsculas).';
        }
        if (xhr.status === 404) msg = 'No se encontró la función "' + fn + '". ¿Ejecutaste el archivo SQL en Supabase?';
        reject({ tipo: tipo, status: xhr.status, mensaje: msg });
      };
      xhr.onerror = xhr.ontimeout = function () {
        reject({ tipo: 'red', mensaje: navigator.onLine === false ? 'Sin conexión con el servidor'
          : 'No se pudo conectar con el servidor. Si este celular tiene internet, revisa la URL del proyecto (https://….supabase.co).' });
      };
      var cuerpo = { p_clave: cfg.clave };
      for (var k in params) if (params.hasOwnProperty(k)) cuerpo[k] = params[k];
      xhr.send(JSON.stringify(cuerpo));
    });
  }

  // ------------------------------------------------------------------ sincronización
  function marcarHistorial(id, estado, detalle) {
    for (var i = 0; i < historial.length; i++) {
      if (historial[i].id === id) { historial[i].estado = estado; historial[i].detalle = detalle || ''; break; }
    }
    guardar(K.hist, historial);
  }

  function enviarFoto(codigo) {
    return fotos.leer(codigo).then(function (f) {
      if (f && !f.pendiente) return null;          // ya la subió un envío anterior
      return rpc('guardar_foto', { p_codigo: codigo, p_foto: f ? f.foto : '' }).then(function (version) {
        var p = productos[codigo];
        if (p) { p.foto_version = version; p.tiene_foto = !!f; guardar(K.prod, productos); }
        if (!f) return null;
        // marcar como subida, salvo que la hayan vuelto a cambiar mientras subía
        return fotos.leer(codigo).then(function (actual) {
          if (actual && actual.foto === f.foto) {
            actual.v = version; actual.pendiente = false;
            fotoMem[codigo] = actual;
            return fotos.poner(codigo, actual);
          }
        });
      });
    });
  }

  function enviarElemento(item) {
    if (item.tipo === 'venta') return rpc('registrar_venta', { p_venta: item.datos });
    if (item.tipo === 'foto') return enviarFoto(item.datos.codigo);
    return rpc('guardar_producto', {
      p_codigo: item.datos.codigo, p_nombre: item.datos.nombre, p_precio: item.datos.precio
    });
  }

  function subirCola() {
    if (!cola.length) return Promise.resolve();
    var item = cola[0];
    return enviarElemento(item).then(function () {
      cola.shift(); guardar(K.cola, cola);
      if (item.tipo === 'venta') marcarHistorial(item.datos.id, 'enviada');
      return subirCola();
    }, function (err) {
      // Datos inválidos: se apartan para no trabar la cola. Lo demás (red, clave, servidor caído) se reintenta.
      if (err.tipo === 'servidor' && (err.status === 400 || err.status === 409 || err.status === 422)) {
        cola.shift(); item.error = err.mensaje; errores.push(item);
        guardar(K.cola, cola); guardar(K.errores, errores);
        if (item.tipo === 'venta') marcarHistorial(item.datos.id, 'error', err.mensaje);
        return subirCola();
      }
      throw err;
    });
  }

  function bajarProductos(forzar) {
    var ultima = leer(K.prodFecha, 0);
    if (!forzar && Date.now() - ultima < CADA_PRODUCTOS_MS) return Promise.resolve();
    return rpc('obtener_productos', {}).then(function (filas) {
      var nuevo = {};
      (filas || []).forEach(function (p) {
        nuevo[p.codigo] = {
          codigo: p.codigo, nombre: p.nombre, precio: parseFloat(p.precio), stock: p.stock,
          tiene_foto: !!p.tiene_foto, foto_version: p.foto_version || 0
        };
      });
      // cambios hechos aquí que todavía no se suben
      cola.forEach(function (it) {
        var c = it.datos.codigo, previo = productos[c] || {};
        if (it.tipo === 'producto') {
          var base = nuevo[c] || previo;
          nuevo[c] = {
            codigo: c, nombre: it.datos.nombre, precio: it.datos.precio,
            stock: base.stock == null ? null : base.stock,
            tiene_foto: !!base.tiene_foto, foto_version: base.foto_version || 0
          };
        } else if (it.tipo === 'foto' && nuevo[c]) {
          nuevo[c].tiene_foto = !!previo.tiene_foto;
        }
      });
      productos = nuevo;
      guardar(K.prod, productos);
      guardar(K.prodFecha, Date.now());
      pintarProductos();
      pintarCarrito();
    });
  }

  function sincronizar(forzarProductos) {
    if (sincronizando) return Promise.resolve();
    if (!configurado()) { pintarEstado(); return Promise.resolve(); }
    sincronizando = true; pintarEstado();
    return subirCola()
      .then(function () { guardar(K.ultimaSubida, Date.now()); return bajarProductos(forzarProductos); })
      .then(function () { ultimoError = null; }, function (err) { ultimoError = err; })
      .then(function () { sincronizando = false; pintarEstado(); pintarHistorial(); });
  }

  // ------------------------------------------------------------------ pintar UI
  function pintarEstado() {
    var el = $('estadoSync'), n = cola.length, txt, clase;
    if (!configurado()) { txt = '⚙ Configurar'; clase = 'off'; }
    else if (sincronizando) { txt = '⟳ Subiendo…'; clase = 'pend'; }
    else if (sinRed()) { txt = 'Sin conexión' + (n ? ' · ' + n + ' pend.' : ''); clase = 'off'; }
    else if (ultimoError && ultimoError.tipo === 'clave') { txt = '⚠ Clave incorrecta'; clase = 'off'; }
    else if (ultimoError) { txt = '⚠ Error' + (n ? ' · ' + n + ' pend.' : ''); clase = 'off'; }
    else if (n) { txt = n + ' pendiente' + (n > 1 ? 's' : ''); clase = 'pend'; }
    else { txt = 'Al día'; clase = 'ok'; }
    if (errores.length) txt += ' · ' + errores.length + ' con error';
    el.textContent = txt;
    el.className = 'estado ' + clase;
    pintarBannerSinRed();
    $('nombreTienda').textContent = cfg.vendedor || 'Registro de ventas';

    var ventas = 0, prods = 0;
    cola.forEach(function (it) { if (it.tipo === 'venta') ventas++; else prods++; });
    var info = 'Pendientes de subir: ' + ventas + ' venta(s), ' + prods + ' cambio(s) de productos/fotos.';
    if (errores.length) {
      info += '<br><b>Rechazados por el servidor: ' + errores.length + '</b>';
      errores.slice(0, 5).forEach(function (e) {
        info += '<br>· ' + esc(e.tipo) + ': ' + esc(e.error);
      });
    }
    var ultima = leer(K.ultimaSubida, 0);
    info += '<br>Última sincronización correcta: ' + (ultima ? fechaCorta(new Date(ultima).toISOString()) : 'todavía ninguna');
    if (ultimoError) info += '<br>Último error: ' + esc(ultimoError.mensaje);
    $('infoCola').innerHTML = info;
  }

  // sin internet: lo dice el navegador o falló el último intento de conexión
  function sinRed() {
    return navigator.onLine === false || !!(ultimoError && ultimoError.tipo === 'red');
  }
  function pintarBannerSinRed() {
    var b = $('bannerSinRed');
    if (!b) return;
    var ventas = 0;
    cola.forEach(function (it) { if (it.tipo === 'venta') ventas++; });
    if (!configurado() || !sinRed()) { b.className = 'banner-sin-red oculto'; return; }
    b.className = 'banner-sin-red';
    $('bannerSinRedTexto').textContent = ventas
      ? ventas + (ventas === 1 ? ' venta guardada' : ' ventas guardadas') + ' en este celular. Se subirán solas cuando vuelva la señal.'
      : 'Puedes seguir vendiendo: las ventas se guardan en este celular y se suben solas al volver la señal.';
  }

  function totalCarrito() {
    var c = 0, n = 0;
    carrito.forEach(function (l) { c += centavos(l.precio) * l.cantidad; n += l.cantidad; });
    return { total: c / 100, articulos: n };
  }

  // ---------- mostrar fotos (se bajan del servidor solo cuando hacen falta y se guardan en el celular)
  var fotoMem = {};          // copia en memoria: codigo -> entrada de foto
  var fotoFallo = {};        // codigo -> hora del último intento fallido (para no reintentar sin parar)
  var fotoEspera = {};       // codigo -> [funciones que esperan la foto]
  var fotoTimer = null;
  var PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

  function pedirFoto(codigo) {
    if (!configurado() || Date.now() - (fotoFallo[codigo] || 0) < 60000) return Promise.resolve(null);
    return new Promise(function (resolve) {
      (fotoEspera[codigo] = fotoEspera[codigo] || []).push(resolve);
      if (!fotoTimer) fotoTimer = setTimeout(bajarFotosEnEspera, 60);
    });
  }
  function bajarFotosEnEspera() {
    fotoTimer = null;
    var codigos = Object.keys(fotoEspera).slice(0, 50);
    if (!codigos.length) return;
    var esperando = {};
    codigos.forEach(function (c) { esperando[c] = fotoEspera[c]; delete fotoEspera[c]; });
    function avisar(c, valor) { esperando[c].forEach(function (fn) { fn(valor); }); delete esperando[c]; }
    rpc('obtener_fotos', { p_codigos: codigos }).then(function (filas) {
      (filas || []).forEach(function (f) {
        var entrada = { foto: f.foto, v: f.foto_version, pendiente: false };
        fotoMem[f.codigo] = entrada;
        fotos.poner(f.codigo, entrada);
        if (esperando[f.codigo]) avisar(f.codigo, entrada);
      });
      for (var c in esperando) if (esperando.hasOwnProperty(c)) avisar(c, null);
    }, function () {
      for (var c in esperando) if (esperando.hasOwnProperty(c)) { fotoFallo[c] = Date.now(); avisar(c, null); }
    });
    if (Object.keys(fotoEspera).length) fotoTimer = setTimeout(bajarFotosEnEspera, 60);
  }

  // Devuelve (promesa) la foto de un producto como data URL, o null si no tiene
  function obtenerFoto(codigo) {
    var p = productos[codigo];
    if (!p || !p.tiene_foto) return Promise.resolve(null);
    var m = fotoMem[codigo];
    if (m && (m.pendiente || m.v === p.foto_version)) return Promise.resolve(m.foto);
    return fotos.leer(codigo).then(function (f) {
      if (f && (f.pendiente || f.v === p.foto_version)) { fotoMem[codigo] = f; return f.foto; }
      return pedirFoto(codigo).then(function (nueva) {
        if (nueva) return nueva.foto;
        return f ? f.foto : null;          // sin internet: mostrar la copia vieja si hay
      });
    });
  }

  function htmlMiniatura(codigo, nombre) {
    var p = productos[codigo];
    if (p && p.tiene_foto) {
      var m = fotoMem[codigo];
      if (m && (m.pendiente || m.v === p.foto_version)) {     // ya está en memoria: sin parpadeo
        return '<img class="miniatura" src="' + m.foto + '" alt="">';
      }
      return '<img class="miniatura" src="' + PIXEL + '" data-foto="' + esc(codigo) + '" alt="">';
    }
    return '<div class="miniatura-vacia">' + esc((nombre || '?').charAt(0)) + '</div>';
  }

  var observador = null;
  function cargarMiniatura(img) {
    var c = img.getAttribute('data-foto');
    if (!c || img.getAttribute('data-cargada')) return;
    img.setAttribute('data-cargada', '1');
    obtenerFoto(c).then(function (foto) { if (foto) img.src = foto; });
  }
  // Pone las fotos en las miniaturas de un contenedor. Si el navegador lo permite,
  // solo baja las que se ven en pantalla (ahorra datos en listas largas).
  function ponerFotos(contenedor) {
    var imgs = contenedor.querySelectorAll('img[data-foto]');
    if (window.IntersectionObserver) {
      if (!observador) {
        observador = new IntersectionObserver(function (entradas) {
          entradas.forEach(function (e) {
            if (e.isIntersecting || e.intersectionRatio > 0) { observador.unobserve(e.target); cargarMiniatura(e.target); }
          });
        }, { rootMargin: '200px' });
      }
      Array.prototype.forEach.call(imgs, function (img) { observador.observe(img); });
    } else {
      Array.prototype.forEach.call(imgs, cargarMiniatura);
    }
  }

  function pintarCarrito() {
    var html = '';
    carrito.forEach(function (l, i) {
      html += '<li class="linea' + (l.codigo === ultimoAgregado ? ' nuevo' : '') + '" data-editar="' + esc(l.codigo) + '">' +
        htmlMiniatura(l.codigo, l.nombre) +
        '<div class="info editable"><div class="nombre">' + esc(l.nombre) + '</div>' +
        '<div class="detalle">' + dinero(l.precio) + ' c/u</div></div>' +
        '<div class="derecha">' +
        '<span class="monto">' + dinero(centavos(l.precio) * l.cantidad / 100) + '</span>' +
        '<span class="contador">' +
        '<button type="button" data-menos="' + i + '" aria-label="Quitar uno">−</button>' +
        '<span class="cant">' + l.cantidad + '</span>' +
        '<button type="button" data-mas="' + i + '" aria-label="Agregar uno">+</button>' +
        '</span></div></li>';
    });
    $('carrito').innerHTML = html;
    ponerFotos($('carrito'));
    $('carritoVacio').className = carrito.length ? 'vacio oculto' : 'vacio';
    $('encabezadoCarrito').className = carrito.length ? 'encabezado-lista' : 'encabezado-lista oculto';
    $('numLineas').textContent = carrito.length + (carrito.length === 1 ? ' producto' : ' productos');
    var t = totalCarrito();
    $('totalVenta').textContent = dinero(t.total);
    $('numArticulos').textContent = t.articulos;
    $('btnCobrar').disabled = !carrito.length;
    ultimoAgregado = null;
  }

  function htmlExistencia(stock) {
    if (stock == null) return '';
    if (stock <= 0) return '<span class="existencia agotado">Agotado</span>';
    if (stock <= 5) return '<span class="existencia poca">Quedan ' + stock + '</span>';
    return '<span class="existencia">' + stock + ' en existencia</span>';
  }

  function pintarProductos() {
    var filtro = ($('buscarProducto').value || '').toLowerCase().trim();
    var lista = [];
    for (var c in productos) {
      if (!productos.hasOwnProperty(c)) continue;
      var p = productos[c];
      if (!filtro || p.nombre.toLowerCase().indexOf(filtro) >= 0 || p.codigo.indexOf(filtro) >= 0) lista.push(p);
    }
    lista.sort(function (a, b) { return a.nombre.localeCompare(b.nombre); });
    var total = lista.length;
    var html = '';
    lista.slice(0, MAX_LISTA_PRODUCTOS).forEach(function (p) {
      html += '<li data-producto="' + esc(p.codigo) + '">' + htmlMiniatura(p.codigo, p.nombre) +
        '<div class="info editable"><div class="nombre">' + esc(p.nombre) + '</div>' +
        '<div class="detalle">' + esc(p.codigo) + ' ' + htmlExistencia(p.stock) + '</div></div>' +
        '<div class="monto">' + dinero(p.precio) + '</div></li>';
    });
    $('listaProductos').innerHTML = html;
    ponerFotos($('listaProductos'));
    var fecha = leer(K.prodFecha, 0);
    $('infoProductos').textContent = total + ' producto(s)' +
      (total > MAX_LISTA_PRODUCTOS ? ' (mostrando ' + MAX_LISTA_PRODUCTOS + ', usa el buscador)' : '') +
      (fecha ? ' · actualizado ' + fechaCorta(fecha) : ' · aún no se bajan del servidor');
  }

  function pintarHistorial() {
    if (!historial.length) { $('historial').innerHTML = '<div class="vacio">Todavía no hay ventas en este celular.</div>'; return; }
    var html = '';
    historial.slice(0, 50).forEach(function (v) {
      html += '<li data-venta="' + esc(v.id) + '"><div class="info"><div class="nombre">' + fechaCorta(v.fecha) +
        '<span class="etiqueta ' + v.estado + '">' + v.estado + '</span></div>' +
        '<div class="detalle">' + v.articulos + ' art. · ' + esc(v.metodo) + (v.detalle ? ' · ' + esc(v.detalle) : '') + '</div></div>' +
        '<div class="monto">' + dinero(v.total) + '</div><span class="flecha" aria-hidden="true">›</span></li>';
    });
    $('historial').innerHTML = html;
  }

  // ---------- detalle de una venta de este celular
  var ventaAbierta = null;
  var NOMBRE_METODO = { efectivo: '💵 Efectivo', tarjeta: '💳 Tarjeta', transferencia: '📲 Transferencia' };
  var TEXTO_ESTADO = { pendiente: 'pendiente de subir', enviada: 'ya está en el servidor', error: 'el servidor la rechazó' };

  $('historial').onclick = function (e) {
    var li = e.target;
    while (li && li !== this && li.tagName !== 'LI') li = li.parentNode;
    if (li && li.getAttribute && li.getAttribute('data-venta')) abrirVenta(li.getAttribute('data-venta'));
  };

  function abrirVenta(id) {
    var v = null, i;
    for (i = 0; i < historial.length; i++) if (historial[i].id === id) { v = historial[i]; break; }
    if (!v) return;
    ventaAbierta = id;
    var datos = fechaLarga(v.fecha) + '<br>' + esc(NOMBRE_METODO[v.metodo] || v.metodo) +
      (v.vendedor ? ' · ' + esc(v.vendedor) : '') +
      '<br><span class="etiqueta ' + esc(v.estado) + '">' + esc(TEXTO_ESTADO[v.estado] || v.estado) + '</span>' +
      (v.detalle ? '<br>' + esc(v.detalle) : '');
    $('ventaTotal').textContent = dinero(v.total);
    $('ventaDatos').innerHTML = datos;
    abrirModal('modalVenta');
    var items = v.items || itemsEnCola(id);
    if (items) { pintarItemsVenta(v, items, ''); return; }
    // ventas hechas antes de esta versión: el detalle se pide al servidor
    pintarItemsVenta(v, [], configurado() ? 'Buscando los productos en el servidor…' : '');
    if (!configurado()) { pintarItemsVenta(v, [], 'Configura la conexión en Ajustes para ver los productos de esta venta.'); return; }
    var t = new Date(v.fecha).getTime();
    rpc('exportar_ventas', {
      p_desde: new Date(t - 1000).toISOString(), p_hasta: new Date(t + 1000).toISOString(), p_limite: 1000
    }).then(function (filas) {
      var r = [];
      (filas || []).forEach(function (f) {
        if (f.venta_id === id) r.push({ codigo: f.codigo, nombre: f.nombre, precio: parseFloat(f.precio), cantidad: f.cantidad });
      });
      if (r.length) {                       // se guarda para verla después sin internet
        v.items = r; guardar(K.hist, historial);
      }
      if (ventaAbierta === id) pintarItemsVenta(v, r, r.length ? '' : 'No se encontraron los productos de esta venta en el servidor.');
    }, function (err) {
      if (ventaAbierta !== id) return;
      pintarItemsVenta(v, [], err.tipo === 'red'
        ? 'Sin internet: esta venta es de antes de la actualización y sus productos solo se pueden ver con conexión.'
        : err.mensaje);
    });
  }

  function itemsEnCola(id) {
    for (var i = 0; i < cola.length; i++) if (cola[i].tipo === 'venta' && cola[i].datos.id === id) return cola[i].datos.items;
    for (i = 0; i < errores.length; i++) if (errores[i].tipo === 'venta' && errores[i].datos.id === id) return errores[i].datos.items;
    return null;
  }

  function fechaLarga(iso) {
    var d = new Date(iso);
    var dias = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    return dias[d.getDay()] + ' ' + dos(d.getDate()) + '/' + dos(d.getMonth() + 1) + '/' + d.getFullYear() +
      ', ' + dos(d.getHours()) + ':' + dos(d.getMinutes());
  }

  function pintarItemsVenta(v, items, info) {
    var html = '';
    items.forEach(function (l) {
      html += '<li>' + htmlMiniatura(l.codigo, l.nombre) +
        '<span class="cant">' + l.cantidad + '×</span>' +
        '<div class="info"><div class="nombre">' + esc(l.nombre) + '</div>' +
        '<div class="detalle">' + dinero(l.precio) + ' c/u · ' + esc(l.codigo) + '</div></div>' +
        '<div class="monto">' + dinero(centavos(l.precio) * l.cantidad / 100) + '</div></li>';
    });
    if (items.length) {
      var n = 0;
      items.forEach(function (l) { n += l.cantidad; });
      html += '<li class="total-linea"><div class="info">' + n + (n === 1 ? ' artículo' : ' artículos') + ' · Total</div>' +
        '<div class="monto">' + dinero(v.total) + '</div></li>';
      if (v.pago != null && centavos(v.pago) > centavos(v.total)) {     // con pago exacto no hay cambio que mostrar
        html += '<li class="total-linea"><div class="info">Pagó con</div><div class="monto">' + dinero(v.pago) + '</div></li>' +
          '<li class="total-linea"><div class="info">Cambio</div><div class="monto">' +
          dinero(Math.max(0, centavos(v.pago) - centavos(v.total)) / 100) + '</div></li>';
      }
    }
    $('ventaTitulo').textContent = items.length ? 'Venta de ' + items.length + (items.length === 1 ? ' producto' : ' productos') : 'Venta';
    $('ventaItems').innerHTML = html;
    ponerFotos($('ventaItems'));
    $('ventaInfo').textContent = info || '';
    $('ventaInfo').className = info ? 'nota' : 'nota oculto';
  }

  // ------------------------------------------------------------------ carrito
  function agregarCodigo(codigo) {
    codigo = String(codigo || '').replace(/\s+/g, '');
    if (!codigo) return;
    var p = productos[codigo];
    if (!p) { sonido(false); abrirModalProducto({ codigo: codigo }, true); return; }
    sonido(true);
    var linea = null;
    for (var i = 0; i < carrito.length; i++) {
      if (carrito[i].codigo === codigo) { linea = carrito.splice(i, 1)[0]; break; }
    }
    if (linea) linea.cantidad++;
    else linea = { codigo: p.codigo, nombre: p.nombre, precio: p.precio, cantidad: 1 };
    carrito.unshift(linea);                    // lo último escaneado queda arriba
    ultimoAgregado = codigo;
    guardar(K.carrito, carrito);
    pintarCarrito();
  }

  $('formCodigo').onsubmit = function (e) {
    e.preventDefault();
    var input = $('inputCodigo');
    agregarCodigo(input.value);
    input.value = '';
  };

  $('carrito').onclick = function (e) {
    var t = e.target, i;
    if (t.getAttribute('data-mas') != null) {
      i = +t.getAttribute('data-mas'); carrito[i].cantidad++;
    } else if (t.getAttribute('data-menos') != null) {
      i = +t.getAttribute('data-menos'); carrito[i].cantidad--;
      if (carrito[i].cantidad <= 0) carrito.splice(i, 1);
    } else {
      // tocar el producto (foto o nombre) abre la edición de precio/foto
      while (t && t !== this && !t.getAttribute('data-editar')) t = t.parentNode;
      if (t && t !== this) abrirModalProducto({ codigo: t.getAttribute('data-editar') }, false);
      return;
    }
    guardar(K.carrito, carrito);
    pintarCarrito();
  };

  $('btnVaciar').onclick = function () {
    if (!carrito.length) return;
    if (!confirm('¿Vaciar el carrito?')) return;
    carrito = []; guardar(K.carrito, carrito); pintarCarrito();
  };

  // ------------------------------------------------------------------ cobrar
  function abrirModal(id) { $(id).className = 'modal'; }
  function cerrarModal(id) { $(id).className = 'modal oculto'; }
  function hayModalAbierto() {
    return $('modalProducto').className.indexOf('oculto') < 0 || $('modalCobro').className.indexOf('oculto') < 0 ||
      $('modalVenta').className.indexOf('oculto') < 0;
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-cerrar]'), function (b) {
    b.onclick = function () { cerrarModal('modalProducto'); cerrarModal('modalCobro'); cerrarModal('modalVenta'); ventaAbierta = null; };
  });

  $('btnCobrar').onclick = function () {
    if (!carrito.length) { aviso('El carrito está vacío'); return; }
    var f = $('formCobro');
    f.pago.value = '';
    elegirMetodo('efectivo');
    $('totalCobro').textContent = dinero(totalCarrito().total);
    pintarPagosRapidos();
    abrirModal('modalCobro');
  };

  function elegirMetodo(m) {
    $('formCobro').metodo.value = m;
    Array.prototype.forEach.call($('segMetodo').getElementsByTagName('button'), function (b) {
      b.className = b.getAttribute('data-metodo') === m ? 'activo' : '';
    });
    calcularCambio();
  }
  $('segMetodo').onclick = function (e) {
    var t = e.target;
    while (t && t !== this && !t.getAttribute('data-metodo')) t = t.parentNode;
    if (t && t !== this) elegirMetodo(t.getAttribute('data-metodo'));
  };

  // botones de pago rápido: exacto y los billetes que alcanzan a cubrir el total
  function pintarPagosRapidos() {
    var total = totalCarrito().total, opciones = [{ v: total, t: 'Exacto' }];
    [20, 50, 100, 200, 500, 1000].forEach(function (b) {
      if (b > total && opciones.length < 4) opciones.push({ v: b, t: dinero(b).replace(/\.00$/, '') });
    });
    var html = '';
    opciones.forEach(function (o) { html += '<button type="button" data-pago="' + o.v + '">' + esc(o.t) + '</button>'; });
    $('pagosRapidos').innerHTML = html;
  }
  $('pagosRapidos').onclick = function (e) {
    var v = e.target.getAttribute && e.target.getAttribute('data-pago');
    if (v == null) return;
    $('formCobro').pago.value = (+v).toFixed(2);
    calcularCambio();
  };

  function calcularCambio() {
    var f = $('formCobro'), el = $('cambio');
    $('campoPago').className = f.metodo.value === 'efectivo' ? '' : 'oculto';
    var pago = centavos(f.pago.value), total = centavos(totalCarrito().total);
    if (f.metodo.value !== 'efectivo' || !f.pago.value) { el.textContent = ''; el.className = 'cambio'; return; }
    el.textContent = pago >= total ? 'Cambio: ' + dinero((pago - total) / 100) : 'Faltan ' + dinero((total - pago) / 100);
    el.className = pago >= total ? 'cambio si' : 'cambio falta';
  }
  $('formCobro').pago.oninput = calcularCambio;

  $('formCobro').onsubmit = function (e) {
    e.preventDefault();
    var f = this, t = totalCarrito();
    if (f.metodo.value === 'efectivo' && f.pago.value && centavos(f.pago.value) < centavos(t.total)) {
      aviso('El pago es menor que el total', true); return;
    }
    var venta = {
      id: uuid(),
      fecha: new Date().toISOString(),
      metodo_pago: f.metodo.value,
      vendedor: cfg.vendedor || '',
      dispositivo: cfg.dispositivo,
      total: t.total,
      items: carrito.map(function (l) {
        return { codigo: l.codigo, nombre: l.nombre, precio: l.precio, cantidad: l.cantidad };
      })
    };
    cola.push({ tipo: 'venta', datos: venta });
    if (!guardar(K.cola, cola)) {
      cola.pop();
      aviso('No se pudo guardar la venta: el celular no tiene espacio. Libera espacio e intenta de nuevo.', true);
      return;
    }
    historial.unshift({
      id: venta.id, fecha: venta.fecha, total: t.total, articulos: t.articulos, metodo: venta.metodo_pago, estado: 'pendiente',
      vendedor: venta.vendedor, items: venta.items,
      pago: f.metodo.value === 'efectivo' && f.pago.value ? centavos(f.pago.value) / 100 : null
    });
    if (historial.length > MAX_HISTORIAL) historial.length = MAX_HISTORIAL;
    guardar(K.hist, historial);
    carrito.forEach(function (l) {
      var p = productos[l.codigo];
      if (p && p.stock != null) p.stock -= l.cantidad;
    });
    guardar(K.prod, productos);
    carrito = []; guardar(K.carrito, carrito);
    cerrarModal('modalCobro');
    pintarCarrito(); pintarHistorial(); pintarEstado();
    aviso('Venta registrada: ' + dinero(t.total));
    sincronizar();
  };

  // ------------------------------------------------------------------ productos
  // fotoEditada: null = sin cambios · '' = quitar foto · 'data:image/...' = foto nueva
  var fotoEditada = null, codigoEnModal = null;

  function mostrarFotoModal(src) {
    var img = $('fotoPreview');
    if (src) { img.src = src; img.className = 'foto-grande'; }
    else { img.removeAttribute('src'); img.className = 'foto-grande oculto'; }
    $('sinFoto').className = src ? 'sin-foto oculto' : 'sin-foto';
    $('btnGirarFoto').className = src ? 'btn' : 'btn oculto';
    $('btnQuitarFoto').className = src ? 'btn btn-peligro' : 'btn btn-peligro oculto';
  }

  function abrirModalProducto(p, desdeVenta) {
    var f = $('formProducto');
    var prod = productos[p.codigo], existe = !!prod;
    codigoEnModal = p.codigo || '';
    fotoEditada = null;
    $('signoPrecio').textContent = cfg.moneda || '$';
    $('tituloModalProducto').textContent = existe ? 'Editar producto' : (desdeVenta ? 'Código no registrado' : 'Producto nuevo');
    f.codigo.value = p.codigo || '';
    f.codigo.readOnly = existe;
    f.nombre.value = existe ? prod.nombre : '';
    f.precio.value = existe ? prod.precio : '';
    f.agregar.checked = !!desdeVenta;
    $('campoAgregar').className = existe ? 'check oculto' : 'check';
    mostrarFotoModal(null);
    if (existe && prod.tiene_foto) {
      $('sinFoto').textContent = 'Cargando foto…';
      obtenerFoto(prod.codigo).then(function (foto) {
        $('sinFoto').textContent = 'Sin foto';
        if (fotoEditada === null && codigoEnModal === prod.codigo) mostrarFotoModal(foto);
      });
    } else {
      $('sinFoto').textContent = 'Sin foto';
    }
    abrirModal('modalProducto');
    setTimeout(function () {
      if (existe) { f.precio.focus(); try { f.precio.select(); } catch (e) { } }   // lo más común: cambiar el precio
      else (f.codigo.value ? f.nombre : f.codigo).focus();
    }, 50);
  }

  function alElegirFoto() {
    var input = this, archivo = input.files && input.files[0];
    if (!archivo) return;
    $('sinFoto').textContent = 'Procesando foto…';
    procesarArchivo(archivo).then(function (dataUrl) {
      fotoEditada = dataUrl;
      mostrarFotoModal(dataUrl);
    }, function (e) {
      aviso(e.message || 'No se pudo usar esa imagen', true);
    }).then(function () {
      $('sinFoto').textContent = 'Sin foto';
      input.value = '';                       // para poder elegir la misma foto otra vez
    });
  }
  $('inputFotoCamara').onchange = alElegirFoto;
  $('inputFotoGaleria').onchange = alElegirFoto;

  $('btnGirarFoto').onclick = function () {
    var actual = fotoEditada || $('fotoPreview').getAttribute('src');
    if (!actual) return;
    girarFoto(actual).then(function (girada) { fotoEditada = girada; mostrarFotoModal(girada); },
      function () { aviso('No se pudo girar la foto', true); });
  };
  $('btnQuitarFoto').onclick = function () { fotoEditada = ''; mostrarFotoModal(null); };

  $('formProducto').onsubmit = function (e) {
    e.preventDefault();
    var f = this;
    var p = {
      codigo: f.codigo.value.replace(/\s+/g, ''),
      nombre: f.nombre.value.trim(),
      precio: Math.round(parseFloat(f.precio.value) * 100) / 100
    };
    if (!p.codigo || !p.nombre || isNaN(p.precio) || p.precio < 0) { aviso('Revisa los datos del producto', true); return; }
    var previo = productos[p.codigo];
    p.stock = previo ? previo.stock : null;
    p.tiene_foto = previo ? !!previo.tiene_foto : false;
    p.foto_version = previo ? previo.foto_version || 0 : 0;
    var cambioDatos = !previo || previo.nombre !== p.nombre || previo.precio !== p.precio;
    productos[p.codigo] = p;
    if (cambioDatos) cola.push({ tipo: 'producto', datos: { codigo: p.codigo, nombre: p.nombre, precio: p.precio } });

    // la foto va después del producto en la cola (el servidor necesita que el producto exista)
    var guardadoFoto = Promise.resolve();
    if (fotoEditada !== null) {
      if (fotoEditada) {
        var entrada = { foto: fotoEditada, v: p.foto_version, pendiente: true };
        fotoMem[p.codigo] = entrada;
        p.tiene_foto = true;
        guardadoFoto = fotos.poner(p.codigo, entrada);
      } else {
        delete fotoMem[p.codigo];
        p.tiene_foto = false;
        guardadoFoto = fotos.borrar(p.codigo);
      }
      cola.push({ tipo: 'foto', datos: { codigo: p.codigo } });
    }
    guardar(K.prod, productos);
    guardar(K.cola, cola);
    cerrarModal('modalProducto');

    // si el producto ya estaba en el carrito, actualizar nombre/precio
    carrito.forEach(function (l) { if (l.codigo === p.codigo) { l.nombre = p.nombre; l.precio = p.precio; } });
    if (f.agregar.checked) agregarCodigo(p.codigo); else { guardar(K.carrito, carrito); pintarCarrito(); }
    pintarProductos(); pintarEstado();
    aviso(cambioDatos || fotoEditada !== null ? 'Producto guardado' : 'Sin cambios');
    guardadoFoto.then(function () { sincronizar(); });
  };

  $('listaProductos').onclick = function (e) {
    var li = e.target;
    while (li && li.tagName !== 'LI') li = li.parentNode;
    if (li && li.getAttribute('data-producto')) abrirModalProducto({ codigo: li.getAttribute('data-producto') }, false);
  };
  $('buscarProducto').oninput = pintarProductos;
  $('btnNuevoProducto').onclick = function () { abrirModalProducto({ codigo: '' }, false); };
  $('btnRecargarProductos').onclick = function () {
    if (!configurado()) { aviso('Primero configura la conexión en Ajustes', true); return; }
    sincronizar(true).then(function () {
      if (ultimoError) aviso(ultimoError.mensaje, true); else aviso('Productos actualizados');
    });
  };

  // ------------------------------------------------------------------ resumen
  function rangoPeriodo(periodo) {
    var hoy = new Date(); hoy.setHours(0, 0, 0, 0);
    var desde = new Date(hoy.getTime()), hasta = new Date(hoy.getTime());
    hasta.setDate(hasta.getDate() + 1);
    if (periodo === 'ayer') { desde.setDate(desde.getDate() - 1); hasta.setDate(hasta.getDate() - 1); }
    else if (periodo === 'semana') { desde.setDate(desde.getDate() - 6); }
    else if (periodo === 'mes') { desde.setDate(1); }
    return { desde: desde.toISOString(), hasta: hasta.toISOString() };
  }

  // Resumen sin internet: solo con las ventas hechas en este celular (están en el historial)
  function htmlResumenLocal(r) {
    var desde = new Date(r.desde).getTime(), hasta = new Date(r.hasta).getTime();
    var total = 0, ventas = 0, arts = 0, metodos = {};
    historial.forEach(function (v) {
      var t = new Date(v.fecha).getTime();
      if (t < desde || t >= hasta) return;
      total += +v.total || 0; ventas++; arts += +v.articulos || 0;
      var m = metodos[v.metodo] || (metodos[v.metodo] = { total: 0, ventas: 0 });
      m.total += +v.total || 0; m.ventas++;
    });
    var sel = $('periodoResumen'), etiqueta = sel.options[sel.selectedIndex].text;
    var html = '<div class="aviso-linea" style="margin:0 0 12px">Sin internet: solo se muestran las ventas de <b>este celular</b>.</div>' +
      '<span class="rotulo">Vendido en este celular · ' + esc(etiqueta) + '</span>' +
      '<div class="grande">' + dinero(total) + '</div>' +
      '<div class="cifras"><div><b>' + ventas + '</b><span>ventas</span></div>' +
      '<div><b>' + arts + '</b><span>artículos</span></div>' +
      '<div><b>' + dinero(ventas ? total / ventas : 0) + '</b><span>por venta</span></div></div>';
    var claves = Object.keys(metodos);
    if (claves.length) {
      html += '<div class="subtitulo-tarjeta">Forma de pago</div><div class="barras">';
      claves.sort(function (a, b) { return metodos[b].total - metodos[a].total; }).forEach(function (k) {
        var pct = total > 0 ? Math.round(100 * metodos[k].total / total) : 0;
        html += '<div class="barra-fila"><div class="cab"><span>' + esc(k) + ' · ' + metodos[k].ventas + '</span>' +
          '<span class="num"><b>' + dinero(metodos[k].total) + '</b> · ' + pct + '%</span></div>' +
          '<div class="pista"><div class="relleno" style="width:' + pct + '%"></div></div></div>';
      });
      html += '</div>';
    }
    return html;
  }

  $('btnResumen').onclick = function () {
    var caja = $('resumenServidor');
    caja.innerHTML = '<span class="rotulo">Consultando…</span>';
    var r = rangoPeriodo($('periodoResumen').value);
    // primero subir lo pendiente para que el resumen esté completo
    sincronizar().then(function () {
      return rpc('resumen_ventas', { p_desde: r.desde, p_hasta: r.hasta });
    }).then(function (d) {
      var sel = $('periodoResumen'), etiqueta = sel.options[sel.selectedIndex].text;
      var ticket = d.num_ventas ? d.total / d.num_ventas : 0;
      var html = '<span class="rotulo">Total vendido · ' + esc(etiqueta) + '</span>' +
        '<div class="grande">' + dinero(d.total) + '</div>' +
        '<div class="cifras">' +
        '<div><b>' + d.num_ventas + '</b><span>ventas</span></div>' +
        '<div><b>' + d.articulos + '</b><span>artículos</span></div>' +
        '<div><b>' + dinero(ticket) + '</b><span>por venta</span></div></div>';
      if (d.por_metodo && d.por_metodo.length) {
        html += '<div class="subtitulo-tarjeta">Forma de pago</div><div class="barras">';
        d.por_metodo.forEach(function (m) {
          var pct = d.total > 0 ? Math.round(100 * m.total / d.total) : 0;
          html += '<div class="barra-fila"><div class="cab"><span>' + esc(m.metodo_pago) + ' · ' + m.ventas + '</span>' +
            '<span class="num"><b>' + dinero(m.total) + '</b> · ' + pct + '%</span></div>' +
            '<div class="pista"><div class="relleno" style="width:' + pct + '%"></div></div></div>';
        });
        html += '</div>';
      }
      if (d.top && d.top.length) {
        html += '<div class="subtitulo-tarjeta">Más vendidos</div><ol class="ranking">';
        d.top.forEach(function (t, i) {
          html += '<li><span class="pos">' + (i + 1) + '</span><span class="nom">' + esc(t.nombre) + '</span>' +
            '<span class="num">' + t.cantidad + ' · <b>' + dinero(t.total) + '</b></span></li>';
        });
        html += '</ol>';
      }
      if (cola.length) html += '<div class="aviso-linea">Hay ' + cola.length + ' envío(s) sin subir que todavía no aparecen aquí.</div>';
      caja.innerHTML = html;
    }, function (err) {
      if (err.tipo === 'red') { caja.innerHTML = htmlResumenLocal(r); return; }
      caja.innerHTML = '<span class="nota error" style="padding:0">' + esc(err.mensaje) + '</span>';
    });
  };

  // ------------------------------------------------------------------ ajustes
  function llenarAjustes() {
    var f = $('formAjustes');
    f.url.value = cfg.url || ''; f.key.value = cfg.key || ''; f.clave.value = cfg.clave || '';
    f.vendedor.value = cfg.vendedor || ''; f.moneda.value = cfg.moneda || '$';
  }
  // Los teclados de los celulares ponen mayúscula al inicio, agregan espacios o cortan la línea al pegar.
  // Se corrige aquí para que conectar otro celular no falle por eso.
  function limpiarUrl(t) {
    t = String(t || '').replace(/\s+/g, '');
    var panel = /supabase\.com\/dashboard\/project\/([a-z0-9]+)/i.exec(t);      // pegaron la dirección del panel
    if (panel) return 'https://' + panel[1].toLowerCase() + '.supabase.co';
    t = t.replace(/^https?:\/\//i, '').replace(/\/(rest|auth)\/v1.*$/i, '').replace(/\/+$/, '');
    if (!t) return '';
    if (/\.supabase\.co$/i.test(t)) t = t.toLowerCase();
    var local = /^(localhost|127\.0\.0\.1)(:|$)/.test(t);
    return (local ? 'http://' : 'https://') + t;
  }
  function limpiarClavePublica(t) {
    t = String(t || '').replace(/\s+/g, '');                      // una clave nunca lleva espacios
    if (/^sb_publishable_/i.test(t)) t = 'sb_publishable_' + t.substr(15);
    else if (/^eyj/i.test(t)) t = 'eyJ' + t.substr(3);
    return t;
  }
  function esClaveSecreta(k) {
    if (/^sb_secret_/i.test(k)) return true;
    if (!/^eyJ/.test(k) || !window.atob) return false;
    try {                                                        // clave «service_role» antigua (JWT)
      var cuerpo = k.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      while (cuerpo.length % 4) cuerpo += '=';
      return JSON.parse(atob(cuerpo)).role === 'service_role';
    } catch (e) { return false; }
  }
  $('formAjustes').onsubmit = function (e) {
    e.preventDefault();
    var f = this, res = $('resultadoAjustes');
    cfg.url = limpiarUrl(f.url.value); cfg.key = limpiarClavePublica(f.key.value); cfg.clave = f.clave.value.trim();
    f.url.value = cfg.url; f.key.value = cfg.key;           // que se vea lo que se va a usar
    var problema = !cfg.url ? 'Falta la URL del proyecto.' : !cfg.key ? 'Falta la clave pública.' :
      !cfg.clave ? 'Falta la clave de la tienda.' : esClaveSecreta(cfg.key) ?
      'Esa es la clave SECRETA de Supabase: no la uses aquí. Copia la «publishable» (sb_publishable_…) o la «anon».' : '';
    if (problema) {
      if (esClaveSecreta(cfg.key)) { cfg.key = ''; f.key.value = ''; }
      guardar(K.cfg, cfg);
      res.className = 'nota error'; res.textContent = '✗ ' + problema;
      return;
    }
    cfg.vendedor = f.vendedor.value.trim(); cfg.moneda = f.moneda.value.trim() || '$';
    guardar(K.cfg, cfg);
    res.className = 'nota'; res.textContent = 'Probando conexión…';
    ultimoError = null;
    sincronizar(true).then(function () {
      if (ultimoError) { res.className = 'nota error'; res.textContent = '✗ ' + ultimoError.mensaje; }
      else {
        res.className = 'nota exito';
        res.textContent = '✓ Conexión correcta. ' + Object.keys(productos).length + ' producto(s) en el catálogo.';
      }
      pintarCarrito(); pintarProductos();
    });
  };
  $('btnSyncAhora').onclick = $('estadoSync').onclick = function () {
    if (!configurado()) { cambiarTab('ajustes'); return; }
    sincronizar(true).then(function () {
      if (ultimoError) aviso(ultimoError.mensaje, true); else aviso('Todo está al día');
    });
  };
  $('btnBorrarErrores').onclick = function () {
    if (!errores.length) { aviso('No hay errores'); return; }
    if (!confirm('Se descartarán ' + errores.length + ' elemento(s) que el servidor rechazó. ¿Continuar?')) return;
    errores = []; guardar(K.errores, errores); pintarEstado();
  };

  // ------------------------------------------------------------------ cámara / escáner
  var escaner = null, camaraActiva = false, arrancando = false;
  var ultimoCodigo = '', ultimoTiempo = 0;

  function cargarLibreria() {
    return new Promise(function (resolve, reject) {
      if (window.Html5Qrcode) { resolve(); return; }
      var s = document.createElement('script');
      s.src = LIB_ESCANER;
      s.onload = function () { resolve(); };
      s.onerror = function () { s.parentNode.removeChild(s); reject(new Error('no se pudo descargar el lector (¿sin internet?)')); };
      document.head.appendChild(s);
    });
  }

  function alLeer(texto) {
    var ahora = Date.now();
    if (hayModalAbierto()) return;
    if (ahora - ultimoTiempo < 900) return;                                 // pausa mínima entre lecturas
    if (texto === ultimoCodigo && ahora - ultimoTiempo < 2500) return;      // mismo código seguido
    ultimoCodigo = texto; ultimoTiempo = ahora;
    agregarCodigo(texto);
  }

  function iniciarCamara() {
    var local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (location.protocol !== 'https:' && !local) {
      aviso('La cámara solo funciona si la app se abre con https://', true); return;
    }
    if (arrancando) return;
    arrancando = true;
    $('camaraCaja').className = 'camara';
    $('camaraMsg').textContent = 'Iniciando cámara…';
    $('btnCamara').innerHTML = '■ Detener cámara';
    cargarLibreria().then(function () {
      var F = window.Html5QrcodeSupportedFormats;
      escaner = new window.Html5Qrcode('lector', {
        verbose: false,
        formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.ITF, F.QR_CODE],
        experimentalFeatures: { useBarCodeDetectorIfSupported: true }
      });
      return escaner.start({ facingMode: 'environment' }, {
        fps: 10,
        disableFlip: true,
        qrbox: function (w, h) {
          return { width: Math.max(60, Math.floor(w * 0.85)), height: Math.max(60, Math.floor(h * 0.45)) };
        }
      }, alLeer, function () { /* frame sin código: normal */ });
    }).then(function () {
      camaraActiva = true; arrancando = false;
      $('camaraMsg').textContent = 'Apunta al código de barras';
    }).catch(function (e) {
      arrancando = false;
      detenerCamara();
      var m = (e && (e.message || e.name)) || String(e);
      if (/Permission|NotAllowed/i.test(m)) m = 'no diste permiso para usar la cámara';
      aviso('No se pudo abrir la cámara: ' + m + '. Puedes escribir el código a mano.', true);
    });
  }

  function detenerCamara() {
    var esc2 = escaner;
    escaner = null;
    $('camaraCaja').className = 'camara oculto';
    $('btnCamara').innerHTML = HTML_BTN_CAMARA;
    if (esc2 && camaraActiva) {
      esc2.stop().then(function () { try { esc2.clear(); } catch (e) { } }, function () { });
    }
    camaraActiva = false;
  }

  $('btnCamara').onclick = function () {
    if (camaraActiva || arrancando) detenerCamara(); else iniciarCamara();
  };
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && camaraActiva) detenerCamara();   // ahorrar batería
    if (!document.hidden) sincronizar();                     // al volver a la app, subir lo pendiente
  });

  // ------------------------------------------------------------------ ayuda
  function enPantallaInicio() {
    return !!(window.navigator.standalone ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches));
  }
  function pintarAyuda() {
    var nProd = Object.keys(productos).length;
    var conectado = configurado() && !(ultimoError && ultimoError.tipo === 'clave');
    var iphone = /iphone|ipad|ipod/i.test(navigator.userAgent);
    var pasos = [
      { hecho: conectado, titulo: 'Conectar con la base de datos',
        detalle: conectado ? 'Listo: las ventas se guardan en Supabase.' :
          (configurado() ? 'La clave de la tienda no es correcta.' : 'Escribe en Ajustes los datos de tu proyecto de Supabase.'),
        boton: 'Ajustes', ir: 'ajustes' },
      { hecho: nProd > 0, titulo: 'Dar de alta productos',
        detalle: nProd > 0 ? 'Tienes ' + nProd + ' producto' + (nProd > 1 ? 's' : '') + '.' :
          'Escanea un producto: si es nuevo, la app te pide nombre y precio.',
        boton: 'Vender', ir: 'vender' },
      { hecho: historial.length > 0, titulo: 'Hacer la primera venta',
        detalle: historial.length ? 'Ya hay ' + historial.length + ' venta' + (historial.length > 1 ? 's' : '') + ' en este celular.' :
          'Escanea, revisa el carrito y toca Cobrar.',
        boton: 'Vender', ir: 'vender' },
      { hecho: enPantallaInicio(), titulo: 'Ponerla en la pantalla de inicio',
        detalle: enPantallaInicio() ? 'Ya la abres como app.' :
          (iphone ? 'En Safari toca Compartir y luego "Agregar a inicio".' : 'En el menú ⋮ de Chrome elige "Agregar a pantalla de inicio".') }
    ];
    var listos = 0, html = '';
    pasos.forEach(function (p, i) {
      if (p.hecho) listos++;
      html += '<li class="' + (p.hecho ? 'hecho' : '') + '">' +
        '<span class="marca">' + (p.hecho ? '✓' : (i + 1)) + '</span>' +
        '<div class="texto"><b>' + esc(p.titulo) + '</b><span>' + esc(p.detalle) + '</span></div>' +
        (!p.hecho && p.ir ? '<button type="button" class="btn" data-ir="' + p.ir + '">' + esc(p.boton) + '</button>' : '') +
        '</li>';
    });
    $('ayudaPasos').innerHTML = html;
    $('ayudaProgreso').textContent = listos === pasos.length ? '· ¡todo listo!' : '· ' + listos + ' de ' + pasos.length;
  }
  $('ayudaPasos').onclick = function (e) {
    var ir = e.target.getAttribute && e.target.getAttribute('data-ir');
    if (ir) { cambiarTab(ir); window.scrollTo(0, 0); }
  };

  var HTML_BTN_CAMARA = $('btnCamara').innerHTML;

  // ------------------------------------------------------------------ pestañas
  function cambiarTab(nombre) {
    Array.prototype.forEach.call(document.querySelectorAll('.pestanas button'), function (b) {
      b.className = b.getAttribute('data-tab') === nombre ? 'activa' : '';
    });
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (s) {
      s.className = s.className.replace(/\s*\bactiva\b/g, '') + (s.id === 'tab-' + nombre ? ' activa' : '');
    });
    if (nombre !== 'vender' && camaraActiva) detenerCamara();
    if (nombre === 'productos') pintarProductos();
    if (nombre === 'resumen') pintarHistorial();
    if (nombre === 'ajustes') { llenarAjustes(); pintarEstado(); }
    if (nombre === 'ayuda') pintarAyuda();
  }
  Array.prototype.forEach.call(document.querySelectorAll('.pestanas button'), function (b) {
    b.onclick = function () { cambiarTab(b.getAttribute('data-tab')); };
  });

  // ------------------------------------------------------------------ teclado en pantalla
  // Si el teclado encoge la pantalla, se esconden la navegación y la barra de cobro para dejar espacio.
  // (Con un lector USB/Bluetooth no aparece teclado, así que la barra de cobro sigue visible.)
  var altoMax = window.innerHeight;
  window.addEventListener('resize', function () {
    if (window.innerHeight > altoMax) altoMax = window.innerHeight;
    var a = document.activeElement, escribiendo = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
    var teclado = escribiendo && window.innerHeight < altoMax - 150;
    document.body.className = teclado ? 'teclado' : '';
  });

  // ------------------------------------------------------------------ arranque
  window.addEventListener('online', function () { sincronizar(); });
  window.addEventListener('offline', function () { pintarEstado(); });
  setInterval(function () { sincronizar(); }, CADA_SYNC_MS);

  if ('serviceWorker' in navigator &&
      (location.protocol === 'https:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname))) {
    navigator.serviceWorker.register('sw.js').catch(function () { });
  }
  // Pedir almacenamiento "persistente": así el navegador no borra las ventas pendientes
  // aunque el celular se quede con poco espacio (Chrome lo concede a las apps instaladas o muy usadas).
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persisted().then(function (ya) { if (!ya) return navigator.storage.persist(); }).catch(function () { });
  }

  pintarCarrito();
  pintarEstado();
  pintarHistorial();
  if (!configurado()) cambiarTab('ayuda');      // la primera vez se muestra cómo empezar
  else sincronizar(true);

  // Para pruebas desde la consola
  window.caja = { agregarCodigo: agregarCodigo, sincronizar: sincronizar };
})();
