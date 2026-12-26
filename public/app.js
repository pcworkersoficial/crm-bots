// Panel del CRM. Sin frameworks: arma la pantalla con DOM y habla con /api.
(function () {
  'use strict';
  var app = document.getElementById('app');
  var yo = null;
  var vista = 'resumen';
  var abrirLuego = null; // {bot, jid}: charla a abrir al entrar a la bandeja
  var fichaLuego = null; // {empresa, tel}: ficha a abrir al entrar a Clientes
  var timer = null;
  var pedidoInstalar = null; // evento de Chrome/Edge para instalar el panel como app

  // Tema: claro (el diseño de siempre) u oscuro, a elección de cada aparato.
  var marcaActual = null;
  var tema = (function () { try { return localStorage.getItem('crm-tema') === 'oscuro' ? 'oscuro' : 'claro'; } catch (e) { return 'claro'; } })();
  function aplicarTema() {
    document.documentElement.setAttribute('data-tema', tema);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', tema === 'oscuro' ? '#0B1D3D' : '#FFFFFF');
  }
  aplicarTema();
  function textoTema() { return tema === 'oscuro' ? 'Modo claro' : 'Modo oscuro'; }
  function alternarTema() {
    tema = tema === 'oscuro' ? 'claro' : 'oscuro';
    try { localStorage.setItem('crm-tema', tema); } catch (e) { /* sin almacenamiento: dura hasta recargar */ }
    aplicarTema();
    aplicarMarca(marcaActual);
    Array.prototype.forEach.call(document.querySelectorAll('.btn.tema'), function (b) { b.textContent = textoTema(); });
  }
  function crearBotonTema(antes) {
    var b = document.createElement('button');
    b.className = 'btn sec tema';
    b.textContent = textoTema();
    b.title = 'Cambia entre el diseño claro y el oscuro en este aparato';
    b.addEventListener('click', function () { if (antes) antes(); alternarTema(); });
    return b;
  }

  // Botón "Instalar app": solo aparece cuando el navegador lo permite y todavía no está instalada.
  var botonInstalar = null;
  function crearBotonInstalar() {
    botonInstalar = document.createElement('button');
    botonInstalar.className = 'btn sec instalar';
    botonInstalar.textContent = 'Instalar app';
    botonInstalar.hidden = !pedidoInstalar;
    botonInstalar.addEventListener('click', function () {
      if (!pedidoInstalar) return;
      var p = pedidoInstalar; pedidoInstalar = null; botonInstalar.hidden = true;
      p.prompt();
    });
    return botonInstalar;
  }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    pedidoInstalar = e;
    if (botonInstalar) botonInstalar.hidden = false;
  });
  window.addEventListener('appinstalled', function () {
    pedidoInstalar = null;
    if (botonInstalar) botonInstalar.hidden = true;
  });
  // Avisos push: solo donde el navegador los soporta (en iPhone, con la app ya agregada a la pantalla de inicio).
  var botonAvisos = null, suscripcion = null;
  var pushPosible = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  function b64aBytes(b64) {
    var s = (b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function pintarAvisos() {
    if (!botonAvisos) return;
    botonAvisos.hidden = !pushPosible;
    botonAvisos.textContent = suscripcion ? 'Avisos: sí' : 'Activar avisos';
    botonAvisos.title = suscripcion ? 'Este aparato recibe avisos. Tocá para apagarlos.' : 'Recibí un aviso cuando entra una charla nueva o el bot deriva una gestión';
  }
  function crearBotonAvisos() {
    botonAvisos = document.createElement('button');
    botonAvisos.className = 'btn sec avisos';
    botonAvisos.addEventListener('click', alternarAvisos);
    pintarAvisos();
    return botonAvisos;
  }
  function alternarAvisos() {
    if (!pushPosible) return;
    botonAvisos.disabled = true;
    var listo = function () { botonAvisos.disabled = false; pintarAvisos(); };
    navigator.serviceWorker.ready.then(function (reg) {
      if (suscripcion) {
        if (!window.confirm('¿Apagar los avisos en este aparato?')) return;
        var ep = suscripcion.endpoint;
        return suscripcion.unsubscribe().then(function () {
          suscripcion = null;
          return api('POST', '/api/push/desuscribir', { endpoint: ep });
        });
      }
      return Notification.requestPermission().then(function (perm) {
        if (perm !== 'granted') {
          window.alert('El navegador tiene los avisos bloqueados para este panel. Habilitalos en los permisos del sitio y probá de nuevo.');
          return;
        }
        return api('GET', '/api/push/clave').then(function (r) {
          return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64aBytes(r.clave) });
        }).then(function (sub) {
          suscripcion = sub;
          return api('POST', '/api/push/suscribir', { suscripcion: sub.toJSON(), aparato: navigator.userAgent });
        });
      });
    }).catch(function (x) { window.alert('No pude cambiar los avisos: ' + (x && x.message || x)); }).then(listo, listo);
  }
  // Si este aparato ya tenía avisos, se lo recuerda al servidor sin mandar el aviso de bienvenida.
  function revisarAvisos() {
    if (!pushPosible || !yo) return;
    navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
      suscripcion = sub; pintarAvisos();
      if (sub) api('POST', '/api/push/suscribir', { suscripcion: sub.toJSON(), aparato: navigator.userAgent, silencioso: true }).catch(function () {});
    }).catch(function () {});
  }

  // Al abrir el panel desde un aviso: ?charla=<bot>:<jid> abre esa charla, ?gestion=<número> la busca en Gestiones.
  var gestionBuscada = null;
  var informeMes = null; // mes (YYYY-MM) a mostrar en Informe
  var informeEmpresa = null;
  var semanaElegida = null; // lunes (YYYY-MM-DD) de la semana a mostrar en Semana
  var semanaEmpresa = null;
  (function () {
    var q = new URLSearchParams(location.search);
    var ch = q.get('charla'), ge = q.get('gestion'), se = q.get('semana'), ag = q.get('agenda'), fi = q.get('ficha'), inf = q.get('informe'), ga = q.get('gasto');
    if (ch && /^\d+:[0-9]{6,20}@(s\.whatsapp\.net|lid)$/.test(ch)) {
      var i = ch.indexOf(':');
      vista = 'bandeja'; abrirLuego = { bot: Number(ch.slice(0, i)), jid: ch.slice(i + 1) };
    } else if (ge && /^[A-Za-z0-9-]{1,30}$/.test(ge)) {
      vista = 'gestiones'; gestionBuscada = ge;
    } else if (se && /^\d{4}-\d{2}-\d{2}$/.test(se)) {
      vista = 'semana'; semanaElegida = se;
    } else if (fi && /^\d+:[0-9]{10}$/.test(fi)) {
      vista = 'clientes'; fichaLuego = { empresa: Number(fi.split(':')[0]), tel: fi.split(':')[1] };
    } else if (inf && /^\d{4}-\d{2}$/.test(inf)) {
      vista = 'informe'; informeMes = inf;
    } else if (ag) {
      vista = 'agenda';
    } else if (ga) {
      vista = 'gasto';
    }
    if (ch || ge || se || ag || fi || inf || ga) history.replaceState(null, '', '/');
  })();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () { /* sin service worker el panel anda igual */ });
    });
  }

  // ---------- utilidades ----------
  function h(tag, attrs, hijos) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'on') Object.keys(attrs.on).forEach(function (ev) { e.addEventListener(ev, attrs.on[ev]); });
      else if (k === 'text') e.textContent = attrs.text;
      else if (attrs[k] !== false && attrs[k] != null) e.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    });
    (hijos || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function api(metodo, ruta, cuerpo) {
    var op = { method: metodo, headers: { 'X-CRM': '1' }, credentials: 'same-origin' };
    if (cuerpo) { op.headers['Content-Type'] = 'application/json'; op.body = JSON.stringify(cuerpo); }
    return fetch(ruta, op).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.status === 401 && ruta !== '/api/login') { yo = null; pintar(); }
        if (!r.ok) { var err = new Error(d.error || ('Error ' + r.status)); err.datos = d; throw err; }
        return d;
      });
    });
  }
  function hora(ts) {
    if (!ts) return '';
    var d = new Date(ts * 1000), hoy = new Date();
    return d.toDateString() === hoy.toDateString()
      ? d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  }
  // 'YYYY-MM-DD HH:MM:SS' en UTC (como lo guarda el servidor) → hora local; si no es hoy, con la fecha.
  function horaUtc(txt) {
    var d = new Date(txt.replace(' ', 'T') + 'Z');
    var hm = d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? hm : hm + ' del ' + d.toLocaleDateString('es-AR', { day: 'numeric', month: 'numeric' });
  }
  function limpiar() { if (timer) { clearInterval(timer); timer = null; } app.textContent = ''; }

  // Celu: las tablas se muestran apiladas (una tarjeta por fila). Cada celda lleva el título de su columna
  // en data-label, que el CSS muestra a la izquierda. Se hace solo, para cualquier tabla que aparezca.
  function etiquetarTablas() {
    Array.prototype.forEach.call(app.querySelectorAll('table'), function (t) {
      var filas = t.querySelectorAll('tr'), cab = null;
      for (var i = 0; i < filas.length; i++) { if (filas[i].querySelector('th')) { cab = filas[i]; break; } }
      if (!cab) return;
      t.classList.add('apilada'); cab.classList.add('fila-titulos');
      var titulos = Array.prototype.map.call(cab.children, function (c) { return c.textContent.trim(); });
      Array.prototype.forEach.call(filas, function (f) {
        if (f === cab) return;
        Array.prototype.forEach.call(f.children, function (c, k) {
          if (c.tagName !== 'TD' || c.hasAttribute('colspan')) return;
          if (titulos[k]) { if (c.getAttribute('data-label') !== titulos[k]) c.setAttribute('data-label', titulos[k]); }
          else c.classList.add('sin-titulo');
        });
      });
    });
  }
  var etiquetando = false;
  if (window.MutationObserver) {
    new MutationObserver(function () {
      if (etiquetando) return;
      etiquetando = true;
      (window.requestAnimationFrame || setTimeout)(function () { etiquetarTablas(); etiquetando = false; });
    }).observe(app, { childList: true, subtree: true });
  }

  // ---------- Marca blanca ----------
  // La gente de una empresa con marca cargada ve su nombre, su color y su logo en el panel.
  function luminancia(hex) {
    var c = [1, 3, 5].map(function (i) { var v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  // El color de marca tiene que leerse sobre el fondo: en el tema oscuro un color muy oscuro se aclara
  // mezclándolo con blanco; en el claro, un color muy claro se oscurece mezclándolo con negro.
  function colorLegible(hex, fondo) {
    var rgb = [1, 3, 5].map(function (i) { return parseInt(hex.slice(i, i + 2), 16); });
    var out = hex, paso = 0, oscuro = fondo === 'oscuro';
    while ((oscuro ? luminancia(out) < 0.25 : luminancia(out) > 0.3) && paso < 10) {
      paso++;
      out = '#' + rgb.map(function (v) { var x = Math.round(oscuro ? v + (255 - v) * paso * 0.1 : v * (1 - paso * 0.1)); return ('0' + x.toString(16)).slice(-2); }).join('');
    }
    return out;
  }
  function aplicarMarca(m) {
    var raiz = document.documentElement;
    marcaActual = m || null;
    if (m && m.color && /^#[0-9a-fA-F]{6}$/.test(m.color)) {
      var c = colorLegible(m.color, tema);
      raiz.style.setProperty('--acento', c);
      // Texto de los botones: blanco sobre colores oscuros, azul marino sobre los claros.
      raiz.style.setProperty('--sobre-acento', luminancia(c) > 0.35 ? '#071630' : '#FFFFFF');
    } else { raiz.style.removeProperty('--acento'); raiz.style.removeProperty('--sobre-acento'); }
    document.title = (m && m.nombre ? m.nombre : 'CRM · PC Workers') + (m && m.nombre ? ' · Panel' : '');
  }
  function marcaCabecera() {
    var m = yo && yo.marca;
    if (!m) return h('b', { text: 'CRM' });
    return h('span', { class: 'marca' }, [m.logo ? h('img', { src: m.logo, alt: '' }) : null, h('b', { text: m.nombre || 'CRM' })]);
  }

  // ---------- pantallas ----------
  function pintar() {
    limpiar();
    if (!yo) { aplicarMarca(null); return login(); }
    if (yo.debe_cambiar_clave) return cambiarClave(true);
    app.appendChild(barra());
    var main = h('main');
    app.appendChild(main);
    app.appendChild(barraAbajo());
    document.body.classList.remove('hoja-abierta');
    if (vista === 'admin') admin(main); else if (vista === 'gestiones') gestiones(main); else if (vista === 'clave') { main.appendChild(formClave(false)); } else if (vista === 'bandeja') bandeja(main); else if (vista === 'web') chatWeb(main); else if (vista === 'clientes') clientes(main); else if (vista === 'embudo') embudo(main); else if (vista === 'semana') semana(main); else if (vista === 'agenda') agenda(main); else if (vista === 'informe') informeMensual(main); else if (vista === 'gasto' && yo.rol === 'superadmin') gastoIa(main); else resumen(main);
  }

  function login() {
    var err = h('p', { class: 'error' });
    var email = h('input', { type: 'email', autocomplete: 'username', required: true });
    var clave = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    var f = h('form', { class: 'tarjeta', on: { submit: function (e) {
      e.preventDefault(); err.textContent = '';
      api('POST', '/api/login', { email: email.value, clave: clave.value })
        .then(cargarYo).catch(function (x) { err.textContent = x.message; });
    } } }, [
      h('h1', { text: 'CRM · PC Workers' }), h('p', { class: 'sub', text: 'Entrá con tu cuenta' }),
      h('label', { text: 'Email' }), email, h('label', { text: 'Contraseña' }), clave,
      h('button', { class: 'btn', type: 'submit', text: 'Entrar' }), err,
    ]);
    app.appendChild(h('div', { class: 'centro' }, [f]));
    email.focus();
  }

  function formClave(obligatorio) {
    var err = h('p', { class: 'error' });
    var a = h('input', { type: 'password', autocomplete: 'current-password' });
    var n = h('input', { type: 'password', autocomplete: 'new-password', minlength: 10 });
    var n2 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 10 });
    return h('div', { class: 'centro' }, [h('form', { class: 'tarjeta', on: { submit: function (e) {
      e.preventDefault(); err.textContent = '';
      if (n.value !== n2.value) { err.textContent = 'Las contraseñas nuevas no coinciden'; return; }
      api('POST', '/api/cambiar-clave', { actual: a.value, nueva: n.value })
        .then(function () { vista = 'resumen'; return cargarYo(); }).catch(function (x) { err.textContent = x.message; });
    } } }, [
      h('h1', { text: 'Cambiar contraseña' }),
      h('p', { class: 'sub', text: obligatorio ? 'Antes de seguir, elegí una contraseña tuya (mínimo 10 caracteres).' : 'Mínimo 10 caracteres.' }),
      h('label', { text: obligatorio ? 'Contraseña temporal' : 'Contraseña actual' }), a,
      h('label', { text: 'Contraseña nueva' }), n, h('label', { text: 'Repetí la contraseña nueva' }), n2,
      h('button', { class: 'btn', type: 'submit', text: 'Guardar' }), err,
      obligatorio ? h('button', { class: 'btn sec', type: 'button', text: 'Salir', on: { click: salir } }) : null,
    ])]);
  }
  function cambiarClave(obligatorio) { app.appendChild(formClave(obligatorio)); }

  function salir() { api('POST', '/api/logout').finally(function () { yo = null; pintar(); }); }

  // Íconos chicos (trazo) para la barra de abajo del celu.
  var ICONOS = {
    resumen: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    semana: 'M3 6h18v15H3zM3 10h18M8 3v5M16 3v5',
    informe: 'M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h8',
    bandeja: 'M4 4h16v12H8l-4 4z',
    clientes: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c0-4 3-6 7-6s7 2 7 6M17 11a3 3 0 1 0 0-6M22 21c0-3-2-5-5-5.5',
    embudo: 'M3 4h18l-7 8v6l-4 2v-8z',
    agenda: 'M3 5h18v16H3zM3 10h18M8 2v5M16 2v5M8 15l2 2 4-4',
    web: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
    gestiones: 'M9 4h6v3H9zM6 5h-1v16h14V5h-1M9 12h6M9 16h6',
    gasto: 'M12 2v20M17 6H9.5a3 3 0 0 0 0 6h5a3 3 0 0 1 0 6H6',
    admin: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-1-3-2 .5-1.5-1.5.5-2-3-1-1 2h-2l-1-2-3 1 .5 2L6 7.5 4 7 3 10l2 1v2l-2 1 1 3 2-.5L7.5 18 7 20l3 1 1-2h2l1 2 3-1-.5-2 1.5-1.5 2 .5 1-3-2-1z',
    mas: 'M4 6h16M4 12h16M4 18h16',
  };
  function icono(id) {
    return s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'ico' }, [s('path', { d: ICONOS[id] || ICONOS.mas })]);
  }
  // Pestañas que ve este usuario, en orden. "abajo" = cuáles van en la barra de abajo del celu (las de uso diario).
  function pestañas() {
    var esAdmin = yo.rol === 'superadmin' || yo.rol === 'admin';
    return [
      { id: 'resumen', txt: 'Resumen' }, { id: 'semana', txt: 'Semana' }, { id: 'informe', txt: 'Informe' }, { id: 'bandeja', txt: 'Charlas' },
      yo.clientes ? { id: 'clientes', txt: 'Clientes' } : null, yo.clientes ? { id: 'embudo', txt: 'Embudo' } : null,
      yo.clientes ? { id: 'agenda', txt: 'Agenda', numero: yo.agendaVencidos } : null,
      { id: 'web', txt: 'Chat web' }, { id: 'gestiones', txt: 'Gestiones' },
      yo.rol === 'superadmin' ? { id: 'gasto', txt: 'Gasto IA' } : null, esAdmin ? { id: 'admin', txt: 'Administrar' } : null,
    ].filter(Boolean);
  }
  function pestañasAbajo(lista) {
    var ids = lista.map(function (p) { return p.id; });
    var orden = yo.clientes ? ['resumen', 'bandeja', 'clientes', 'agenda'] : ['resumen', 'bandeja', 'web', 'gestiones'];
    return orden.filter(function (id) { return ids.indexOf(id) > -1; });
  }
  function contador(numero) {
    return numero ? h('span', { class: 'contador', title: numero + (numero > 1 ? ' seguimientos vencidos' : ' seguimiento vencido'), text: String(numero) }) : null;
  }
  function ir(id) { vista = id; pintar(); window.scrollTo(0, 0); }

  function barra() {
    var lista = pestañas();
    function tab(p) {
      return h('button', { class: vista === p.id ? 'on' : '', 'data-tab': p.id, on: { click: function () { ir(p.id); } } }, [p.txt, contador(p.numero)]);
    }
    var actual = lista.filter(function (p) { return p.id === vista; })[0];
    return h('header', { class: 'top' }, [
      marcaCabecera(),
      h('span', { class: 'seccion', text: vista === 'clave' ? 'Contraseña' : actual ? actual.txt : '' }),
      h('nav', { class: 'pestanas' }, lista.map(tab)),
      h('div', { class: 'yo' }, [
        h('span', { text: yo.nombre + (yo.empresa ? ' · ' + yo.empresa : '') }),
        crearBotonInstalar(),
        crearBotonAvisos(),
        crearBotonTema(),
        h('button', { class: 'btn sec', text: 'Contraseña', on: { click: function () { ir('clave'); } } }),
        h('button', { class: 'btn sec', text: 'Salir', on: { click: salir } }),
      ]),
    ]);
  }

  // Celu: barra fija abajo con las pestañas de todos los días + "Más", que abre una hoja con todo lo demás.
  function barraAbajo() {
    var lista = pestañas(), abajo = pestañasAbajo(lista);
    var hoja = h('div', { class: 'hoja-fondo', hidden: true, on: { click: function (e) { if (e.target === hoja) cerrar(); } } });
    function cerrar() { hoja.hidden = true; document.body.classList.remove('hoja-abierta'); }
    function abrir() { armarHoja(); hoja.hidden = false; document.body.classList.add('hoja-abierta'); }
    function armarHoja() {
      hoja.textContent = '';
      var cuenta = [];
      if (botonInstalar && !botonInstalar.hidden) cuenta.push(h('button', { class: 'btn sec', text: 'Instalar app', on: { click: function () { cerrar(); botonInstalar.click(); } } }));
      if (botonAvisos && !botonAvisos.hidden) cuenta.push(h('button', { class: 'btn sec', text: botonAvisos.textContent, on: { click: function () { cerrar(); botonAvisos.click(); } } }));
      cuenta.push(crearBotonTema());
      cuenta.push(h('button', { class: 'btn sec', text: 'Contraseña', on: { click: function () { cerrar(); ir('clave'); } } }));
      cuenta.push(h('button', { class: 'btn sec', text: 'Salir', on: { click: function () { cerrar(); salir(); } } }));
      hoja.appendChild(h('div', { class: 'hoja', role: 'dialog', 'aria-label': 'Todas las secciones' }, [
        h('div', { class: 'hoja-cab' }, [h('b', { text: 'Secciones' }), h('button', { class: 'btn sec chico', text: 'Cerrar', on: { click: cerrar } })]),
        h('div', { class: 'hoja-grilla' }, lista.map(function (p) {
          return h('button', { class: 'hoja-item' + (vista === p.id ? ' on' : ''), 'data-tab-celu': p.id, on: { click: function () { cerrar(); ir(p.id); } } },
            [icono(p.id), h('span', { text: p.txt }), contador(p.numero)]);
        })),
        h('div', { class: 'hoja-cuenta' }, [h('small', { text: yo.nombre + (yo.empresa ? ' · ' + yo.empresa : '') }), h('div', { class: 'fila-botones' }, cuenta)]),
      ]));
    }
    var enHoja = abajo.indexOf(vista) === -1;
    var nav = h('nav', { class: 'abajo', 'aria-label': 'Secciones' }, abajo.map(function (id) {
      var p = lista.filter(function (x) { return x.id === id; })[0];
      return h('button', { class: vista === id ? 'on' : '', 'data-tab-celu': id, on: { click: function () { ir(id); } } }, [icono(id), h('span', { text: p.txt }), contador(p.numero)]);
    }).concat([h('button', { class: 'mas' + (enHoja ? ' on' : ''), 'aria-haspopup': 'dialog', on: { click: abrir } }, [icono('mas'), h('span', { text: 'Más' })])]));
    return h('div', {}, [nav, hoja]);
  }

  // ---------- Bandeja ----------
  function bandeja(main) {
    var cont = h('div', { class: 'bandeja' });
    main.appendChild(cont);
    var sel = h('select', { 'aria-label': 'Bot' });
    var est = h('div', { class: 'estado' }, [h('i'), h('span', { text: '…' })]);
    var buscar = h('input', { type: 'search', placeholder: 'Buscar por nombre o número' });
    var lista = h('div', { class: 'chats' });
    var conv = h('section', { class: 'conv' }, [h('div', { class: 'vacio', text: 'Elegí una charla de la izquierda.' })]);
    cont.appendChild(h('aside', { class: 'lista' }, [h('div', { class: 'cab' }, [sel, est, buscar]), lista]));
    cont.appendChild(conv);

    var bots = [], chats = [], actual = null;

    function cargarChats() {
      var id = sel.value; if (!id) return;
      api('GET', '/api/bots/' + id + '/estado').then(function (r) {
        est.className = 'estado' + (r.estado === 'open' ? ' open' : '');
        est.lastChild.textContent = r.estado === 'open' ? 'WhatsApp conectado' : 'WhatsApp: ' + r.estado;
      }).catch(function (x) { est.className = 'estado'; est.lastChild.textContent = x.message; });
      api('GET', '/api/bots/' + id + '/chats').then(function (l) { chats = l; pintarLista(); if (actual && actual._pausa) actual._pausa(); })
        .catch(function (x) { lista.textContent = ''; lista.appendChild(h('div', { class: 'vacio', text: x.message })); });
    }
    function pintarLista() {
      var q = buscar.value.trim().toLowerCase();
      lista.textContent = '';
      var f = chats.filter(function (c) { return !q || (c.nombre || '').toLowerCase().indexOf(q) > -1 || c.numero.indexOf(q) > -1; });
      if (!f.length) { lista.appendChild(h('div', { class: 'vacio', text: chats.length ? 'Nada con esa búsqueda.' : 'Todavía no hay charlas.' })); return; }
      f.forEach(function (c) {
        lista.appendChild(h('button', { class: 'chat' + (actual && actual.jid === c.jid ? ' on' : ''), on: { click: function () { abrir(c); } } }, [
          h('div', { class: 'n' }, [h('span', {}, [c.nombre || ('+' + c.numero), c.pausa ? h('span', { class: 'tag pausa', text: 'Bot en pausa' }) : null]), h('small', { text: hora(c.ts) })]),
          h('div', { class: 'u', text: (c.ultimoDeMi ? 'Vos/bot: ' : '') + (c.ultimoTexto || '') }),
        ]));
      });
    }
    function abrir(c) {
      actual = c; cont.classList.add('abierta'); pintarLista();
      conv.textContent = '';
      var msgs = h('div', { class: 'msgs' });
      var txt = h('textarea', { placeholder: 'Escribí una respuesta… (Enter envía, Shift+Enter baja de línea)' });
      var err = h('p', { class: 'error' });
      var btn = h('button', { class: 'btn', text: 'Enviar' });
      function mandar() {
        var t = txt.value.trim(); if (!t) return;
        btn.disabled = true; err.textContent = '';
        api('POST', '/api/bots/' + sel.value + '/chats/' + encodeURIComponent(c.jid) + '/enviar', { texto: t })
          .then(function (r) { txt.value = ''; if (r.pausa) { c.pausa = r.pausa; actualizarChat(); } setTimeout(cargarMsgs, 800); })
          .catch(function (x) { err.textContent = x.message; }).finally(function () { btn.disabled = false; txt.focus(); });
      }
      btn.addEventListener('click', mandar);
      txt.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); mandar(); } });
      var cajaPausa = h('div', { class: 'pausa-caja' });
      conv.appendChild(h('div', { class: 'cab' }, [
        h('button', { class: 'btn sec volver', text: '←', 'aria-label': 'Volver', on: { click: function () { cont.classList.remove('abierta'); actual = null; } } }),
        h('div', { class: 'quien' }, [h('b', { text: c.nombre || ('+' + c.numero) }), h('div', { class: 'estado', text: '+' + c.numero })]),
        botonFicha((bots.filter(function (x) { return String(x.id) === sel.value; })[0] || {}).empresa_id,
          c.numeroReal || (/@s\.whatsapp\.net$/.test(c.jid) ? c.numero : '')),
        cajaPausa,
      ]));
      var rutaPausa = function () { return '/api/bots/' + sel.value + '/chats/' + encodeURIComponent(c.jid) + '/pausa'; };
      function pintarPausa() {
        var fresco = chats.filter(function (x) { return x.jid === c.jid; })[0];
        if (fresco) c.pausa = fresco.pausa;
        cajaPausa.textContent = '';
        if (c.pausa) {
          var txtP = c.pausa.hasta ? 'Bot en pausa hasta las ' + horaUtc(c.pausa.hasta) : 'Bot en pausa';
          cajaPausa.appendChild(h('span', { class: 'tag pausa', text: txtP, title: c.pausa.por ? 'Pausado por ' + c.pausa.por : '' }));
          cajaPausa.appendChild(h('button', { class: 'btn sec', text: 'Reanudar bot', on: { click: function () {
            api('DELETE', rutaPausa()).then(function () { c.pausa = null; actualizarChat(); }).catch(function (x) { err.textContent = x.message; });
          } } }));
        } else {
          var elegir = h('select', { 'aria-label': 'Pausar el bot en esta charla' }, [
            h('option', { value: '', text: 'Pausar bot…' }),
            h('option', { value: '30', text: '30 minutos' }),
            h('option', { value: '120', text: '2 horas' }),
            h('option', { value: '480', text: '8 horas' }),
            h('option', { value: '1440', text: '24 horas' }),
            h('option', { value: '0', text: 'Hasta que lo reanude' }),
          ]);
          elegir.addEventListener('change', function () {
            if (elegir.value === '') return;
            api('POST', rutaPausa(), { minutos: Number(elegir.value) })
              .then(function (r) { c.pausa = r.pausa; actualizarChat(); }).catch(function (x) { err.textContent = x.message; });
          });
          cajaPausa.appendChild(elegir);
        }
      }
      function actualizarChat() {
        chats.forEach(function (x) { if (x.jid === c.jid) x.pausa = c.pausa; });
        pintarLista(); pintarPausa();
      }
      c._pausa = pintarPausa;
      conv.appendChild(msgs);
      conv.appendChild(h('div', {}, [h('div', { class: 'enviar' }, [txt, btn]), err]));
      function cargarMsgs() {
        if (actual !== c) return;
        api('GET', '/api/bots/' + sel.value + '/chats/' + encodeURIComponent(c.jid) + '/mensajes').then(function (r) {
          var abajo = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 60;
          msgs.textContent = '';
          if (!r.mensajes.length) msgs.appendChild(h('div', { class: 'vacio', text: 'Sin mensajes de texto.' }));
          r.mensajes.forEach(function (m) {
            msgs.appendChild(h('div', { class: 'msg' + (m.deMi ? ' mio' : '') }, [m.texto, h('small', { text: hora(m.ts) })]));
          });
          if (abajo || !msgs.dataset.listo) { msgs.scrollTop = msgs.scrollHeight; msgs.dataset.listo = '1'; }
        }).catch(function (x) { err.textContent = x.message; });
      }
      pintarPausa();
      cargarMsgs();
      c._recargar = cargarMsgs;
    }

    sel.addEventListener('change', function () { actual = null; cont.classList.remove('abierta'); conv.textContent = ''; conv.appendChild(h('div', { class: 'vacio', text: 'Elegí una charla de la izquierda.' })); cargarChats(); });
    buscar.addEventListener('input', pintarLista);
    api('GET', '/api/bots').then(function (l) {
      bots = l;
      if (!bots.length) {
        lista.appendChild(h('div', { class: 'vacio', text: yo.rol === 'superadmin' ? 'Todavía no cargaste ningún bot. Hacelo en Administrar.' : 'Tu empresa todavía no tiene bots.' }));
        sel.hidden = true; est.hidden = true; return;
      }
      bots.forEach(function (b) { sel.appendChild(h('option', { value: b.id, text: b.nombre + (yo.rol === 'superadmin' ? ' · ' + b.empresa : '') })); });
      var pedido = abrirLuego; abrirLuego = null;
      if (pedido) sel.value = String(pedido.bot);
      cargarChats();
      if (pedido) {
        api('GET', '/api/bots/' + sel.value + '/chats').then(function (l) {
          chats = l; pintarLista();
          var ult = function (v) { return String(v || '').replace(/\D/g, '').slice(-10); };
          var buscado = ult(pedido.jid.split('@')[0]);
          var c = l.filter(function (x) { return x.jid === pedido.jid; })[0] ||
            l.filter(function (x) { return buscado && (ult(x.numero) === buscado || ult(x.numeroReal) === buscado); })[0];
          if (c) abrir(c);
          else { conv.textContent = ''; conv.appendChild(h('div', { class: 'vacio', text: 'No encontré esa charla en este bot (puede ser vieja o de otro número).' })); }
        });
      }
      timer = setInterval(function () { cargarChats(); if (actual && actual._recargar) actual._recargar(); }, 10000);
    });
  }

  // ---------- Chat de la página web ----------
  // Solo lectura: lo que la gente charló con el bot en la web y los datos que dejó.
  function chatWeb(main) {
    var cont = h('div', { class: 'bandeja' });
    main.appendChild(cont);
    var sel = h('select', { 'aria-label': 'Bot' });
    var buscar = h('input', { type: 'search', placeholder: 'Buscar por nombre, teléfono, correo o veterinaria' });
    var exportar = h('button', { class: 'btn sec chico', text: 'Descargar contactos (CSV)' });
    var lista = h('div', { class: 'chats' });
    var conv = h('section', { class: 'conv' }, [h('div', { class: 'vacio', text: 'Elegí una charla de la izquierda.' })]);
    cont.appendChild(h('aside', { class: 'lista' }, [h('div', { class: 'cab' }, [sel, buscar, exportar]), lista]));
    cont.appendChild(conv);
    var charlas = [], actual = null, ficha = null, msgs = null, acciones = null, botsWeb = [];

    function titulo(c) { return c.nombre || 'Visitante web'; }
    function cuando(c) { return c.actualizado ? haceIso(c.actualizado) : 'antes del registro'; }
    function textoBusqueda(c) { return [c.nombre, c.telefono, c.email, c.empresa, c.localidad, c.primerMensaje].join(' ').toLowerCase(); }

    function cargar() {
      if (!sel.value) return;
      api('GET', '/api/bots/' + sel.value + '/web').then(function (l) {
        charlas = l;
        if (actual) { var f = charlas.filter(function (x) { return x.id === actual.id; })[0]; if (f) { actual = f; pintarFicha(); } }
        pintarLista();
      }).catch(function (x) { lista.textContent = ''; lista.appendChild(h('div', { class: 'vacio', text: x.message })); });
    }
    function pintarLista() {
      var q = buscar.value.trim().toLowerCase();
      lista.textContent = '';
      var f = charlas.filter(function (c) { return !q || textoBusqueda(c).indexOf(q) > -1; });
      if (!f.length) { lista.appendChild(h('div', { class: 'vacio', text: charlas.length ? 'Nada con esa búsqueda.' : 'Todavía no hay charlas en la web.' })); return; }
      f.forEach(function (c) {
        var tiene = c.telefono || c.email;
        var etiqueta = c.contactado ? h('span', { class: 'tag ok', text: c.contactado.whatsapp ? 'Le escribieron por WhatsApp' : 'Le escribieron por correo' })
          : tiene ? null : h('span', { class: 'tag pausa', text: 'Sin contacto' });
        lista.appendChild(h('button', { class: 'chat' + (actual && actual.id === c.id ? ' on' : ''), on: { click: function () { abrir(c); } } }, [
          h('div', { class: 'n' }, [h('span', {}, [titulo(c), etiqueta]), h('small', { text: cuando(c) })]),
          h('div', { class: 'u', text: [c.empresa, c.localidad].filter(Boolean).join(' · ') || c.primerMensaje || (c.mensajes + ' mensajes') }),
        ]));
      });
    }
    function dato(etiqueta, valor, link) {
      var v = !valor ? h('span', { class: 'falta', text: 'No lo dejó' })
        : link ? h('a', { href: link, target: '_blank', rel: 'noopener', text: valor }) : h('span', { text: valor });
      return h('div', {}, [h('small', { text: etiqueta }), v]);
    }
    function pintarFicha() {
      if (!ficha || !actual) return;
      var c = actual;
      ficha.textContent = '';
      ficha.appendChild(dato('Nombre', c.nombre));
      ficha.appendChild(dato('Teléfono', c.telefono, c.whatsapp ? 'tel:+' + c.whatsapp : null));
      ficha.appendChild(dato('Correo', c.email, c.email ? 'mailto:' + c.email : null));
      ficha.appendChild(dato('Veterinaria o institución', c.empresa));
      ficha.appendChild(dato('Localidad', c.localidad));
      ficha.appendChild(dato('Primer mensaje', c.creado ? fechaCorta(c.creado) : ''));
      pintarAcciones();
    }

    // ---- Escribirle a la persona por WhatsApp (desde el número del bot) o por correo ----
    function empresaActual() { var b = botsWeb.filter(function (x) { return String(x.id) === sel.value; })[0]; return b ? b.empresa : ''; }
    function saludo(c) {
      var emp = empresaActual();
      return 'Hola' + (c.nombre ? ', ' + c.nombre.split(' ')[0] : '') + '. Le escribimos de ' + (emp || 'nuestra empresa') +
        ' por la consulta que nos dejó en nuestra página web. ';
    }
    function pintarAcciones() {
      if (!acciones || !actual) return;
      var c = actual;
      acciones.textContent = '';
      var yaWa = c.contactado && c.contactado.whatsapp, yaMail = c.contactado && c.contactado.correo;
      if (yaWa) {
        acciones.appendChild(h('span', { class: 'nota bien', text: 'Le escribió ' + (yaWa.por || 'alguien del equipo') + ' por WhatsApp (' + horaUtc(yaWa.cuando) + ').' }));
        acciones.appendChild(h('button', { class: 'btn sec chico', text: 'Ver la charla de WhatsApp', on: { click: function () {
          abrirLuego = { bot: Number(sel.value), jid: yaWa.destino + '@s.whatsapp.net' }; vista = 'bandeja'; pintar();
        } } }));
      }
      if (c.telefono || c.whatsapp) {
        acciones.appendChild(h('button', { class: 'btn chico', text: yaWa ? 'Escribirle otra vez por WhatsApp' : 'Escribirle por WhatsApp', on: { click: abrirWhatsApp } }));
      }
      if (c.email) {
        var asunto = 'Su consulta en la web' + (empresaActual() ? ' de ' + empresaActual() : '');
        acciones.appendChild(h('a', { class: 'btn sec chico', text: yaMail ? 'Escribirle otra vez por correo' : 'Escribirle por correo',
          href: 'mailto:' + encodeURIComponent(c.email) + '?subject=' + encodeURIComponent(asunto) + '&body=' + encodeURIComponent(saludo(c)),
          on: { click: function () {
            api('POST', '/api/bots/' + sel.value + '/web/' + encodeURIComponent(c.id) + '/correo', { email: c.email }).then(cargar).catch(function () {});
          } } }));
      }
      if (!c.telefono && !c.email) acciones.appendChild(h('span', { class: 'nota', text: 'No dejó teléfono ni correo: no hay forma de escribirle.' }));
    }
    function abrirWhatsApp() {
      var c = actual; if (!c || !acciones) return;
      acciones.textContent = '';
      var num = h('input', { type: 'tel', value: c.whatsapp || String(c.telefono || '').replace(/\D/g, ''), 'aria-label': 'Número de WhatsApp' });
      var txt = h('textarea', { rows: '4' }); txt.value = saludo(c);
      var err = h('p', { class: 'error' });
      var btn = h('button', { class: 'btn', text: 'Enviar por WhatsApp' });
      var ayuda = c.whatsapp ? 'Revisá que el número esté bien antes de mandar.' :
        'No pude armar el número solo con lo que escribió (' + (c.telefono || 'nada') + '): completalo con 549 + código de área + número, sin 0 ni 15.';
      btn.addEventListener('click', function () {
        btn.disabled = true; err.textContent = '';
        api('POST', '/api/bots/' + sel.value + '/web/' + encodeURIComponent(c.id) + '/whatsapp', { numero: num.value, texto: txt.value })
          .then(function (r) {
            c.contactado = c.contactado || {};
            c.contactado.whatsapp = { destino: r.jid.split('@')[0], por: yo.nombre, cuando: new Date().toISOString().replace('T', ' ').slice(0, 19) };
            pintarAcciones(); pintarLista(); cargar();
          })
          .catch(function (x) { err.textContent = x.message; btn.disabled = false; });
      });
      acciones.appendChild(h('div', { class: 'escribir-wa' }, [
        h('label', {}, [h('small', { text: 'Número de WhatsApp (con 549 y el código de área)' }), num]),
        h('small', { class: 'nota', text: ayuda }),
        txt,
        h('small', { class: 'nota', text: 'Sale desde el número del bot. Cuando conteste, el bot queda en pausa en esa charla y la seguís en Charlas.' }),
        h('div', { class: 'fila-botones' }, [btn, h('button', { class: 'btn sec', text: 'Cancelar', on: { click: pintarAcciones } })]),
        err,
      ]));
      txt.focus(); txt.setSelectionRange(txt.value.length, txt.value.length);
    }
    function abrir(c) {
      actual = c; cont.classList.add('abierta'); pintarLista();
      conv.textContent = '';
      ficha = h('div', { class: 'ficha' });
      msgs = h('div', { class: 'msgs' });
      conv.appendChild(h('div', { class: 'cab' }, [
        h('button', { class: 'btn sec volver', text: '←', 'aria-label': 'Volver', on: { click: function () { cont.classList.remove('abierta'); actual = null; } } }),
        h('div', { class: 'quien' }, [h('b', { text: titulo(c) }), h('div', { class: 'estado', text: 'Chat de la página web · ' + cuando(c) })]),
      ]));
      acciones = h('div', { class: 'acciones-web' });
      conv.appendChild(ficha);
      conv.appendChild(acciones);
      conv.appendChild(msgs);
      pintarFicha();
      cargarMsgs();
    }
    function cargarMsgs() {
      var c = actual; if (!c || !msgs) return;
      api('GET', '/api/bots/' + sel.value + '/web/' + encodeURIComponent(c.id)).then(function (r) {
        if (actual !== c) return;
        var abajo = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 60;
        msgs.textContent = '';
        if (!r.mensajes.length) msgs.appendChild(h('div', { class: 'vacio', text: 'Sin mensajes.' }));
        r.mensajes.forEach(function (m) { msgs.appendChild(h('div', { class: 'msg' + (m.deMi ? ' mio' : '') }, [m.texto])); });
        if (abajo || !msgs.dataset.listo) { msgs.scrollTop = msgs.scrollHeight; msgs.dataset.listo = '1'; }
      }).catch(function (x) { msgs.textContent = ''; msgs.appendChild(h('div', { class: 'vacio', text: x.message })); });
    }
    exportar.addEventListener('click', function () {
      var campo = function (v) { v = String(v == null ? '' : v); return /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
      var filas = [['Fecha', 'Nombre', 'Teléfono', 'Correo', 'Veterinaria o institución', 'Localidad', 'Primer mensaje', 'Mensajes']];
      charlas.filter(function (c) { return c.nombre || c.telefono || c.email; }).forEach(function (c) {
        filas.push([c.actualizado ? fechaCorta(c.actualizado) : '', c.nombre, c.telefono, c.email, c.empresa, c.localidad, c.primerMensaje, c.mensajes]);
      });
      var csv = '\ufeff' + filas.map(function (f) { return f.map(campo).join(';'); }).join('\r\n');
      var url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      var a = h('a', { href: url, download: 'contactos-web.csv' });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    });
    sel.addEventListener('change', function () { actual = null; cont.classList.remove('abierta'); conv.textContent = ''; conv.appendChild(h('div', { class: 'vacio', text: 'Elegí una charla de la izquierda.' })); cargar(); });
    buscar.addEventListener('input', pintarLista);
    api('GET', '/api/bots').then(function (l) {
      var conWeb = l.filter(function (b) { return b.chat_web; });
      if (!conWeb.length) {
        lista.appendChild(h('div', { class: 'vacio', text: 'Ningún bot tiene chat en la página web todavía.' }));
        sel.hidden = true; buscar.hidden = true; exportar.hidden = true; return;
      }
      botsWeb = conWeb;
      conWeb.forEach(function (b) { sel.appendChild(h('option', { value: b.id, text: b.nombre + (yo.rol === 'superadmin' ? ' · ' + b.empresa : '') })); });
      cargar();
      timer = setInterval(function () { cargar(); cargarMsgs(); }, 15000);
    });
  }

  // ---------- Clientes: ficha de cada persona y copiloto ----------
  // Una persona por empresa y teléfono: junta sus charlas de WhatsApp, del chat web y sus gestiones.
  var ETAPAS_NOMBRE = { consulta: 'Consulta', presupuesto: 'Presupuesto', negociacion: 'Negociación', ganado: 'Ganado', perdido: 'Perdido' };
  var TERMO_NOMBRE = { frio: 'Frío', tibio: 'Tibio', caliente: 'Caliente' };
  var MOTIVOS_NOMBRE = { precio: 'Por el precio', no_contesto: 'Dejó de contestar', eligio_otro: 'Eligió a otro', no_tenemos: 'No tenemos lo que busca', no_era_cliente: 'No era una venta', otro: 'Otro motivo' };
  function plata(n) { return n == null ? '' : '$ ' + Number(n).toLocaleString('es-AR', { maximumFractionDigits: 0 }); }
  function diasDesde(ms) {
    if (!ms) return '';
    var d = Math.floor((Date.now() - ms) / 86400000);
    return d <= 0 ? 'hoy' : d === 1 ? 'hace 1 día' : 'hace ' + d + ' días';
  }

  // Pasa a un cliente a otra etapa. Ganado pregunta el monto y Perdido el motivo, en una ventanita; las demás van directo.
  // c: { empresaId, tel, nombre, monto }. listo(contacto) se llama cuando quedó guardado.
  function cambiarEtapa(c, etapa, listo) {
    var ruta = '/api/clientes/' + c.empresaId + '/' + c.tel;
    function guardar(cuerpo, err, boton) {
      if (boton) boton.disabled = true;
      return api('PATCH', ruta, cuerpo).then(function (r) { cerrar(); listo(r.contacto); })
        .catch(function (x) { if (err) { err.textContent = x.message; if (boton) boton.disabled = false; } else window.alert(x.message); });
    }
    var fondo = null;
    function cerrar() { if (fondo && fondo.parentNode) fondo.parentNode.removeChild(fondo); document.removeEventListener('keydown', tecla); }
    function tecla(e) { if (e.key === 'Escape') cerrar(); }
    if (etapa !== 'ganado' && etapa !== 'perdido') return guardar({ etapa: etapa || null });
    var err = h('p', { class: 'error' });
    var nombre = c.nombre || ('+' + c.tel);
    var campos = [], leer;
    if (etapa === 'ganado') {
      var monto = h('input', { inputmode: 'decimal', placeholder: 'Ej: 150.000', value: c.monto != null ? String(c.monto) : '' });
      campos = [h('label', { class: 'campo' }, ['¿Por cuánto se cerró? (opcional)', monto])];
      leer = function () { return { etapa: 'ganado', monto: monto.value.trim() || null }; };
    } else {
      var motivo = h('select', {}, [h('option', { value: '', text: 'Elegí el motivo' })]
        .concat(Object.keys(MOTIVOS_NOMBRE).map(function (k) { return h('option', { value: k, text: MOTIVOS_NOMBRE[k] }); })));
      var nota = h('input', { placeholder: 'En una línea, qué pasó', maxlength: '200' });
      var filaNota = h('label', { class: 'campo', hidden: true }, ['¿Qué pasó?', nota]);
      motivo.addEventListener('change', function () { filaNota.hidden = motivo.value !== 'otro'; });
      campos = [h('label', { class: 'campo' }, ['¿Por qué se perdió?', motivo]), filaNota];
      leer = function () { return { etapa: 'perdido', motivo_perdida: motivo.value || null, motivo_nota: nota.value.trim() || null }; };
    }
    var ok = h('button', { class: 'btn', type: 'submit', text: etapa === 'ganado' ? 'Marcar como ganado' : 'Marcar como perdido' });
    var caja = h('form', { class: 'ventana', role: 'dialog', 'aria-modal': 'true', on: { submit: function (e) { e.preventDefault(); guardar(leer(), err, ok); } } }, [
      h('h3', { text: (etapa === 'ganado' ? 'Ganado: ' : 'Perdido: ') + nombre }),
    ].concat(campos).concat([err, h('div', { class: 'botones' }, [ok, h('button', { class: 'btn sec', type: 'button', text: 'Cancelar', on: { click: cerrar } })])]));
    fondo = h('div', { class: 'ventana-fondo', on: { click: function (e) { if (e.target === fondo) cerrar(); } } }, [caja]);
    document.body.appendChild(fondo);
    document.addEventListener('keydown', tecla);
    var primero = caja.querySelector('input,select'); if (primero) primero.focus();
  }
  var COPILOTO_QUIETO_MS = 30 * 60000; // analiza solo si la charla quedó quieta media hora
  function pildoraTermo(t) { return t ? h('span', { class: 'termo ' + t, text: TERMO_NOMBRE[t] || t }) : null; }
  function botonFicha(empresaId, telefono, clase) {
    var d = String(telefono || '').replace(/\D/g, '');
    if (!yo.clientes || !empresaId || d.length < 10) return null;
    return h('button', { class: 'btn sec chico' + (clase ? ' ' + clase : ''), text: 'Ficha del cliente', on: { click: function () {
      fichaLuego = { empresa: Number(empresaId), tel: d.slice(-10) }; vista = 'clientes'; pintar();
    } } });
  }

  // ---------- Seguimientos (tareas con fecha en la ficha) ----------
  function dosDig(n) { return (n < 10 ? '0' : '') + n; }
  function fechaInput(d) { return d.getFullYear() + '-' + dosDig(d.getMonth() + 1) + '-' + dosDig(d.getDate()); }
  function horaInput(d) { return dosDig(d.getHours()) + ':' + dosDig(d.getMinutes()); }
  function enDias(n, hora) { var d = new Date(); d.setDate(d.getDate() + n); return { fecha: fechaInput(d), hora: hora || '09:00' }; }
  function enHoras(n) { var d = new Date(Date.now() + n * 3600000); d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0); return { fecha: fechaInput(d), hora: horaInput(d) }; }
  var POSPONER = [
    ['En 1 hora', function () { return enHoras(1); }],
    ['Mañana 9:00', function () { return enDias(1); }],
    ['En 3 días', function () { return enDias(3); }],
    ['En una semana', function () { return enDias(7); }],
  ];
  function chipSeguimiento(sg) {
    if (!sg) return null;
    var d = new Date(sg.vence), hoy = new Date();
    var txt = sg.vencido ? 'Seguimiento vencido'
      : d.toDateString() === hoy.toDateString() ? 'Seguimiento hoy ' + d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        : 'Seguimiento ' + d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' });
    return h('span', { class: 'tag seg' + (sg.vencido ? ' vencido' : ''), title: sg.texto, text: txt });
  }
  // Una línea de seguimiento con sus botones. op: { cliente: {empresaId, tel, nombre} (muestra el nombre), listo(), err }
  function filaSeguimiento(sg, op) {
    var err = op.err || h('p', { class: 'error' });
    function cambiar(cuerpo) {
      return api('PATCH', '/api/seguimientos/' + sg.id, cuerpo).then(function () { refrescarContador(); op.listo(); })
        .catch(function (x) { err.textContent = x.message; });
    }
    var esAdmin = yo.rol === 'superadmin' || yo.rol === 'admin';
    var quien = [sg.asignado ? 'Para ' + sg.asignado : 'Para cualquiera del equipo', sg.por ? 'lo cargó ' + sg.por : null].filter(Boolean).join(' · ');
    if (sg.hecho) {
      return h('div', { class: 'seg-fila hecho' }, [
        h('span', { class: 'seg-check on', text: '✓', 'aria-hidden': 'true' }),
        h('div', { class: 'seg-txt' }, [h('p', { text: sg.texto }), h('small', { class: 'nota', text: 'Hecho' + (sg.hechoPor ? ' por ' + sg.hechoPor : '') + ' · ' + fechaCorta(new Date(sg.hecho).toISOString()) })]),
        h('button', { class: 'btn sec chico', text: 'Deshacer', on: { click: function () { cambiar({ hecho: false }); } } }),
      ]);
    }
    var pos = h('select', { class: 'seg-posponer', 'aria-label': 'Posponer' }, [h('option', { value: '', text: 'Posponer…' })]
      .concat(POSPONER.map(function (p, i) { return h('option', { value: String(i), text: p[0] }); })));
    pos.addEventListener('change', function () { var i = pos.value; pos.value = ''; if (i !== '') cambiar(POSPONER[Number(i)][1]()); });
    var nombre = op.cliente ? (op.cliente.nombre || ('+' + op.cliente.tel)) : null;
    return h('div', { class: 'seg-fila' + (sg.vencido ? ' vencido' : '') }, [
      h('button', { class: 'seg-check', title: 'Marcar como hecho', 'aria-label': 'Marcar como hecho', on: { click: function () { cambiar({ hecho: true }); } } }),
      h('div', { class: 'seg-txt' }, [
        nombre ? h('button', { class: 'emb-nombre', text: nombre, title: 'Abrir la ficha', on: { click: function () {
          fichaLuego = { empresa: op.cliente.empresaId, tel: op.cliente.tel }; vista = 'clientes'; pintar();
        } } }) : null,
        h('p', { text: sg.texto }),
        h('small', { class: 'nota' }, [h('b', { class: sg.vencido ? 'seg-cuando vencido' : 'seg-cuando', text: (sg.vencido ? 'Venció ' : 'Vence ') + sg.cuando }), ' · ' + quien]),
      ]),
      h('div', { class: 'seg-acc' }, [
        pos,
        (esAdmin || sg.usuarioId === yo.id) ? h('button', { class: 'btn sec chico borrar', text: 'Borrar', on: { click: function () {
          if (!window.confirm('¿Borrar este seguimiento?')) return;
          api('DELETE', '/api/seguimientos/' + sg.id).then(function () { refrescarContador(); op.listo(); }).catch(function (x) { err.textContent = x.message; });
        } } }) : null,
      ]),
    ]);
  }
  // Vuelve a pedir cuántos seguimientos vencidos tengo y actualiza el número de la pestaña Agenda.
  function refrescarContador() {
    api('GET', '/api/yo').then(function (u) {
      yo.agendaVencidos = u.agendaVencidos;
      // El número va en la pestaña de arriba y, en el celu, en la barra de abajo.
      Array.prototype.forEach.call(document.querySelectorAll('header.top nav button[data-tab="agenda"], nav.abajo button[data-tab-celu="agenda"]'), function (b) {
        var c = b.querySelector('.contador');
        if (!u.agendaVencidos) { if (c) c.parentNode.removeChild(c); return; }
        if (!c) { c = h('span', { class: 'contador' }); b.appendChild(c); }
        c.textContent = String(u.agendaVencidos);
      });
    }).catch(function () {});
  }

  // ---------- Agenda: lo que hay que hacer hoy y los clientes que esperan respuesta ----------
  var agendaEmpresa = null, agendaMios = false;
  function agenda(main) {
    try { agendaEmpresa = agendaEmpresa || Number(localStorage.getItem('agenda-empresa')) || null; } catch (e) { /* sin localStorage */ }
    var cont = h('div', { class: 'admin agenda' });
    main.appendChild(cont);
    var selEmpresa = h('select', { 'aria-label': 'Empresa', hidden: true });
    var mios = h('input', { type: 'checkbox' });
    mios.checked = agendaMios;
    var btn = h('button', { class: 'btn sec', text: 'Actualizar', on: { click: function () { cargar(); } } });
    cont.appendChild(h('div', { class: 'res-cab' }, [h('h2', { text: 'Agenda' }), h('div', { class: 'res-acc' }, [
      h('label', { class: 'check' }, [mios, ' Solo los míos']), selEmpresa, btn])]));
    var aviso = h('p', { class: 'nota alerta' });
    var kpis = h('div', { class: 'kpis' });
    var cuerpo = h('div', { class: 'ag-cuerpo' }, [h('p', { class: 'cargando', text: 'Armando la agenda…' })]);
    var err = h('p', { class: 'error' });
    cont.appendChild(aviso); cont.appendChild(kpis); cont.appendChild(err); cont.appendChild(cuerpo);
    selEmpresa.addEventListener('change', function () {
      agendaEmpresa = Number(selEmpresa.value) || null;
      try { localStorage.setItem('agenda-empresa', String(agendaEmpresa || '')); } catch (e) { /* nada */ }
      cargar();
    });
    mios.addEventListener('change', function () { agendaMios = mios.checked; cargar(); });

    function cargar() {
      btn.disabled = true; err.textContent = '';
      var q = [];
      if (agendaEmpresa) q.push('empresa=' + agendaEmpresa);
      if (agendaMios) q.push('mios=1');
      api('GET', '/api/agenda' + (q.length ? '?' + q.join('&') : '')).then(function (r) {
        agendaEmpresa = r.empresaId;
        selEmpresa.textContent = '';
        r.empresas.forEach(function (e) { selEmpresa.appendChild(h('option', { value: e.id, text: e.nombre })); });
        selEmpresa.value = String(r.empresaId || '');
        selEmpresa.hidden = r.empresas.length < 2;
        aviso.textContent = r.errores && r.errores.length ? 'No pude leer: ' + r.errores.join(', ') + '. Puede faltar algún cliente que espera respuesta.' : '';
        dibujar(r);
      }).catch(function (x) {
        if (x.datos && x.datos.error && /empresa/.test(x.datos.error) && agendaEmpresa) { agendaEmpresa = null; return cargar(); }
        cuerpo.textContent = ''; cuerpo.appendChild(h('div', { class: 'vacio', text: x.message }));
      }).finally(function () { btn.disabled = false; });
    }

    function dibujar(r) {
      kpis.textContent = '';
      [
        ['Vencidos', r.vencidos.length, r.vencidos.length ? 'Ya se pasó la fecha' : 'Nada atrasado'],
        ['Para hoy', r.hoy.length, r.hechosHoy ? 'Hoy ya se hicieron ' + r.hechosHoy : ''],
        ['Próximos 7 días', r.proximos.length, ''],
        ['Calientes esperando', r.calientes.length, 'Más de ' + r.horas + ' h sin respuesta'],
      ].forEach(function (k, i) {
        kpis.appendChild(h('div', { class: 'kpi' + ((i === 0 || i === 3) && k[1] ? ' kpi-alerta' : '') }, [h('small', { text: k[0] }), h('b', { text: String(k[1]) }), h('span', { class: 'nota', text: k[2] })]));
      });
      cuerpo.textContent = '';
      var cal = h('section', { class: 'ag-caja ag-calientes' }, [
        h('h3', { text: 'Clientes calientes esperando respuesta' }),
        h('p', { class: 'nota', text: 'La IA los marcó calientes o están en negociación, y hace más de ' + r.horas + ' h que nadie les contesta por WhatsApp o que nadie toma su gestión.' }),
      ]);
      if (!r.calientes.length) cal.appendChild(h('p', { class: 'nota', text: 'Nadie esperando. Bien ahí.' }));
      r.calientes.forEach(function (x) {
        cal.appendChild(h('div', { class: 'seg-fila caliente' }, [
          h('span', { class: 'termo ' + (x.razon === 'caliente' ? 'caliente' : 'tibio'), text: x.razon === 'caliente' ? 'Caliente' : 'Negociación' }),
          h('div', { class: 'seg-txt' }, [
            h('button', { class: 'emb-nombre', text: x.nombre, on: { click: function () { fichaLuego = { empresa: x.empresaId, tel: x.tel }; vista = 'clientes'; pintar(); } } }),
            h('p', { text: x.texto }),
          ]),
          h('div', { class: 'seg-acc' }, [h('button', { class: 'btn chico', text: 'Ver ficha', on: { click: function () { fichaLuego = { empresa: x.empresaId, tel: x.tel }; vista = 'clientes'; pintar(); } } })]),
        ]));
      });
      cuerpo.appendChild(cal);
      [['vencidos', 'Vencidos', 'Nada vencido.'], ['hoy', 'Para hoy', 'Nada para hoy.'], ['proximos', 'Próximos 7 días', 'Nada agendado para la semana.']].forEach(function (g) {
        var caja = h('section', { class: 'ag-caja ag-' + g[0] }, [h('h3', { text: g[1] })]);
        if (!r[g[0]].length) caja.appendChild(h('p', { class: 'nota', text: g[2] }));
        r[g[0]].forEach(function (sg) {
          caja.appendChild(filaSeguimiento(sg, { cliente: { empresaId: sg.empresaId, tel: sg.tel, nombre: sg.contacto }, listo: cargar, err: err }));
        });
        cuerpo.appendChild(caja);
      });
      cuerpo.appendChild(h('p', { class: 'nota chica', text: 'Los seguimientos se cargan desde la ficha de cada cliente. Cuando vence uno, llega un aviso al celu de quien lo tiene asignado (o a todo el equipo si no tiene a nadie).' }));
    }
    cargar();
  }

  function clientes(main) {
    var cont = h('div', { class: 'bandeja' });
    main.appendChild(cont);
    var sel = h('select', { 'aria-label': 'Bot' }, [h('option', { value: '', text: 'Todos los bots' })]);
    var buscar = h('input', { type: 'search', placeholder: 'Buscar por nombre, número o etiqueta' });
    var selEtapa = h('select', { 'aria-label': 'Etapa' }, [h('option', { value: '', text: 'Todas las etapas' })]
      .concat(Object.keys(ETAPAS_NOMBRE).map(function (k) { return h('option', { value: k, text: ETAPAS_NOMBRE[k] }); }))
      .concat([h('option', { value: '-', text: 'Sin etapa' })]));
    var selTermo = h('select', { 'aria-label': 'Termómetro' }, [h('option', { value: '', text: 'Cualquier termómetro' })]
      .concat(['caliente', 'tibio', 'frio'].map(function (k) { return h('option', { value: k, text: TERMO_NOMBRE[k] }); }))
      .concat([h('option', { value: '-', text: 'Sin analizar' })]));
    var aviso = h('p', { class: 'nota alerta cli-aviso' });
    var lista = h('div', { class: 'chats' }, [h('p', { class: 'cargando', text: 'Cargando…' })]);
    var panel = h('section', { class: 'conv cli-panel' }, [h('div', { class: 'vacio', text: 'Elegí un cliente de la izquierda.' })]);
    cont.appendChild(h('aside', { class: 'lista' }, [h('div', { class: 'cab' }, [sel, buscar, h('div', { class: 'cli-filtros' }, [selEtapa, selTermo]), aviso]), lista]));
    cont.appendChild(panel);
    var todos = [], actual = null;

    function clave(c) { return c.empresaId + ':' + c.tel; }
    function cargar() {
      api('GET', '/api/clientes' + (sel.value ? '?bot=' + sel.value : '')).then(function (r) {
        todos = r.clientes;
        aviso.textContent = r.errores && r.errores.length ? 'No pude leer: ' + r.errores.join(', ') : '';
        if (r.ocultosEquipo) aviso.appendChild(h('span', { class: 'cli-ocultos', text: (aviso.textContent ? ' · ' : '') + r.ocultosEquipo +
          (r.ocultosEquipo > 1 ? ' números del equipo o de los bots no se muestran' : ' número del equipo o de un bot no se muestra') +
          (yo.rol !== 'agente' ? ' (se cargan en Administrar).' : '.') }));
        pintarLista();
      }).catch(function (x) { lista.textContent = ''; lista.appendChild(h('div', { class: 'vacio', text: x.message })); });
    }
    function pintarLista() {
      var q = buscar.value.trim().toLowerCase();
      var et = selEtapa.value, te = selTermo.value;
      lista.textContent = '';
      var f = todos.filter(function (c) {
        if (et && (et === '-' ? c.etapa : c.etapa !== et)) return false;
        if (te && (te === '-' ? c.termometro : c.termometro !== te)) return false;
        return !q || [c.nombre, c.numero, c.tel, (c.etiquetas || []).join(' '), c.ultimoTexto].join(' ').toLowerCase().indexOf(q) > -1;
      });
      if (!f.length) { lista.appendChild(h('div', { class: 'vacio', text: todos.length ? 'Nadie con ese filtro.' : 'Todavía no hay clientes con teléfono.' })); return; }
      f.forEach(function (c) {
        var chips = [pildoraTermo(c.termometro), c.etapa ? h('span', { class: 'tag', text: ETAPAS_NOMBRE[c.etapa] || c.etapa }) : null, chipSeguimiento(c.seguimiento)]
          .concat(c.canales.map(function (k) { return h('span', { class: 'tag canal', text: k === 'web' ? 'Web' : 'WhatsApp' }); }))
          .concat(c.gestionesAbiertas ? [h('span', { class: 'tag pausa', text: c.gestionesAbiertas + (c.gestionesAbiertas > 1 ? ' gestiones abiertas' : ' gestión abierta') })] : [])
          .concat((c.etiquetas || []).slice(0, 3).map(function (e) { return h('span', { class: 'tag etiqueta', text: '#' + e }); }));
        lista.appendChild(h('button', { class: 'chat' + (actual && clave(actual) === clave(c) ? ' on' : ''), on: { click: function () { abrir(c); } } }, [
          h('div', { class: 'n' }, [h('span', { text: c.nombre || ('+' + (c.numero || c.tel)) }), h('small', { text: c.ultimo ? hace(Math.floor(c.ultimo / 1000)) : '' })]),
          c.ultimoTexto ? h('div', { class: 'u', text: (c.ultimoDeMi ? 'Bot/equipo: ' : '') + c.ultimoTexto }) : null,
          h('div', { class: 'cli-chips' }, chips),
          yo.rol === 'superadmin' ? h('small', { class: 'nota', text: c.empresa + (c.bots.length ? ' · ' + c.bots.join(', ') : '') }) : null,
        ]));
      });
    }
    function abrir(c) {
      actual = c; cont.classList.add('abierta'); pintarLista();
      fichaCliente(panel, c.empresaId, c.tel, {
        volver: function () { cont.classList.remove('abierta'); actual = null; pintarLista(); },
        alCambiar: function (cambios) { Object.keys(cambios).forEach(function (k) { c[k] = cambios[k]; }); pintarLista(); },
      });
    }

    [sel].forEach(function (x) { x.addEventListener('change', function () { cargar(); }); });
    [selEtapa, selTermo].forEach(function (x) { x.addEventListener('change', pintarLista); });
    buscar.addEventListener('input', pintarLista);
    api('GET', '/api/bots').then(function (l) {
      l.forEach(function (b) { sel.appendChild(h('option', { value: b.id, text: b.nombre + (yo.rol === 'superadmin' ? ' · ' + b.empresa : '') })); });
    }).catch(function () {});
    var pedido = fichaLuego; fichaLuego = null;
    if (pedido) {
      cont.classList.add('abierta');
      actual = { empresaId: pedido.empresa, tel: pedido.tel };
      fichaCliente(panel, pedido.empresa, pedido.tel, {
        volver: function () { cont.classList.remove('abierta'); actual = null; pintarLista(); },
        alCambiar: function () { cargar(); },
      });
    }
    cargar();
  }

  // La ficha en sí: copiloto, línea de tiempo, datos y notas.
  function fichaCliente(panel, empresaId, tel, op) {
    var ruta = '/api/clientes/' + empresaId + '/' + tel;
    panel.textContent = '';
    panel.appendChild(h('p', { class: 'cargando', text: 'Armando la ficha…' }));
    var analizando = false, autoHecho = false;

    function cargar() {
      return api('GET', ruta).then(function (f) {
        if (panel.dataset.ruta && panel.dataset.ruta !== ruta) return;
        dibujar(f);
        return f;
      }).catch(function (x) {
        panel.textContent = '';
        panel.appendChild(h('div', { class: 'cab' }, [h('button', { class: 'btn sec volver', text: '←', 'aria-label': 'Volver', on: { click: op.volver } })]));
        panel.appendChild(h('div', { class: 'vacio', text: x.message }));
      });
    }
    panel.dataset.ruta = ruta;

    function dibujar(f) {
      var nombre = f.contacto.nombre || f.detectado.nombre || ('+' + (f.numero || f.tel));
      panel.textContent = '';
      var chatWa = f.chats[0];
      panel.appendChild(h('div', { class: 'cab' }, [
        h('button', { class: 'btn sec volver', text: '←', 'aria-label': 'Volver', on: { click: op.volver } }),
        h('div', { class: 'quien' }, [
          h('b', { text: nombre }),
          h('div', { class: 'estado', text: (f.numero ? '+' + f.numero : 'Sin número completo') + (yo.rol === 'superadmin' ? ' · ' + f.empresa : '') }),
        ]),
        h('div', { class: 'cli-canales' }, f.canales.map(function (k) { return h('span', { class: 'tag canal', text: k === 'web' ? 'Chat web' : 'WhatsApp' }); })),
        chatWa ? h('button', { class: 'btn sec chico', text: 'Abrir charla', on: { click: function () {
          abrirLuego = { bot: chatWa.botId, jid: chatWa.jid }; vista = 'bandeja'; pintar();
        } } }) : null,
      ]));
      var cuerpo = h('div', { class: 'cli-cuerpo' });
      panel.appendChild(cuerpo);
      f.avisos.forEach(function (a) { cuerpo.appendChild(h('p', { class: 'nota alerta', text: a })); });
      var grid = h('div', { class: 'cli-grid' });
      cuerpo.appendChild(grid);
      var izq = h('div', { class: 'cli-col' }), der = h('div', { class: 'cli-col' });
      grid.appendChild(izq); grid.appendChild(der);
      var seg = tarjetaSeguimientos(f);
      izq.appendChild(tarjetaCopiloto(f));
      der.appendChild(seg);
      der.appendChild(tarjetaDatos(f));
      der.appendChild(tarjetaNotas(f));
      izq.appendChild(tarjetaLinea(f));
      // Análisis automático: solo si hay novedades y la charla quedó quieta (así no se analiza a mitad de charla).
      if (f.copiloto.activo && !f.equipo && !autoHecho && (!f.ia || !f.ia.vigente) && f.ultimaActividad && Date.now() - f.ultimaActividad > COPILOTO_QUIETO_MS) {
        autoHecho = true; analizar();
      }
    }

    function analizar() {
      if (analizando) return;
      analizando = true;
      var caja = panel.querySelector('.cli-ia');
      if (caja) caja.classList.add('cargando-ia');
      var est = panel.querySelector('.cli-ia-estado');
      if (est) est.textContent = 'Analizando la charla…';
      api('POST', ruta + '/copiloto').then(function (r) {
        analizando = false;
        if (op.alCambiar && r.ia) op.alCambiar({ termometro: r.ia.termometro });
        return cargar();
      }).catch(function (x) {
        analizando = false;
        if (caja) caja.classList.remove('cargando-ia');
        if (est) { est.textContent = x.message; est.className = 'cli-ia-estado nota alerta'; }
      });
    }

    function tarjetaCopiloto(f) {
      var ia = f.ia;
      var est = h('p', { class: 'cli-ia-estado nota' });
      var boton = h('button', { class: 'btn sec chico', text: ia ? 'Actualizar' : 'Analizar ahora', on: { click: analizar } });
      var caja = h('section', { class: 'cli-card cli-ia' }, [
        h('div', { class: 'cli-card-cab' }, [h('h4', { text: 'Copiloto' }), ia && !f.equipo ? pildoraTermo(ia.termometro) : null, h('span', { class: 'espacio' }), f.copiloto.activo && !f.equipo ? boton : null]),
      ]);
      if (f.equipo) {
        caja.appendChild(h('p', { class: 'nota', text: f.equipo.tipo === 'bot'
          ? 'Este número es el ' + f.equipo.nombre + ': no es un cliente y el copiloto no lo analiza.'
          : 'Este número es de ' + f.equipo.nombre + ', del equipo: no es un cliente y el copiloto no lo analiza.' }));
        return caja;
      }
      if (!f.copiloto.activo) {
        caja.appendChild(h('p', { class: 'nota', text: yo.rol === 'superadmin'
          ? 'El copiloto está apagado: falta cargar la clave de Gemini del panel (GEMINI_API_KEY en el .env del servidor).'
          : 'El copiloto todavía no está activado para tu empresa.' }));
        return caja;
      }
      if (!ia) {
        est.textContent = 'Todavía no analicé esta charla.';
        caja.appendChild(est);
        return caja;
      }
      if (!ia.vigente) est.textContent = 'Hay novedades desde el último análisis.';
      caja.appendChild(h('p', { class: 'cli-motivo', text: ia.motivo }));
      caja.appendChild(h('p', { text: ia.resumen }));
      caja.appendChild(h('div', { class: 'cli-paso' }, [h('small', { text: 'Próximo paso sugerido' }), h('b', { text: ia.proximoPaso }),
        h('button', { class: 'btn sec chico', text: 'Agendar este paso', on: { click: function () {
          if (!textoSeguimiento) return;
          textoSeguimiento.value = ia.proximoPaso.slice(0, 300);
          textoSeguimiento.focus();
          if (textoSeguimiento.scrollIntoView) textoSeguimiento.scrollIntoView({ block: 'center', behavior: 'smooth' });
        } } })]));
      if (ia.etapaSugerida) {
        var errSug = h('p', { class: 'error' });
        caja.appendChild(h('div', { class: 'cli-sugerida' }, [
          h('small', { text: 'Etapa que sugiere la IA' }),
          h('b', { text: ETAPAS_NOMBRE[ia.etapaSugerida] || ia.etapaSugerida }),
          ia.etapaMotivo ? h('p', { class: 'nota', text: ia.etapaMotivo }) : null,
          h('div', { class: 'botones' }, [
            h('button', { class: 'btn chico', text: 'Pasar a ' + (ETAPAS_NOMBRE[ia.etapaSugerida] || ia.etapaSugerida), on: { click: function () {
              cambiarEtapa({ empresaId: f.empresaId, tel: f.tel, nombre: f.contacto.nombre || f.detectado.nombre, monto: f.contacto.monto }, ia.etapaSugerida, function (c) {
                if (op.alCambiar) op.alCambiar({ etapa: c.etapa, sugerida: null, monto: c.monto });
                cargar();
              });
            } } }),
            h('button', { class: 'btn sec chico', text: 'No, gracias', on: { click: function () {
              api('POST', ruta + '/sugerencia/descartar').then(function () { if (op.alCambiar) op.alCambiar({ sugerida: null }); cargar(); })
                .catch(function (x) { errSug.textContent = x.message; });
            } } }),
          ]),
          errSug,
        ]));
      }
      caja.appendChild(est);
      caja.appendChild(h('p', { class: 'nota chica', text: 'Analizado ' + (ia.creado ? 'el ' + horaUtc(ia.creado) : '') + '. Es una sugerencia de la IA: revisala antes de actuar.' +
        (yo.rol !== 'agente' ? ' Este mes: ' + f.copiloto.usados + ' de ' + f.copiloto.tope + ' análisis.' : '') }));
      return caja;
    }


    // Seguimientos de este cliente: cargar uno nuevo, marcar hecho, posponer.
    var textoSeguimiento = null; // el campo, para que el copiloto pueda proponer su próximo paso
    function tarjetaSeguimientos(f) {
      var err = h('p', { class: 'error' });
      var txt = h('input', { placeholder: 'Qué hay que hacer (ej: llamarlo por el presupuesto)', maxlength: '300' });
      textoSeguimiento = txt;
      var def = enDias(1);
      var fecha = h('input', { type: 'date', value: def.fecha, 'aria-label': 'Fecha' });
      var horaI = h('input', { type: 'time', value: def.hora, 'aria-label': 'Hora' });
      var asignado = h('select', { 'aria-label': 'Para quién' }, [h('option', { value: '', text: 'Cualquiera del equipo' })]
        .concat((f.asignables || []).map(function (u) { return h('option', { value: u.id, text: u.id === yo.id ? u.nombre + ' (yo)' : u.nombre }); })));
      if ((f.asignables || []).some(function (u) { return u.id === yo.id; })) asignado.value = String(yo.id);
      var rapidos = h('div', { class: 'seg-rapidos' }, [['Mañana', 1], ['En 3 días', 3], ['En una semana', 7]].map(function (x) {
        return h('button', { type: 'button', class: 'btn sec chico', text: x[0], on: { click: function () { fecha.value = enDias(x[1]).fecha; } } });
      }));
      var btn = h('button', { class: 'btn chico', type: 'submit', text: 'Agendar' });
      var form = h('form', { class: 'seg-form', on: { submit: function (e) {
        e.preventDefault(); err.textContent = '';
        if (!txt.value.trim()) { err.textContent = 'Escribí qué hay que hacer'; txt.focus(); return; }
        btn.disabled = true;
        api('POST', ruta + '/seguimientos', { texto: txt.value, fecha: fecha.value, hora: horaI.value, asignado_id: asignado.value ? Number(asignado.value) : null })
          .then(function (r) {
            var prox = r.seguimientos.filter(function (x) { return !x.hecho; })[0] || null;
            if (op.alCambiar) op.alCambiar({ seguimiento: prox });
            refrescarContador();
            return cargar();
          }).catch(function (x) { err.textContent = x.message; btn.disabled = false; });
      } } }, [txt, rapidos, h('div', { class: 'seg-cuando-form' }, [fecha, horaI, asignado]), h('div', { class: 'fila-botones' }, [btn])]);
      var pend = f.seguimientos.filter(function (x) { return !x.hecho; });
      var hechos = f.seguimientos.filter(function (x) { return x.hecho; });
      var listo = function () {
        cargar().then(function (r) {
          if (r && op.alCambiar) op.alCambiar({ seguimiento: r.seguimientos.filter(function (x) { return !x.hecho; })[0] || null });
        });
      };
      var caja = h('section', { class: 'cli-card cli-seg' }, [
        h('div', { class: 'cli-card-cab' }, [h('h4', { text: 'Seguimientos' }), pend.length ? h('span', { class: 'tag', text: String(pend.length) }) : null]),
      ]);
      pend.forEach(function (sg) { caja.appendChild(filaSeguimiento(sg, { listo: listo, err: err })); });
      if (!pend.length) caja.appendChild(h('p', { class: 'nota', text: 'Sin seguimientos pendientes.' }));
      caja.appendChild(form);
      caja.appendChild(err);
      if (hechos.length) {
        var lista = h('div', { hidden: true }, hechos.map(function (sg) { return filaSeguimiento(sg, { listo: listo, err: err }); }));
        caja.appendChild(h('button', { class: 'btn sec chico seg-ver-hechos', text: 'Ver hechos (' + hechos.length + ')', on: { click: function (e) {
          lista.hidden = !lista.hidden; e.target.textContent = lista.hidden ? 'Ver hechos (' + hechos.length + ')' : 'Ocultar hechos';
        } } }));
        caja.appendChild(lista);
      }
      return caja;
    }

    function tarjetaDatos(f) {
      var c = f.contacto, d = f.detectado;
      function campo(etiqueta, nombre, valor, sugerido, tipo) {
        var i = h('input', { type: tipo || 'text', value: valor || '', placeholder: sugerido || '', 'data-campo': nombre });
        return h('label', { class: 'campo' }, [etiqueta, i]);
      }
      var etapa = h('select', { 'data-campo': 'etapa' }, [h('option', { value: '', text: 'Sin etapa' })]
        .concat(f.etapas.map(function (k) { return h('option', { value: k, text: ETAPAS_NOMBRE[k] || k }); })));
      etapa.value = c.etapa || '';
      var monto = h('input', { inputmode: 'decimal', value: c.monto != null ? String(c.monto) : '', placeholder: 'Ej: 150.000' });
      var motivo = h('select', {}, [h('option', { value: '', text: 'Elegí el motivo' })]
        .concat((f.motivos || Object.keys(MOTIVOS_NOMBRE)).map(function (k) { return h('option', { value: k, text: MOTIVOS_NOMBRE[k] || k }); })));
      motivo.value = c.motivoPerdida || '';
      var motivoNota = h('input', { value: c.motivoNota || '', placeholder: 'En una línea, qué pasó', maxlength: '200' });
      var filaMotivo = h('label', { class: 'campo' }, ['¿Por qué se perdió?', motivo]);
      var filaNota = h('label', { class: 'campo' }, ['¿Qué pasó?', motivoNota]);
      function verMotivo() { filaMotivo.hidden = etapa.value !== 'perdido'; filaNota.hidden = etapa.value !== 'perdido' || motivo.value !== 'otro'; }
      etapa.addEventListener('change', verMotivo); motivo.addEventListener('change', verMotivo); verMotivo();
      var etiquetas = h('input', { value: (c.etiquetas || []).join(', '), placeholder: 'notebook, empresa, urgente' });
      var msj = h('p', { class: 'nota' });
      var guardar = h('button', { class: 'btn chico', text: 'Guardar' });
      var form = h('form', { class: 'cli-card cli-datos', on: { submit: function (e) {
        e.preventDefault();
        var cuerpo = { etapa: etapa.value || null, etiquetas: etiquetas.value, monto: monto.value.trim() || null };
        if (etapa.value === 'perdido') { cuerpo.motivo_perdida = motivo.value || null; cuerpo.motivo_nota = motivoNota.value.trim() || null; }
        Array.prototype.forEach.call(form.querySelectorAll('input[data-campo]'), function (i) { cuerpo[i.getAttribute('data-campo')] = i.value; });
        guardar.disabled = true; msj.className = 'nota'; msj.textContent = 'Guardando…';
        api('PATCH', ruta, cuerpo).then(function (r) {
          msj.className = 'nota bien'; msj.textContent = 'Guardado.';
          if (op.alCambiar) op.alCambiar({ nombre: r.contacto.nombre || d.nombre || '', etapa: r.contacto.etapa, etiquetas: r.contacto.etiquetas, monto: r.contacto.monto });
          monto.value = r.contacto.monto != null ? String(r.contacto.monto) : '';
          var t = panel.querySelector('.quien b'); if (t) t.textContent = r.contacto.nombre || d.nombre || ('+' + (f.numero || f.tel));
          etiquetas.value = r.contacto.etiquetas.join(', ');
        }).catch(function (x) { msj.className = 'nota alerta'; msj.textContent = x.message; })
          .finally(function () { guardar.disabled = false; });
      } } }, [
        h('div', { class: 'cli-card-cab' }, [h('h4', { text: 'Datos' })]),
        campo('Nombre', 'nombre', c.nombre, d.nombre),
        h('label', { class: 'campo' }, ['Etapa', etapa]),
        filaMotivo, filaNota,
        h('label', { class: 'campo' }, ['Monto del negocio en pesos (opcional)', monto]),
        h('label', { class: 'campo' }, ['Etiquetas (separadas por coma)', etiquetas]),
        campo('Correo', 'email', c.email, d.email, 'email'),
        campo('Empresa o institución', 'organizacion', c.organizacion, d.organizacion),
        campo('Localidad', 'localidad', c.localidad, d.localidad),
        h('div', { class: 'fila-botones' }, [guardar]),
        msj,
        c.actualizadoPor ? h('p', { class: 'nota chica', text: 'Última edición: ' + c.actualizadoPor + ', ' + horaUtc(c.actualizado) + '.' }) : null,
      ]);
      if (!c.nombre && d.nombre) form.appendChild(h('p', { class: 'nota chica', text: 'Lo gris es lo que dejó la persona en la charla: si está bien, copialo y guardá.' }));
      return form;
    }

    function tarjetaNotas(f) {
      var txt = h('textarea', { placeholder: 'Nota interna (no la ve el cliente)…', rows: '3' });
      var err = h('p', { class: 'error' });
      var btn = h('button', { class: 'btn chico', text: 'Agregar nota', on: { click: function () {
        var t = txt.value.trim(); if (!t) return;
        btn.disabled = true; err.textContent = '';
        api('POST', ruta + '/notas', { texto: t }).then(function () { return cargar(); })
          .catch(function (x) { err.textContent = x.message; btn.disabled = false; });
      } } });
      var notas = f.linea.filter(function (i) { return i.tipo === 'nota'; }).reverse();
      var esAdmin = yo.rol === 'superadmin' || yo.rol === 'admin';
      return h('section', { class: 'cli-card' }, [
        h('div', { class: 'cli-card-cab' }, [h('h4', { text: 'Notas del equipo' })]),
        txt, h('div', { class: 'fila-botones' }, [btn]), err,
        h('div', {}, notas.map(function (n) {
          return h('div', { class: 'cli-nota' }, [
            h('p', { text: n.texto }),
            h('small', { class: 'nota', text: (n.por || 'Alguien del equipo') + ' · ' + fechaCorta(new Date(n.ts).toISOString()) }),
            (esAdmin || n.usuarioId === yo.id) ? h('button', { class: 'btn sec chico borrar', text: 'Borrar', on: { click: function () {
              if (!window.confirm('¿Borrar esta nota?')) return;
              api('DELETE', ruta + '/notas/' + n.id).then(cargar).catch(function (x) { err.textContent = x.message; });
            } } }) : null,
          ]);
        })),
      ]);
    }

    function tarjetaLinea(f) {
      var caja = h('div', { class: 'cli-linea' });
      var dia = '';
      var items = f.linea;
      if (!items.length) caja.appendChild(h('div', { class: 'vacio', text: 'Sin movimientos todavía.' }));
      items.forEach(function (i) {
        var d = i.ts ? new Date(i.ts).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' }) : 'Sin fecha';
        if (d !== dia) { dia = d; caja.appendChild(h('div', { class: 'cli-dia', text: d })); }
        var hm = i.ts ? new Date(i.ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : '';
        if (i.tipo === 'wa') {
          caja.appendChild(h('div', { class: 'msg' + (i.deMi ? ' mio' : '') }, [i.texto, h('small', { text: 'WhatsApp · ' + (i.deMi ? i.bot + ' o el equipo' : 'cliente') + ' · ' + hm })]));
        } else if (i.tipo === 'web') {
          var det = h('details', { class: 'cli-ev web' }, [h('summary', { text: 'Charla en la página web con ' + i.bot + ' · ' + i.mensajes.length + ' mensajes · ' + hm })]);
          i.mensajes.forEach(function (m) { det.appendChild(h('div', { class: 'msg' + (m.deMi ? ' mio' : '') }, [m.texto])); });
          caja.appendChild(det);
        } else if (i.tipo === 'gestion') {
          caja.appendChild(h('div', { class: 'cli-ev gestion-ev' }, [
            h('div', { class: 'g-cab' }, [h('b', { text: 'Gestión ' + i.numero }), h('span', { class: 'tag', text: nombreArea(i.area) }), h('small', { class: 'nota', text: i.bot + ' · ' + hm })]),
            i.resumen ? h('p', { text: i.resumen }) : null,
            h('div', { class: 'g-acc' }, [selectorEstado({ numero: i.numero, estado: i.estado })]),
          ]));
        } else if (i.tipo === 'nota') {
          caja.appendChild(h('div', { class: 'cli-ev nota-ev' }, [h('small', { text: 'Nota de ' + (i.por || 'el equipo') + ' · ' + hm }), h('p', { text: i.texto })]));
        }
      });
      var sec = h('section', { class: 'cli-card' }, [h('div', { class: 'cli-card-cab' }, [h('h4', { text: 'Historia' }), h('small', { class: 'nota', text: 'Lo más nuevo abajo' })]), caja]);
      setTimeout(function () { caja.scrollTop = caja.scrollHeight; }, 0);
      return sec;
    }

    cargar();
  }

  // ---------- Semana: resumen de lunes a domingo para el dueño ----------
  // Cuántos escribieron, quiénes dejaron sus datos, de qué preguntaron (temas armados con IA) y las gestiones.
  function semana(main) {
    try { semanaEmpresa = semanaEmpresa || Number(localStorage.getItem('semana-empresa')) || null; } catch (e) { /* sin localStorage */ }
    var cont = h('div', { class: 'admin semana' });
    main.appendChild(cont);
    var selEmpresa = h('select', { 'aria-label': 'Empresa', hidden: true });
    var selSemana = h('select', { 'aria-label': 'Semana' });
    var copiar = h('button', { class: 'btn sec', text: 'Copiar texto', hidden: true });
    var rehacer = h('button', { class: 'btn sec', text: 'Rehacer', hidden: true, title: 'Vuelve a leer la semana y a armar los temas' });
    var imprimir = h('button', { class: 'btn sec', text: 'Imprimir o guardar PDF', on: { click: function () { window.print(); } } });
    var titulo = h('h2', { text: 'Resumen semanal' });
    cont.appendChild(h('div', { class: 'res-cab' }, [titulo, h('div', { class: 'res-acc' }, [selEmpresa, selSemana, copiar, rehacer, imprimir])]));
    var cuerpo = h('div', {}, [h('p', { class: 'cargando', text: 'Armando el resumen de la semana…' })]);
    cont.appendChild(cuerpo);
    var datos = null;

    selEmpresa.addEventListener('change', function () {
      semanaEmpresa = Number(selEmpresa.value) || null;
      try { localStorage.setItem('semana-empresa', String(semanaEmpresa || '')); } catch (e) { /* nada */ }
      semanaElegida = null; cargar();
    });
    selSemana.addEventListener('change', function () { semanaElegida = selSemana.value; cargar(); });
    copiar.addEventListener('click', function () {
      if (!datos || !datos.resumen) return;
      var t = datos.resumen.texto;
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () {
        copiar.textContent = 'Copiado'; setTimeout(function () { copiar.textContent = 'Copiar texto'; }, 2000);
      }).catch(function () { window.prompt('Copiá el texto:', t); });
    });
    rehacer.addEventListener('click', function () {
      if (!datos || !window.confirm('¿Rehacer el resumen de esta semana? Vuelve a leer las charlas y a armar los temas.')) return;
      rehacer.disabled = true;
      api('POST', '/api/semanal/rehacer', { empresa: datos.empresaId, semana: datos.semana })
        .then(function () { cargar(); }).catch(function (x) { window.alert(x.message); }).finally(function () { rehacer.disabled = false; });
    });

    function nombreSemana(lunes) {
      var d = new Date(lunes + 'T12:00:00Z'), dom = new Date(d.getTime() + 6 * 86400000);
      var f = function (x) { return x.toLocaleDateString('es-AR', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };
      return 'Del ' + f(d) + ' al ' + f(dom);
    }

    function cargar() {
      selSemana.disabled = true;
      var q = [];
      if (semanaEmpresa) q.push('empresa=' + semanaEmpresa);
      if (semanaElegida) q.push('semana=' + encodeURIComponent(semanaElegida));
      api('GET', '/api/semanal' + (q.length ? '?' + q.join('&') : '')).then(function (r) {
        datos = r;
        semanaEmpresa = r.empresaId;
        selEmpresa.textContent = '';
        r.empresas.forEach(function (e) { selEmpresa.appendChild(h('option', { value: e.id, text: e.nombre })); });
        selEmpresa.value = String(r.empresaId || '');
        selEmpresa.hidden = r.empresas.length < 2;
        selSemana.textContent = '';
        r.semanas.forEach(function (s) { selSemana.appendChild(h('option', { value: s, text: nombreSemana(s) })); });
        selSemana.value = r.semana;
        copiar.hidden = !r.resumen;
        rehacer.hidden = !r.rehacer;
        dibujar();
      }).catch(function (x) {
        if (x.datos && x.datos.error && /empresa/.test(x.datos.error) && semanaEmpresa) { semanaEmpresa = null; return cargar(); }
        cuerpo.textContent = ''; cuerpo.appendChild(h('div', { class: 'vacio', text: x.message }));
      }).finally(function () { selSemana.disabled = false; });
    }

    function dibujar() {
      cuerpo.textContent = '';
      var r = datos.resumen;
      var empresa = (datos.empresas.find(function (e) { return e.id === datos.empresaId; }) || {}).nombre || '';
      titulo.textContent = 'Resumen semanal' + (empresa && datos.empresas.length > 1 ? ' · ' + empresa : '');
      if (!datos.empresas.length) { cuerpo.appendChild(h('div', { class: 'vacio', text: 'Tu empresa todavía no tiene bots.' })); return; }
      if (!r) { cuerpo.appendChild(h('div', { class: 'vacio', text: 'No hay resumen guardado de esa semana.' })); return; }
      var pl = function (n, uno, varios) { return n + ' ' + (n === 1 ? uno : varios); };
      cuerpo.appendChild(h('p', { class: 'sem-frase', text: !r.total ? nombreSemana(r.lunes) + ', nadie le escribió al bot.'
        : nombreSemana(r.lunes) + ', ' + (r.total === 1 ? 'le escribió 1 persona' : 'le escribieron ' + r.total + ' personas') + ' al bot.' }));
      cuerpo.appendChild(h('div', { class: 'kpis' }, [
        kpiS('Personas', r.total, 'sin contar al equipo'),
        kpiS('Por WhatsApp', r.whatsapp), kpiS('Por la web', r.web),
        kpiS('Dejaron sus datos', r.conDatos.length, r.conDatos.length ? 'en el chat de la web' : ''),
        kpiS('Gestiones nuevas', r.gestionesNuevas.length),
        kpiS('Sin resolver', r.gestionesAbiertas.length, r.gestionesAbiertas.length ? 'para atender' : 'al día', r.gestionesAbiertas.length ? 'alerta' : 'bien'),
      ]));

      var temas = h('section', { class: 'sem-caja' }, [h('h3', { text: 'Qué preguntaron' })]);
      if (r.temas && r.temas.length) {
        temas.appendChild(h('ul', { class: 'sem-temas' }, r.temas.map(function (t) {
          return h('li', {}, [h('span', { text: t.tema }), t.personas ? h('b', { text: pl(t.personas, 'persona', 'personas') }) : null]);
        })));
      } else {
        temas.appendChild(h('p', { class: 'nota', text: r.ia === 'sin-consultas' ? 'No hubo consultas esta semana (solo saludos o nada).'
          : r.ia === 'sin-clave' ? 'Los temas se arman con IA y el panel todavía no tiene la clave de Gemini.'
          : 'No pude armar los temas esta vez.' }));
      }
      if (r.destacado) temas.appendChild(h('p', { class: 'nota alerta sem-destacado', text: 'Para mirar: ' + r.destacado }));
      cuerpo.appendChild(temas);

      if (r.conDatos.length) {
        cuerpo.appendChild(h('section', { class: 'sem-caja' }, [h('h3', { text: 'Dejaron sus datos' }), h('ul', { class: 'sem-lista' }, r.conDatos.map(function (c) {
          var extra = [c.empresa, c.localidad].filter(Boolean).join(', ');
          return h('li', { text: (c.nombre || 'Sin nombre') + (extra ? ' · ' + extra : '') });
        })), h('p', { class: 'nota chica', text: 'Los datos completos están en Chat web.' })]));
      }

      var gest = h('section', { class: 'sem-caja' }, [h('h3', { text: 'Gestiones sin resolver' })]);
      if (r.gestionesAbiertas.length) {
        gest.appendChild(h('ul', { class: 'sem-lista' }, r.gestionesAbiertas.slice(0, 20).map(function (g) {
          return h('li', {}, [h('b', { text: g.numero }), ' · ' + (g.area || 'general') + (g.nombre ? ' · ' + g.nombre : '') + (g.estado === 'en_curso' ? ' · en curso' : '')]);
        })));
        gest.appendChild(h('button', { class: 'btn sec', text: 'Ver en Gestiones', on: { click: function () { vista = 'gestiones'; pintar(); } } }));
      } else gest.appendChild(h('p', { class: 'nota bien', text: 'No queda ninguna gestión sin resolver.' }));
      cuerpo.appendChild(gest);

      var pie = 'Sin contar los números del equipo ni las pruebas.';
      if (r.creado) pie += ' Armado el ' + new Date(r.creado.replace(' ', 'T') + 'Z').toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + '.';
      if (r.errores && r.errores.length) pie += ' No pude leer: ' + r.errores.join(', ') + '.';
      cuerpo.appendChild(h('p', { class: 'nota chica', text: pie }));
    }

    function kpiS(titulo, valor, nota, tono) {
      return h('div', { class: 'kpi' }, [h('small', { text: titulo }), h('b', { text: String(valor) }), nota ? h('span', { class: 'nota ' + (tono || ''), text: nota }) : null]);
    }
    cargar();
  }

  // ---------- Informe del mes (dashboard para el cliente) ----------
  // Lo que pasó con los bots de la empresa en un mes cerrado, con su marca, listo para imprimir o guardar en PDF.
  var NOMBRES_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var ETAPA_TXT = { consulta: 'Consulta', presupuesto: 'Presupuesto', negociacion: 'Negociación' };
  function nombreMes(m) { return NOMBRES_MES[Number(m.slice(5, 7)) - 1] + ' de ' + m.slice(0, 4); }
  function duracionTxt(seg) {
    if (seg == null) return '—';
    if (seg < 60) return seg + ' s';
    if (seg < 3600) return Math.round(seg / 60) + ' min';
    var hs = seg / 3600;
    return String(hs < 10 ? Math.round(hs * 10) / 10 : Math.round(hs)).replace('.', ',') + ' h';
  }
  function pesosTxt(n) { return '$' + Math.round(n || 0).toLocaleString('es-AR'); }
  // ---------- Gasto de IA (solo el administrador general) ----------
  // Cuánto Gemini gasta cada bot en el mes, contra su tope y contra lo que paga el cliente.
  var gastoMes = null;
  function usd(v, dec) {
    if (v == null) return '—';
    var d = dec != null ? dec : (v > 0 && v < 0.1 ? 4 : 2);
    return 'USD ' + Number(v).toLocaleString('es-AR', { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d });
  }
  function milesTxt(n) {
    if (n >= 1e6) return (Math.round(n / 1e5) / 10).toLocaleString('es-AR') + ' M';
    if (n >= 1e4) return Math.round(n / 1e3).toLocaleString('es-AR') + ' mil';
    return Number(n || 0).toLocaleString('es-AR');
  }
  function gastoIa(main) {
    var cont = h('div', { class: 'admin gasto' });
    main.appendChild(cont);
    var selMes = h('select', { 'aria-label': 'Mes' });
    var actualizar = h('button', { class: 'btn sec', text: 'Actualizar ahora', title: 'Lee ya las ejecuciones nuevas de n8n (solo, se lee cada 15 minutos)' });
    var verAjustes = h('button', { class: 'btn sec', text: 'Ajustes' });
    cont.appendChild(h('div', { class: 'res-cab' }, [h('h2', { text: 'Gasto de IA' }), h('div', { class: 'res-acc' }, [selMes, actualizar, verAjustes])]));
    var cuerpo = h('div', {}, [h('p', { class: 'cargando', text: 'Sumando lo que gastó cada bot…' })]);
    var ajustes = h('div', { class: 'gasto-ajustes', hidden: true });
    cont.appendChild(cuerpo);
    cont.appendChild(ajustes);
    var datos = null;

    selMes.addEventListener('change', function () { gastoMes = selMes.value; cargar(); });
    verAjustes.addEventListener('click', function () {
      ajustes.hidden = !ajustes.hidden;
      verAjustes.textContent = ajustes.hidden ? 'Ajustes' : 'Cerrar ajustes';
      if (!ajustes.hidden) { dibujarAjustes(); ajustes.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    });
    actualizar.addEventListener('click', function () {
      actualizar.disabled = true; actualizar.textContent = 'Leyendo n8n…';
      api('POST', '/api/gasto/actualizar').then(function () { return cargar(); })
        .catch(function (x) { window.alert(x.message); })
        .finally(function () { actualizar.disabled = false; actualizar.textContent = 'Actualizar ahora'; });
    });

    function cargar() {
      selMes.disabled = true;
      return api('GET', '/api/gasto' + (gastoMes ? '?mes=' + encodeURIComponent(gastoMes) : '')).then(function (r) {
        datos = r; gastoMes = r.mes;
        selMes.textContent = '';
        r.meses.forEach(function (m) { selMes.appendChild(h('option', { value: m, text: nombreMes(m).replace(/^./, function (c) { return c.toUpperCase(); }) })); });
        selMes.value = r.mes;
        dibujar();
        if (!ajustes.hidden) dibujarAjustes();
      }).catch(function (x) { cuerpo.textContent = ''; cuerpo.appendChild(h('div', { class: 'vacio', text: x.message })); })
        .finally(function () { selMes.disabled = false; });
    }

    var ESTADO = {
      pasado: { txt: 'Pasó el tope', clase: 'mal' }, rumbo: { txt: 'Va a pasar el tope', clase: 'alerta' },
      cerca: { txt: 'Cerca del tope', clase: 'alerta' }, ok: { txt: 'Dentro del tope', clase: 'bien' },
    };
    function kpiG(titulo, valor, nota, tono) {
      return h('div', { class: 'kpi' }, [h('small', { text: titulo }), h('b', { text: valor }), nota ? h('span', { class: 'nota ' + (tono || ''), text: nota }) : null]);
    }
    function barraTope(b) {
      if (!b.paga || b.tope == null || !b.tope) return null;
      var max = Math.max(b.tope, b.proyeccionGasto || 0, b.gasto) * 1.05;
      var pista = h('div', { class: 'gasto-pista', title: 'Gastado ' + usd(b.gasto) + ' · proyección ' + usd(b.proyeccionGasto) + ' · tope ' + usd(b.tope) });
      var proy = h('i', { class: 'proy' }), real = h('i', { class: 'real ' + (ESTADO[b.estado] || {}).clase }), tope = h('em');
      proy.style.width = Math.min(100, (b.proyeccionGasto / max) * 100) + '%';
      real.style.width = Math.max(1, Math.min(100, (b.gasto / max) * 100)) + '%';
      tope.style.left = Math.min(100, (b.tope / max) * 100) + '%';
      pista.appendChild(proy); pista.appendChild(real); pista.appendChild(tope);
      return h('div', { class: 'gasto-barra' }, [pista, h('div', { class: 'gasto-leyenda' }, [
        h('span', {}, [h('i', { class: 'real ' + (ESTADO[b.estado] || {}).clase }), 'Gastado']),
        datos.actual ? h('span', {}, [h('i', { class: 'proy' }), 'A este ritmo']) : null,
        h('span', {}, [h('i', { class: 'tope' }), 'Tope ' + usd(b.tope, 2)]),
      ])]);
    }
    function detalle(b) {
      var d = h('details', { class: 'gasto-det' }, [h('summary', { text: 'Ver detalle por modelo y por día' })]);
      d.appendChild(h('table', {}, [
        h('tr', {}, ['Modelo', 'Llamadas', 'Entrada', 'Salida', 'Costo'].map(function (t) { return h('th', { text: t }); })),
      ].concat(b.porModelo.map(function (m) {
        return h('tr', {}, [h('td', { text: m.modelo }), h('td', { text: String(m.llamadas) }), h('td', { text: milesTxt(m.entrada) }), h('td', { text: milesTxt(m.salida) }),
          h('td', { text: m.sinPrecio ? 'sin precio' : usd(m.costo) })]);
      }))));
      if (b.porDia.length) {
        var max = Math.max.apply(null, b.porDia.map(function (x) { return x.costo; }).concat([0.0001]));
        d.appendChild(h('div', { class: 'inf-barras' }, b.porDia.map(function (x) {
          var i = h('i'); i.style.width = Math.max(2, Math.round((x.costo / max) * 100)) + '%';
          return h('div', { class: 'inf-barra' }, [h('span', { class: 'et', text: x.dia.slice(8, 10) + '/' + x.dia.slice(5, 7) }), h('span', { class: 'pista' }, [i]), h('b', { text: usd(x.costo) })]);
        })));
      }
      return d;
    }
    function tarjeta(b, esPanel) {
      var est = ESTADO[b.estado] || ESTADO.ok;
      var caja = h('section', { class: 'sem-caja gasto-bot ' + b.estado }, [
        h('div', { class: 'gasto-tit' }, [
          h('h3', { text: b.nombre + (b.empresa ? ' · ' + b.empresa : '') }),
          h('span', { class: 'tag', text: b.paga ? 'Clave paga' : 'Clave gratis' }),
          b.paga && b.tope != null && !esPanel ? h('span', { class: 'tag ' + est.clase, text: est.txt }) : null,
        ]),
      ]);
      var proyNota = !datos.actual ? 'mes cerrado' : b.proyeccionPoca ? 'poco dato todavía' : 'a fin de ' + NOMBRES_MES[Number(datos.mes.slice(5, 7)) - 1];
      caja.appendChild(h('div', { class: 'kpis' }, [
        b.paga ? kpiG('Gastado', usd(b.gasto), b.llamadas ? '' : 'sin llamadas este mes') : kpiG('Gastado', 'USD 0', 'con clave paga serían ' + usd(b.equivalente), 'bien'),
        kpiG(datos.actual ? 'Proyección' : 'Total del mes', usd(b.paga ? b.proyeccionGasto : b.proyeccion), b.paga ? proyNota : 'si fuera paga'),
        esPanel ? kpiG('Llamadas a la IA', String(b.llamadas), 'copiloto, resumen semanal e informe')
          : kpiG('Tope', b.tope == null ? 'Sin tope' : usd(b.tope, 2), b.paga ? (b.tope != null ? Math.round((b.gasto / (b.tope || 1)) * 100) + '% usado' : '') : 'no aplica con clave gratis'),
        esPanel ? kpiG('Promedio', b.porLlamada == null ? '—' : usd(b.porLlamada, 4), 'por llamada')
          : kpiG('Llamadas a la IA', String(b.llamadas), b.porLlamada == null ? '' : usd(b.porLlamada, 4) + ' cada una'),
      ]));
      var barra = esPanel ? null : barraTope(b);
      if (barra) caja.appendChild(barra);
      if (b.cobro && b.paga) {
        var pct = b.parteDelCobro;
        caja.appendChild(h('p', { class: 'nota ' + (pct >= 50 ? 'mal' : pct >= 30 ? 'alerta' : 'bien'),
          text: 'El cliente paga ' + usd(b.cobro, 2) + ' por mes: la IA ' + (datos.actual ? 'se va a comer' : 'se comió') + ' el ' + pct + '% de eso.' }));
      }
      if (b.llamadas) {
        caja.appendChild(h('p', { class: 'nota chica', text: milesTxt(b.entrada) + ' tokens de entrada y ' + milesTxt(b.salida) + ' de salida' + (b.estimadoPct ? ' · ' + b.estimadoPct + '% estimados por n8n' : '') + '.' }));
        caja.appendChild(detalle(b));
      }
      return caja;
    }

    function dibujar() {
      cuerpo.textContent = '';
      var r = datos, nm = NOMBRES_MES[Number(r.mes.slice(5, 7)) - 1];
      var ahorro = r.total.equivalente - r.total.gasto;
      cuerpo.appendChild(h('p', { class: 'sem-frase', text: (r.actual ? 'En ' + nm + ' la IA lleva ' + usd(r.total.gasto, 2) + '; a este ritmo cierra el mes en ' + usd(r.total.proyeccion, 2) + '.'
        : 'En ' + nm + ' la IA costó ' + usd(r.total.gasto, 2) + '.') + (ahorro > 0.005 ? ' Las claves gratis te ahorran ' + usd(ahorro, 2) + '.' : '') }));
      var leido = r.flujos.map(function (f) { return f.leido; }).filter(Boolean).sort().pop();
      cuerpo.appendChild(h('div', { class: 'kpis' }, [
        kpiG('Gastado', usd(r.total.gasto, 2), r.actual ? 'en ' + r.diasPasados + ' de ' + r.diasMes + ' días' : ''),
        kpiG(r.actual ? 'Proyección del mes' : 'Total', usd(r.total.proyeccion, 2), 'todos los bots y el panel'),
        kpiG('Bots pasados de tope', String(r.total.pasados), r.total.pasados ? 'mirá abajo' : 'ninguno', r.total.pasados ? 'mal' : 'bien'),
        kpiG('Última lectura de n8n', leido ? horaUtc(leido) : '—', r.n8n ? 'se lee cada 15 minutos' : 'falta N8N_API_KEY', r.n8n ? '' : 'alerta'),
      ]));
      if (r.ultima && r.ultima.rec && r.ultima.rec.errores && r.ultima.rec.errores.length) {
        cuerpo.appendChild(h('div', { class: 'aviso', text: 'No pude leer ' + r.ultima.rec.errores.length + ' workflow(s) de n8n en la última vuelta: ' + r.ultima.rec.errores.map(function (e) { return e.error; }).join('; ') }));
      }
      if (r.sinPrecio.length) {
        cuerpo.appendChild(h('div', { class: 'aviso', text: 'Hay llamadas a modelos sin precio cargado (no suman plata): ' + r.sinPrecio.join(', ') + '. Cargalos en Ajustes → Precios.' }));
      }
      r.bots.forEach(function (b) { cuerpo.appendChild(tarjeta(b, false)); });
      if (r.panel.llamadas || r.panel.paga === false) cuerpo.appendChild(tarjeta(r.panel, true));
      if (r.borrados) cuerpo.appendChild(tarjeta(r.borrados, true));
      var fuente = h('a', { href: r.fuente.url, target: '_blank', rel: 'noopener', text: 'la página de precios de Google' });
      cuerpo.appendChild(h('p', { class: 'nota chica gasto-pie' }, [
        'Los tokens salen de las ejecuciones de n8n. Como Gemini no le pasa el uso real a n8n, la mayoría son una estimación de n8n (cuenta caracteres): puede diferir un poco de la factura, y no incluye los tokens de "pensamiento". El número exacto está en Google AI Studio. Precios en dólares por millón de tokens, de ',
        fuente, ' (leída el ' + r.fuente.leido.split('-').reverse().join('/') + '); se cambian en Ajustes.',
      ]));
    }

    // ----- Ajustes -----
    function guardarAj(cuerpoPedido, boton, msg) {
      boton.disabled = true;
      return api('PUT', '/api/gasto/ajustes', cuerpoPedido).then(function () { msg.className = 'nota bien'; msg.textContent = 'Guardado.'; return cargar(); })
        .catch(function (x) { msg.className = 'nota mal'; msg.textContent = x.message; })
        .finally(function () { boton.disabled = false; });
    }
    function dibujarAjustes() {
      if (!datos) return;
      ajustes.textContent = '';
      var r = datos;

      // Topes y claves
      ajustes.appendChild(h('h2', { text: 'Topes y claves' }));
      ajustes.appendChild(h('p', { class: 'nota', text: 'Tope: cuánto querés que gaste cada bot por mes como máximo (vacío = sin tope). Si lo pasa, o va camino a pasarlo, te aviso una vez por mes. Paga el cliente: lo que te paga por mes, para ver qué parte se come la IA.' }));
      var filas = [];
      var tabla = h('table', {}, [h('tr', {}, ['Bot', 'Clave de Gemini', 'Tope (USD)', 'Paga el cliente (USD)'].map(function (t) { return h('th', { text: t }); }))]);
      r.bots.forEach(function (b) {
        var aj = r.ajustes.bots[b.id] || {};
        var clave = h('select', {}, [h('option', { value: 'paga', text: 'Paga' }), h('option', { value: 'gratis', text: 'Gratis' })]);
        clave.value = aj.paga === false ? 'gratis' : 'paga';
        var tope = h('input', { type: 'number', min: '0', step: '0.5', value: aj.tope == null ? '' : String(aj.tope), placeholder: 'sin tope' });
        var cobro = h('input', { type: 'number', min: '0', step: '1', value: aj.cobro == null ? '' : String(aj.cobro), placeholder: '—' });
        filas.push({ id: b.id, clave: clave, tope: tope, cobro: cobro });
        tabla.appendChild(h('tr', {}, [h('td', { text: b.nombre + ' · ' + b.empresa }), h('td', {}, [clave]), h('td', {}, [tope]), h('td', {}, [cobro])]));
      });
      var clavePanel = h('select', {}, [h('option', { value: 'paga', text: 'Paga' }), h('option', { value: 'gratis', text: 'Gratis' })]);
      clavePanel.value = r.ajustes.panel.paga === false ? 'gratis' : 'paga';
      tabla.appendChild(h('tr', {}, [h('td', { text: 'Panel (copiloto, resúmenes)' }), h('td', {}, [clavePanel]), h('td', { text: '—' }), h('td', { text: '—' })]));
      ajustes.appendChild(tabla);
      var msg1 = h('span', { class: 'nota' });
      var g1 = h('button', { class: 'btn', text: 'Guardar topes' });
      g1.addEventListener('click', function () {
        var bots = {};
        filas.forEach(function (f) { bots[f.id] = { paga: f.clave.value === 'paga', tope: f.tope.value === '' ? null : Number(f.tope.value), cobro: f.cobro.value === '' ? null : Number(f.cobro.value) }; });
        guardarAj({ bots: bots, panel: { paga: clavePanel.value === 'paga' } }, g1, msg1);
      });
      ajustes.appendChild(h('div', { class: 'res-acc gasto-acc' }, [g1, msg1]));

      // Aviso
      ajustes.appendChild(h('h2', { text: 'Aviso cuando un bot pasa su tope' }));
      var av = r.ajustes.aviso;
      var activo = h('input', { type: 'checkbox' }); activo.checked = av.activo !== false;
      var numero = h('input', { type: 'tel', value: av.numero || '', placeholder: 'Ej. 5491112345678' });
      var botAv = h('select', {}, [h('option', { value: '', text: 'Elegí el bot que lo manda' })].concat(r.bots.map(function (b) { return h('option', { value: String(b.id), text: b.nombre }); })));
      botAv.value = av.botId ? String(av.botId) : '';
      ajustes.appendChild(h('p', { class: 'nota', text: 'Sale por WhatsApp desde el número del bot elegido y, además, como aviso en los aparatos donde activaste los avisos del panel.' }));
      ajustes.appendChild(h('div', { class: 'form' }, [
        h('label', { class: 'gasto-check' }, [activo, ' Mandar el aviso por WhatsApp']),
        h('div', {}, [h('label', { text: 'Número' }), numero]),
        h('div', {}, [h('label', { text: 'Bot que lo manda' }), botAv]),
      ]));
      var msg2 = h('span', { class: 'nota' });
      var g2 = h('button', { class: 'btn', text: 'Guardar aviso' });
      var p2 = h('button', { class: 'btn sec', text: 'Probar aviso' });
      g2.addEventListener('click', function () { guardarAj({ aviso: { activo: activo.checked, numero: numero.value, botId: botAv.value ? Number(botAv.value) : null } }, g2, msg2); });
      p2.addEventListener('click', function () {
        p2.disabled = true;
        api('POST', '/api/gasto/aviso/probar').then(function (x) { msg2.className = 'nota bien'; msg2.textContent = 'Salió por ' + x.canales.join(' y ') + '.'; })
          .catch(function (x) { msg2.className = 'nota mal'; msg2.textContent = x.message; }).finally(function () { p2.disabled = false; });
      });
      ajustes.appendChild(h('div', { class: 'res-acc gasto-acc' }, [g2, p2, msg2]));

      // Workflows
      ajustes.appendChild(h('h2', { text: 'Workflows de n8n de cada bot' }));
      ajustes.appendChild(h('p', { class: 'nota', text: 'Se suma lo que gastan estos workflows. El del bot va solo; sumale los otros que usa (por ejemplo, el del chat de la web).' }));
      var tf = h('table', {}, [h('tr', {}, ['Workflow', 'Bot', 'Leído', ''].map(function (t) { return h('th', { text: t }); }))]);
      r.flujos.forEach(function (f) {
        var sacar = f.propio ? h('span', { class: 'nota chica', text: 'el del bot' }) : h('button', { class: 'btn sec', text: 'Sacar' });
        if (!f.propio) sacar.addEventListener('click', function () {
          if (!window.confirm('¿Dejar de sumar este workflow a ' + f.bot + '? Lo ya sumado queda.')) return;
          api('DELETE', '/api/gasto/flujos/' + encodeURIComponent(f.workflowId)).then(cargar).catch(function (x) { window.alert(x.message); });
        });
        tf.appendChild(h('tr', {}, [h('td', { text: (f.nombre || f.workflowId) + (f.nombre ? ' (' + f.workflowId + ')' : '') }), h('td', { text: f.bot }), h('td', { text: f.leido ? horaUtc(f.leido) : 'todavía no' }), h('td', {}, [sacar])]));
      });
      ajustes.appendChild(tf);
      var selWf = h('select', {}, [h('option', { value: '', text: 'Cargando workflows de n8n…' })]);
      var selBot = h('select', {}, r.bots.map(function (b) { return h('option', { value: String(b.id), text: b.nombre }); }));
      var sumar = h('button', { class: 'btn', text: 'Sumar' });
      var msg3 = h('span', { class: 'nota' });
      ajustes.appendChild(h('div', { class: 'form' }, [h('div', {}, [h('label', { text: 'Workflow' }), selWf]), h('div', {}, [h('label', { text: 'Bot' }), selBot]), sumar]));
      ajustes.appendChild(msg3);
      api('GET', '/api/gasto/workflows').then(function (x) {
        var usados = {}; r.flujos.forEach(function (f) { usados[f.workflowId] = true; });
        selWf.textContent = '';
        selWf.appendChild(h('option', { value: '', text: 'Elegí un workflow' }));
        x.workflows.filter(function (w) { return !usados[w.id]; }).forEach(function (w) { selWf.appendChild(h('option', { value: w.id, text: w.nombre + (w.activo ? '' : ' (apagado)') })); });
      }).catch(function (x) { selWf.textContent = ''; selWf.appendChild(h('option', { value: '', text: 'No pude leer n8n' })); msg3.className = 'nota mal'; msg3.textContent = x.message; });
      sumar.addEventListener('click', function () {
        if (!selWf.value) return;
        var nombre = selWf.options[selWf.selectedIndex].textContent.replace(/ \(apagado\)$/, '');
        sumar.disabled = true;
        api('POST', '/api/gasto/flujos', { workflowId: selWf.value, botId: Number(selBot.value), nombre: nombre }).then(cargar)
          .catch(function (x) { msg3.className = 'nota mal'; msg3.textContent = x.message; }).finally(function () { sumar.disabled = false; });
      });

      // Precios
      ajustes.appendChild(h('h2', { text: 'Precios por modelo' }));
      ajustes.appendChild(h('p', { class: 'nota' }, ['Dólares por millón de tokens (nivel pago). "Desde" sirve para un precio que cambia en una fecha. Vienen de ',
        h('a', { href: r.fuente.url, target: '_blank', rel: 'noopener', text: 'la página oficial de Google' }), '; si Google los cambia, actualizalos acá y se recalcula todo el mes.']));
      var tp = h('table', {}, [h('tr', {}, ['Modelo', 'Desde', 'Entrada', 'Salida', ''].map(function (t) { return h('th', { text: t }); }))]);
      var filasP = [];
      function filaPrecio(p) {
        var f = { modelo: h('input', { value: p.modelo || '', placeholder: 'gemini-…' }), desde: h('input', { type: 'date', value: p.desde || '' }),
          entrada: h('input', { type: 'number', min: '0', step: '0.01', value: p.entrada != null ? String(p.entrada) : '' }),
          salida: h('input', { type: 'number', min: '0', step: '0.01', value: p.salida != null ? String(p.salida) : '' }) };
        var quitar = h('button', { class: 'btn sec', text: 'Quitar' });
        var tr = h('tr', {}, [h('td', {}, [f.modelo]), h('td', {}, [f.desde]), h('td', {}, [f.entrada]), h('td', {}, [f.salida]), h('td', {}, [quitar])]);
        quitar.addEventListener('click', function () { tr.remove(); filasP = filasP.filter(function (x) { return x !== f; }); });
        filasP.push(f); tp.appendChild(tr);
      }
      r.precios.forEach(filaPrecio);
      ajustes.appendChild(tp);
      var otro = h('button', { class: 'btn sec', text: 'Agregar modelo' });
      otro.addEventListener('click', function () { filaPrecio({}); });
      var msg4 = h('span', { class: 'nota' });
      var g4 = h('button', { class: 'btn', text: 'Guardar precios' });
      g4.addEventListener('click', function () {
        guardarAj({ precios: filasP.map(function (f) { return { modelo: f.modelo.value, desde: f.desde.value, entrada: f.entrada.value, salida: f.salida.value }; }) }, g4, msg4);
      });
      ajustes.appendChild(h('div', { class: 'res-acc gasto-acc' }, [otro, g4, msg4]));
    }

    cargar();
  }

  function informeMensual(main) {
    try { informeEmpresa = informeEmpresa || Number(localStorage.getItem('informe-empresa')) || null; } catch (e) { /* sin localStorage */ }
    var cont = h('div', { class: 'admin informe' });
    main.appendChild(cont);
    var selEmpresa = h('select', { 'aria-label': 'Empresa', hidden: true });
    var selMes = h('select', { 'aria-label': 'Mes' });
    var copiar = h('button', { class: 'btn sec', text: 'Copiar texto', hidden: true });
    var rehacer = h('button', { class: 'btn sec', text: 'Rehacer', hidden: true, title: 'Vuelve a leer el mes y a armar los temas' });
    var imprimir = h('button', { class: 'btn sec', text: 'Imprimir o guardar PDF', on: { click: function () { window.print(); } } });
    cont.appendChild(h('div', { class: 'res-cab' }, [h('h2', { text: 'Informe del mes' }), h('div', { class: 'res-acc' }, [selEmpresa, selMes, copiar, rehacer, imprimir])]));
    var cuerpo = h('div', {}, [h('p', { class: 'cargando', text: 'Armando el informe del mes…' })]);
    cont.appendChild(cuerpo);
    var datos = null;

    selEmpresa.addEventListener('change', function () {
      informeEmpresa = Number(selEmpresa.value) || null;
      try { localStorage.setItem('informe-empresa', String(informeEmpresa || '')); } catch (e) { /* nada */ }
      informeMes = null; cargar();
    });
    selMes.addEventListener('change', function () { informeMes = selMes.value; cargar(); });
    copiar.addEventListener('click', function () {
      if (!datos || !datos.informe) return;
      var t = datos.informe.texto;
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () {
        copiar.textContent = 'Copiado'; setTimeout(function () { copiar.textContent = 'Copiar texto'; }, 2000);
      }).catch(function () { window.prompt('Copiá el texto:', t); });
    });
    rehacer.addEventListener('click', function () {
      if (!datos || !window.confirm('¿Rehacer el informe de este mes? Vuelve a leer las charlas y a armar los temas.')) return;
      rehacer.disabled = true;
      api('POST', '/api/informe/rehacer', { empresa: datos.empresaId, mes: datos.mes })
        .then(function () { cargar(); }).catch(function (x) { window.alert(x.message); }).finally(function () { rehacer.disabled = false; });
    });

    function cargar() {
      selMes.disabled = true;
      var q = [];
      if (informeEmpresa) q.push('empresa=' + informeEmpresa);
      if (informeMes) q.push('mes=' + encodeURIComponent(informeMes));
      api('GET', '/api/informe' + (q.length ? '?' + q.join('&') : '')).then(function (r) {
        datos = r;
        informeEmpresa = r.empresaId;
        selEmpresa.textContent = '';
        r.empresas.forEach(function (e) { selEmpresa.appendChild(h('option', { value: e.id, text: e.nombre })); });
        selEmpresa.value = String(r.empresaId || '');
        selEmpresa.hidden = r.empresas.length < 2;
        selMes.textContent = '';
        r.meses.forEach(function (m) { selMes.appendChild(h('option', { value: m, text: nombreMes(m).replace(/^./, function (c) { return c.toUpperCase(); }) })); });
        selMes.value = r.mes;
        copiar.hidden = !r.informe;
        rehacer.hidden = !r.rehacer;
        dibujar();
      }).catch(function (x) {
        if (x.datos && x.datos.error && /empresa/.test(x.datos.error) && informeEmpresa) { informeEmpresa = null; return cargar(); }
        cuerpo.textContent = ''; cuerpo.appendChild(h('div', { class: 'vacio', text: x.message }));
      }).finally(function () { selMes.disabled = false; });
    }

    // "+20% contra noviembre". menosEsMejor: para tiempos (bajar es bueno).
    function comparar(actual, anterior, menosEsMejor) {
      if (anterior == null || actual == null) return null;
      var mesAnt = NOMBRES_MES[(Number(datos.mes.slice(5, 7)) + 10) % 12];
      if (actual === anterior) return { txt: 'igual que en ' + mesAnt, tono: '' };
      if (!anterior) return { txt: 'en ' + mesAnt + ' fue 0', tono: '' };
      var pct = Math.round(((actual - anterior) / anterior) * 100);
      var mejor = menosEsMejor ? pct < 0 : pct > 0;
      return { txt: (pct > 0 ? '+' : '') + pct + '% contra ' + mesAnt, tono: mejor ? 'bien' : 'alerta' };
    }
    function kpiI(titulo, valor, nota, tono) {
      return h('div', { class: 'kpi' }, [h('small', { text: titulo }), h('b', { text: String(valor) }), nota ? h('span', { class: 'nota ' + (tono || ''), text: nota }) : null]);
    }
    function barras(filas) {
      var max = Math.max.apply(null, filas.map(function (f) { return f.n; }).concat([1]));
      return h('div', { class: 'inf-barras' }, filas.map(function (f) {
        return h('div', { class: 'inf-barra' }, [
          h('span', { class: 'et', text: f.txt }),
          h('span', { class: 'pista' }, [(function () { var i = h('i'); i.style.width = Math.max(2, Math.round((f.n / max) * 100)) + '%'; return i; })()]),
          h('b', { text: f.valor != null ? f.valor : String(f.n) }),
        ]);
      }));
    }

    function dibujar() {
      cuerpo.textContent = '';
      cont.style.removeProperty('--marca');
      if (!datos.empresas.length) { cuerpo.appendChild(h('div', { class: 'vacio', text: 'Tu empresa todavía no tiene bots.' })); return; }
      var r = datos.informe, m = datos.marca || {};
      if (m.color) cont.style.setProperty('--marca', m.color);
      cuerpo.appendChild(h('div', { class: 'inf-portada' }, [
        m.logo ? h('img', { src: m.logo, alt: m.nombre || '' }) : null,
        h('div', {}, [h('b', { text: m.nombre || '' }), h('span', { text: 'Informe de ' + nombreMes(datos.mes) })]),
      ]));
      if (!r) { cuerpo.appendChild(h('div', { class: 'vacio', text: 'No hay informe guardado de ese mes.' })); return; }
      var pl = function (n, uno, varios) { return n + ' ' + (n === 1 ? uno : varios); };
      var ant = r.anterior || {};
      cuerpo.appendChild(h('p', { class: 'sem-frase', text: !r.total ? 'En ' + nombreMes(r.mes) + ' nadie le escribió al bot.'
        : 'En ' + nombreMes(r.mes) + ' ' + (r.total === 1 ? 'le escribió 1 persona' : 'le escribieron ' + r.total + ' personas') + ' al bot.' }));
      var cTot = comparar(r.total, ant.total);
      var cTiempo = comparar(r.tiempos.medianaSeg, ant.medianaSeg, true);
      cuerpo.appendChild(h('div', { class: 'kpis' }, [
        kpiI('Personas', r.total, cTot ? cTot.txt : 'sin contar al equipo', cTot && cTot.tono),
        kpiI('Por WhatsApp', r.whatsapp), kpiI('Por la web', r.web),
        kpiI('Dejaron sus datos', r.conDatos, r.conDatos ? 'en el chat de la web' : ''),
        kpiI('Tiempo de respuesta', duracionTxt(r.tiempos.medianaSeg), cTiempo ? cTiempo.txt : (r.tiempos.contestadas ? 'mediana, por WhatsApp' : 'sin charlas por WhatsApp'), cTiempo && cTiempo.tono),
        kpiI('Contestadas en 5 min', r.tiempos.rapidasPct == null ? '—' : r.tiempos.rapidasPct + '%', r.tiempos.sinRespuesta ? pl(r.tiempos.sinRespuesta, 'quedó sin respuesta', 'quedaron sin respuesta') : 'ninguna sin respuesta', r.tiempos.sinRespuesta ? 'alerta' : 'bien'),
        kpiI('Gestiones nuevas', r.gestiones.nuevas, r.gestiones.nuevas ? pl(r.gestiones.resueltas, 'resuelta', 'resueltas') : ''),
        kpiI('Tiempo para resolver', r.gestiones.medianaHorasResolver == null ? '—' : String(r.gestiones.medianaHorasResolver).replace('.', ',') + ' h', 'mediana de las gestiones del mes'),
      ]));

      if (r.embudo) {
        var e = r.embudo;
        var ventas = h('section', { class: 'sem-caja' }, [h('h3', { text: 'Ventas del mes' })]);
        var cGan = comparar(e.ganados, ant.ganados);
        ventas.appendChild(h('div', { class: 'kpis' }, [
          kpiI('Negocios nuevos', e.nuevos), kpiI('Ganados', e.ganados, e.montoGanado ? pesosTxt(e.montoGanado) : (cGan ? cGan.txt : ''), 'bien'),
          kpiI('Perdidos', e.perdidos), kpiI('Se cerraron ganados', e.conversionPct == null ? '—' : e.conversionPct + '%', 'de los que se cerraron'),
        ]));
        ventas.appendChild(h('p', { class: 'nota', text: e.abiertos.cantidad ? 'Quedan ' + pl(e.abiertos.cantidad, 'negocio abierto', 'negocios abiertos') + (e.abiertos.monto ? ' por ' + pesosTxt(e.abiertos.monto) : '') + ':' : 'No quedan negocios abiertos.' }));
        if (e.abiertos.cantidad) {
          ventas.appendChild(barras(Object.keys(ETAPA_TXT).map(function (k) {
            var x = e.abiertosPorEtapa[k] || { cantidad: 0, monto: 0 };
            return { txt: ETAPA_TXT[k], n: x.cantidad, valor: x.cantidad + (x.monto ? ' · ' + pesosTxt(x.monto) : '') };
          })));
        }
        var mot = Object.keys(e.motivos || {});
        if (mot.length) {
          ventas.appendChild(h('p', { class: 'nota', text: 'Por qué se perdieron:' }));
          ventas.appendChild(barras(mot.sort(function (a, b) { return e.motivos[b] - e.motivos[a]; }).map(function (k) {
            var t = (datos.motivos && datos.motivos[k]) || k;
            return { txt: t.charAt(0).toUpperCase() + t.slice(1), n: e.motivos[k] };
          })));
        }
        cuerpo.appendChild(ventas);
      }

      var temas = h('section', { class: 'sem-caja' }, [h('h3', { text: 'Qué preguntaron' })]);
      if (r.temas && r.temas.length) {
        temas.appendChild(barras(r.temas.map(function (t) { return { txt: t.tema, n: t.personas || 0, valor: t.personas ? pl(t.personas, 'persona', 'personas') : '' }; })));
      } else {
        temas.appendChild(h('p', { class: 'nota', text: r.ia === 'sin-consultas' ? 'No hubo consultas este mes (solo saludos o nada).'
          : r.ia === 'sin-clave' ? 'Los temas se arman con IA y el panel todavía no tiene la clave de Gemini.'
          : 'No pude armar los temas esta vez.' }));
      }
      if (r.destacado) temas.appendChild(h('p', { class: 'nota alerta sem-destacado', text: 'Para mirar: ' + r.destacado }));
      cuerpo.appendChild(temas);

      if (r.gestionesSinResolver) {
        cuerpo.appendChild(h('section', { class: 'sem-caja no-imprimir' }, [h('h3', { text: 'Gestiones sin resolver hoy' }),
          h('p', { class: 'nota alerta', text: pl(r.gestionesSinResolver, 'gestión sigue abierta', 'gestiones siguen abiertas') + ' (contando las de meses anteriores).' }),
          h('button', { class: 'btn sec', text: 'Ver en Gestiones', on: { click: function () { vista = 'gestiones'; pintar(); } } })]));
      }

      var pie = 'Del ' + r.primero.slice(8) + '/' + r.primero.slice(5, 7) + ' al ' + r.ultimo.slice(8) + '/' + r.ultimo.slice(5, 7) + '. Sin contar los números del equipo ni las pruebas.';
      if (r.bots && r.bots.length) pie += ' Bots: ' + r.bots.join(', ') + '.';
      if (r.creado) pie += ' Armado el ' + new Date(r.creado.replace(' ', 'T') + 'Z').toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + '.';
      if (r.errores && r.errores.length) pie += ' No pude leer: ' + r.errores.join(', ') + '.';
      if (r.incompletos && r.incompletos.length) pie += ' En ' + r.incompletos.join(', ') + ' hubo tantos mensajes que no llegué a leer el principio del mes.';
      cuerpo.appendChild(h('p', { class: 'nota chica', text: pie }));
    }
    cargar();
  }

  // ---------- Embudo: los negocios de la empresa por etapa ----------
  // Tablero con una columna por etapa. Se mueve una tarjeta arrastrándola o con "Mover a…".
  // Abajo, los que charlaron hace poco y todavía no tienen etapa (con la sugerencia del copiloto si la hay).
  var DIAS_CERRADOS = 30;
  var embudoEmpresa = null;
  function embudo(main) {
    try { embudoEmpresa = embudoEmpresa || Number(localStorage.getItem('embudo-empresa')) || null; } catch (e) { /* sin localStorage */ }
    var cont = h('div', { class: 'admin embudo' });
    main.appendChild(cont);
    var selEmpresa = h('select', { 'aria-label': 'Empresa', hidden: true });
    var btn = h('button', { class: 'btn sec', text: 'Actualizar', on: { click: function () { cargar(); } } });
    cont.appendChild(h('div', { class: 'res-cab' }, [h('h2', { text: 'Embudo' }), h('div', { class: 'res-acc' }, [selEmpresa, btn])]));
    var aviso = h('p', { class: 'nota alerta' });
    var kpis = h('div', { class: 'kpis' });
    var tablero = h('div', { class: 'tablero' }, [h('p', { class: 'cargando', text: 'Armando el embudo…' })]);
    var clasif = h('section', { class: 'emb-clasificar' });
    cont.appendChild(aviso); cont.appendChild(kpis); cont.appendChild(tablero); cont.appendChild(clasif);
    var datos = null, verViejos = {}, arrastrando = null;

    selEmpresa.addEventListener('change', function () {
      embudoEmpresa = Number(selEmpresa.value) || null;
      try { localStorage.setItem('embudo-empresa', String(embudoEmpresa || '')); } catch (e) { /* nada */ }
      cargar();
    });

    function cargar() {
      btn.disabled = true;
      api('GET', '/api/embudo' + (embudoEmpresa ? '?empresa=' + embudoEmpresa : '')).then(function (r) {
        datos = r;
        embudoEmpresa = r.empresaId;
        selEmpresa.textContent = '';
        r.empresas.forEach(function (e) { selEmpresa.appendChild(h('option', { value: e.id, text: e.nombre })); });
        selEmpresa.value = String(r.empresaId || '');
        selEmpresa.hidden = r.empresas.length < 2;
        aviso.textContent = r.errores && r.errores.length ? 'No pude leer: ' + r.errores.join(', ') + '. Puede faltar el último mensaje de algunos clientes.' : '';
        dibujar();
      }).catch(function (x) {
        if (x.datos && x.datos.error && /empresa/.test(x.datos.error) && embudoEmpresa) { embudoEmpresa = null; return cargar(); }
        tablero.textContent = ''; tablero.appendChild(h('div', { class: 'vacio', text: x.message }));
      }).finally(function () { btn.disabled = false; });
    }

    function recienCerrado(t) { return t.etapaDesde && Date.now() - t.etapaDesde <= DIAS_CERRADOS * 86400000; }

    function dibujar() {
      var c = datos.contadores;
      kpis.textContent = '';
      var motivoTop = Object.keys(c.motivos || {}).sort(function (a, b) { return c.motivos[b] - c.motivos[a]; })[0];
      [
        ['En curso', c.abiertos.cantidad, c.abiertos.monto ? plata(c.abiertos.monto) + ' en juego' : 'Sin montos cargados'],
        ['Ganados · 30 días', c.ganados, c.montoGanado ? plata(c.montoGanado) : (c.ganados ? 'Sin montos cargados' : '')],
        ['Perdidos · 30 días', c.perdidos, motivoTop ? 'Más común: ' + (MOTIVOS_NOMBRE[motivoTop] || motivoTop).toLowerCase() : ''],
        ['Cerrados · 30 días', c.cerrados ? c.ganados + ' de ' + c.cerrados : '—', c.cerrados ? 'ganados de los que se cerraron' : 'Todavía no se cerró ninguno'],
      ].forEach(function (k) { kpis.appendChild(h('div', { class: 'kpi' }, [h('small', { text: k[0] }), h('b', { text: String(k[1]) }), h('span', { class: 'nota', text: k[2] })])); });

      tablero.textContent = '';
      datos.etapas.forEach(function (et) {
        var todas = datos.tarjetas.filter(function (t) { return t.etapa === et; });
        var cerrada = et === 'ganado' || et === 'perdido';
        var visibles = cerrada && !verViejos[et] ? todas.filter(recienCerrado) : todas;
        visibles.sort(function (a, b) { return (b.etapaDesde || 0) - (a.etapaDesde || 0); });
        var suma = visibles.reduce(function (s, t) { return s + (t.monto || 0); }, 0);
        var col = h('section', { class: 'col col-' + et, 'data-etapa': et }, [
          h('div', { class: 'col-cab' }, [h('b', { text: ETAPAS_NOMBRE[et] }), h('span', { class: 'tag', text: String(visibles.length) }), h('small', { class: 'nota', text: suma ? plata(suma) : '' })]),
        ]);
        var lista = h('div', { class: 'col-lista' });
        col.appendChild(lista);
        if (!visibles.length) lista.appendChild(h('p', { class: 'nota col-vacia', text: cerrada ? 'Nada en los últimos ' + DIAS_CERRADOS + ' días.' : 'Sin clientes en esta etapa.' }));
        visibles.forEach(function (t) { lista.appendChild(tarjeta(t)); });
        var viejos = todas.length - todas.filter(recienCerrado).length;
        if (cerrada && viejos) {
          lista.appendChild(h('button', { class: 'btn sec chico', text: verViejos[et] ? 'Ver solo los últimos ' + DIAS_CERRADOS + ' días' : 'Ver ' + viejos + ' anteriores', on: { click: function () {
            verViejos[et] = !verViejos[et]; dibujar();
          } } }));
        }
        col.addEventListener('dragover', function (e) { if (arrastrando) { e.preventDefault(); col.classList.add('soltar'); } });
        col.addEventListener('dragleave', function () { col.classList.remove('soltar'); });
        col.addEventListener('drop', function (e) {
          e.preventDefault(); col.classList.remove('soltar');
          var t = arrastrando; arrastrando = null;
          if (t && t.etapa !== et) mover(t, et);
        });
        tablero.appendChild(col);
      });

      clasif.textContent = '';
      clasif.appendChild(h('h3', { text: 'Para clasificar' }));
      clasif.appendChild(h('p', { class: 'nota', text: 'Charlaron en los últimos 30 días y todavía no tienen etapa. Primero los que la IA ya miró.' }));
      if (!datos.clasificar.length) clasif.appendChild(h('p', { class: 'nota', text: 'No queda nadie por clasificar.' }));
      datos.clasificar.forEach(function (t) { clasif.appendChild(filaClasificar(t)); });
    }

    function nombreDe(t) { return t.nombre || ('+' + (t.numero || t.tel)); }
    function abrirFicha(t) { fichaLuego = { empresa: t.empresaId, tel: t.tel }; vista = 'clientes'; pintar(); }
    function selectorMover(t, texto) {
      var sel = h('select', { class: 'mover', 'aria-label': 'Mover a otra etapa' }, [h('option', { value: '', text: texto })]
        .concat(datos.etapas.filter(function (e) { return e !== t.etapa; }).map(function (e) { return h('option', { value: e, text: ETAPAS_NOMBRE[e] }); }))
        .concat(t.etapa ? [h('option', { value: '-', text: 'Sacar del embudo' })] : []));
      sel.addEventListener('change', function () { var v = sel.value; sel.value = ''; if (v) mover(t, v === '-' ? null : v); });
      return sel;
    }
    function botonSugerida(t) {
      if (!t.sugerida) return null;
      return h('div', { class: 'emb-sug' }, [
        h('span', { text: 'La IA sugiere: ' }), h('b', { text: ETAPAS_NOMBRE[t.sugerida.etapa] || t.sugerida.etapa }),
        h('button', { class: 'btn chico', text: 'Pasar', title: t.sugerida.motivo || '', on: { click: function (e) { e.stopPropagation(); mover(t, t.sugerida.etapa); } } }),
      ]);
    }
    function tarjeta(t) {
      var card = h('article', { class: 'emb-card', draggable: 'true' }, [
        h('button', { class: 'emb-nombre', text: nombreDe(t), title: 'Abrir la ficha', on: { click: function () { abrirFicha(t); } } }),
        h('div', { class: 'emb-linea' }, [t.monto != null ? h('b', { class: 'emb-monto', text: plata(t.monto) }) : null, pildoraTermo(t.termometro),
          h('small', { class: 'nota', text: (t.etapa === 'ganado' || t.etapa === 'perdido' ? '' : 'En la etapa ') + diasDesde(t.etapaDesde) })]),
        t.seguimiento ? h('div', { class: 'emb-seg' }, [chipSeguimiento(t.seguimiento), h('span', { class: 'nota', text: t.seguimiento.texto })]) : null,
        t.etapa === 'perdido' && t.motivoPerdida ? h('p', { class: 'nota emb-motivo', text: (MOTIVOS_NOMBRE[t.motivoPerdida] || t.motivoPerdida) + (t.motivoNota ? ': ' + t.motivoNota : '') }) : null,
        t.ultimoTexto ? h('p', { class: 'emb-ultimo', text: (t.ultimoDeMi ? 'Bot/equipo: ' : '') + t.ultimoTexto }) : null,
        botonSugerida(t),
        selectorMover(t, 'Mover a…'),
      ]);
      card.addEventListener('dragstart', function (e) { arrastrando = t; card.classList.add('moviendo'); try { e.dataTransfer.setData('text/plain', t.tel); e.dataTransfer.effectAllowed = 'move'; } catch (x) { /* nada */ } });
      card.addEventListener('dragend', function () { card.classList.remove('moviendo'); arrastrando = null; });
      return card;
    }
    function filaClasificar(t) {
      return h('div', { class: 'emb-fila' }, [
        h('div', { class: 'emb-fila-txt' }, [
          h('button', { class: 'emb-nombre', text: nombreDe(t), on: { click: function () { abrirFicha(t); } } }),
          h('small', { class: 'nota', text: ' · ' + hace(Math.floor(t.ultimo / 1000)) }),
          t.ultimoTexto ? h('p', { class: 'emb-ultimo', text: (t.ultimoDeMi ? 'Bot/equipo: ' : '') + t.ultimoTexto }) : null,
          t.sugerida && t.sugerida.motivo ? h('p', { class: 'nota', text: 'IA: ' + t.sugerida.motivo }) : null,
        ]),
        h('div', { class: 'emb-fila-acc' }, [pildoraTermo(t.termometro), botonSugerida(t), selectorMover(t, 'Poner en…')]),
      ]);
    }
    function mover(t, etapa) {
      cambiarEtapa(t, etapa, function () { cargar(); });
    }
    cargar();
  }

  // ---------- Resumen (dashboard) ----------
  var SVG = 'http://www.w3.org/2000/svg';
  function s(tag, attrs, hijos) {
    var e = document.createElementNS(SVG, tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    (hijos || []).forEach(function (c) { e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  // Relleno rayado para las barras secundarias: un patrón por gráfico (los colores salen del CSS).
  var nRayas = 0;
  function rayas(g) {
    var id = 'rayas-' + (++nRayas);
    g.appendChild(s('defs', {}, [s('pattern', { id: id, patternUnits: 'userSpaceOnUse', width: 7, height: 7, patternTransform: 'rotate(45)' }, [
      s('rect', { width: 7, height: 7, class: 'raya-fondo' }), s('rect', { width: 2.6, height: 7, class: 'raya' }),
    ])]));
    return 'url(#' + id + ')';
  }
  function graficoDias(dias) {
    var W = 560, H = 170, pad = 24, n = dias.length, ancho = (W - pad * 2) / n;
    var max = Math.max(1, Math.max.apply(null, dias.map(function (d) { return Math.max(d.entrantes, d.salientes); })));
    var g = s('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'graf', role: 'img', 'aria-label': 'Mensajes por día' });
    var rayado = rayas(g);
    dias.forEach(function (d, i) {
      var x = pad + i * ancho, bw = Math.max(4, ancho / 2 - 6);
      [[d.entrantes, 'ent', 0], [d.salientes, 'sal', bw + 3]].forEach(function (v) {
        var alto = Math.round((v[0] / max) * (H - 50));
        var r = s('rect', { x: x + 4 + v[2], y: H - 26 - alto, width: bw, height: Math.max(alto, 1), rx: Math.min(6, bw / 2), class: v[1] === 'sal' ? 'sal rayada' : v[1] });
        if (v[1] === 'sal') r.setAttribute('fill', rayado);
        r.appendChild(s('title', {}, [(v[1] === 'ent' ? 'Recibidos: ' : 'Enviados: ') + v[0]]));
        g.appendChild(r);
      });
      var f = d.fecha.split('-');
      if (n > 10 && i % 5 !== 0 && i !== n - 1) return;
      g.appendChild(s('text', { x: x + ancho / 2, y: H - 8, 'text-anchor': 'middle', class: 'eje' }, [f[2] + '/' + f[1]]));
    });
    return g;
  }
  function graficoHoras(horas) {
    var W = 560, H = 90, pad = 10, ancho = (W - pad * 2) / 24;
    var max = Math.max(1, Math.max.apply(null, horas));
    var g = s('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'graf', role: 'img', 'aria-label': 'Mensajes recibidos por hora' });
    var rayado = rayas(g), pico = horas.indexOf(max);
    horas.forEach(function (n, i) {
      var alto = Math.round((n / max) * (H - 30));
      // La hora pico va en el color fuerte; las demás, rayadas.
      var r = s('rect', { x: pad + i * ancho + 2, y: H - 18 - alto, width: ancho - 4, height: Math.max(alto, 1), rx: 4, class: i === pico && n ? 'ent pico' : 'ent rayada' });
      if (!(i === pico && n)) r.setAttribute('fill', rayado);
      r.appendChild(s('title', {}, [i + ' h: ' + n + ' mensajes']));
      g.appendChild(r);
      if (i % 3 === 0) g.appendChild(s('text', { x: pad + i * ancho + ancho / 2, y: H - 4, 'text-anchor': 'middle', class: 'eje' }, [String(i)]));
    });
    return g;
  }
  function hace(ts) {
    var m = Math.round((Date.now() / 1000 - ts) / 60);
    if (m < 60) return 'hace ' + m + ' min';
    var hs = Math.round(m / 60);
    var d = Math.round(hs / 24);
    return hs < 24 ? 'hace ' + hs + ' h' : 'hace ' + d + (d === 1 ? ' día' : ' días');
  }
  // ---------- Gestiones (consultas que el bot pasó a una persona) ----------
  var AREAS = { ventas: 'Ventas', iso: 'Anestésicos', tecnico: 'Servicio técnico', general: 'General', urgente: 'Urgente' };
  var ESTADOS = [['abierta', 'Abierta'], ['en_curso', 'En curso'], ['resuelta', 'Resuelta']];
  function nombreArea(a) { return AREAS[a] || (a ? a.charAt(0).toUpperCase() + a.slice(1) : 'General'); }
  function haceIso(iso) { return iso ? hace(Math.floor(Date.parse(iso) / 1000)) : ''; }
  function fechaCorta(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function selectorEstado(g, alCambiar) {
    var sel = h('select', { class: 'estado-gestion', 'aria-label': 'Estado de ' + g.numero },
      ESTADOS.map(function (e) { return h('option', { value: e[0], text: e[1] }); }));
    sel.value = g.estado || 'abierta';
    sel.className = 'estado-gestion ' + sel.value;
    sel.addEventListener('change', function () {
      var anterior = g.estado; sel.disabled = true;
      api('PATCH', '/api/gestiones/' + encodeURIComponent(g.numero), { estado: sel.value }).then(function () {
        g.estado = sel.value; sel.className = 'estado-gestion ' + sel.value;
        if (alCambiar) alCambiar(g);
      }).catch(function (x) { sel.value = anterior; alert(x.message); })
        .finally(function () { sel.disabled = false; });
    });
    return sel;
  }
  function abrirCharla(botId, telefono) {
    if (!telefono) return null;
    return h('button', { class: 'btn sec chico', text: 'Ver charla', on: { click: function () {
      abrirLuego = { bot: botId, jid: telefono + '@s.whatsapp.net' }; vista = 'bandeja'; pintar();
    } } });
  }
  function filaGestion(g, botId, alCambiar) {
    var demorada = g.estado !== 'resuelta' && g.creado && (Date.now() - Date.parse(g.creado)) > 24 * 3600e3;
    return h('div', { class: 'gestion' }, [
      h('div', { class: 'g-cab' }, [
        h('b', { text: g.numero }),
        h('span', { class: 'tag', text: nombreArea(g.area) }),
        g.nombre ? h('span', { text: g.nombre }) : null,
        h('small', { class: demorada ? 'nota alerta' : 'nota', text: (demorada ? 'Demorada · ' : '') + haceIso(g.creado) }),
      ]),
      g.resumen ? h('p', { text: g.resumen }) : null,
      h('div', { class: 'g-acc' }, [selectorEstado(g, alCambiar), abrirCharla(botId, g.telefono)]),
    ]);
  }

  // ---------- Resumen (dashboard) ----------
  var periodoResumen = 7;
  function resumen(main) {
    var cont = h('div', { class: 'admin resumen' });
    main.appendChild(cont);
    var alertasCaja = h('div');
    var cuerpo = h('div', {}, [h('p', { class: 'cargando', text: 'Calculando…' })]);
    var btn = h('button', { class: 'btn sec', text: 'Actualizar' });
    var imprimir = h('button', { class: 'btn sec', text: 'Imprimir o guardar PDF', on: { click: function () { window.print(); } } });
    var titulo = h('h2');
    var selPeriodo = h('div', { class: 'segmentos', role: 'group', 'aria-label': 'Período' }, [7, 30].map(function (d) {
      return h('button', { 'data-dias': d, class: d === periodoResumen ? 'on' : '', text: d + ' días', on: { click: function () {
        periodoResumen = d;
        Array.prototype.forEach.call(selPeriodo.children, function (b) { b.className = Number(b.getAttribute('data-dias')) === d ? 'on' : ''; });
        cargar(false);
      } } });
    }));
    cont.appendChild(h('div', { class: 'res-cab' }, [titulo, h('div', { class: 'res-acc' }, [selPeriodo, btn, imprimir])]));
    cont.appendChild(h('p', { class: 'solo-impresion', text: (yo.empresa || 'PC Workers') + ' · resumen generado el ' + new Date().toLocaleDateString('es-AR') }));
    cont.appendChild(alertasCaja);
    cont.appendChild(cuerpo);

    function cargar(forzar) {
      btn.disabled = true;
      titulo.textContent = 'Resumen de los últimos ' + periodoResumen + ' días';
      api('GET', '/api/resumen?dias=' + periodoResumen + (forzar ? '&recargar=1' : '')).then(function (lista) {
        cuerpo.textContent = '';
        if (yo.rol === 'superadmin') pintarAlertas(lista);
        if (!lista.length) {
          cuerpo.appendChild(h('div', { class: 'vacio', text: yo.rol === 'superadmin' ? 'Cargá tus bots en Administrar para ver el resumen.' : 'Tu empresa todavía no tiene bots.' }));
          return;
        }
        if (lista.length > 1) {
          var tot = { hoy: 0, sem: 0, pend: 0, caidos: 0, resp: 0, gest: 0, hayAt: false };
          lista.forEach(function (b) {
            if (!b.error) { tot.hoy += b.charlasHoy; tot.sem += b.charlasSemana; tot.pend += b.sinResponder.length; if (b.estado !== 'open') tot.caidos++; }
            else tot.caidos++;
            if (b.atencion && !b.atencion.error) { tot.hayAt = true; tot.resp += b.atencion.respuestasBot || 0; tot.gest += b.atencion.pendientes; }
          });
          cuerpo.appendChild(h('div', { class: 'kpis destacar' }, [
            kpi('Bots', String(lista.length), tot.caidos ? tot.caidos + ' con problemas' : 'todos conectados', tot.caidos ? 'mal' : 'bien'),
            kpi('Charlas hoy', String(tot.hoy)), kpi('Charlas en ' + periodoResumen + ' días', String(tot.sem)),
            tot.hayAt ? kpi('Respuestas de los bots', String(tot.resp)) : null,
            tot.hayAt ? kpi('Gestiones pendientes', String(tot.gest), tot.gest ? 'para atender' : 'al día', tot.gest ? 'alerta' : 'bien') : null,
            kpi('Esperando respuesta', String(tot.pend), tot.pend ? 'hace más de 15 min' : 'al día', tot.pend ? 'alerta' : 'bien'),
          ]));
        }
        lista.forEach(function (b) { cuerpo.appendChild(tarjetaBot(b)); });
      }).catch(function (x) { cuerpo.textContent = ''; cuerpo.appendChild(h('p', { class: 'error', text: x.message })); })
        .finally(function () { btn.disabled = false; });
    }

    // Solo para el administrador general: lo que hay que mirar ya.
    function pintarAlertas(lista) {
      var items = [];
      lista.forEach(function (b) {
        if (b.error) items.push({ tono: 'mal', texto: b.nombre + ': no pude leer Evolution (' + b.error + ')' });
        else if (b.estado !== 'open') items.push({ tono: 'mal', texto: b.nombre + ' (' + b.empresa + '): WhatsApp desconectado' });
        if (b.atencion && b.atencion.demoradas) items.push({ tono: 'alerta', texto: b.nombre + ': ' + b.atencion.demoradas + (b.atencion.demoradas > 1 ? ' gestiones' : ' gestión') + ' sin resolver hace más de 24 h' });
      });
      alertasCaja.textContent = '';
      var caja = h('section', { class: 'alertas' }, [h('h4', { text: 'Para mirar' })]);
      alertasCaja.appendChild(caja);
      function dibujar(extra) {
        Array.prototype.slice.call(caja.querySelectorAll('.alerta-item, .nota')).forEach(function (n) { n.remove(); });
        var todos = items.concat(extra || []);
        if (!todos.length) caja.appendChild(h('p', { class: 'nota bien', text: 'Todo en orden: bots conectados, sin fallas en n8n y sin gestiones demoradas.' }));
        todos.forEach(function (i) { caja.appendChild(h('div', { class: 'alerta-item ' + i.tono, text: i.texto })); });
      }
      dibujar();
      api('GET', '/api/alertas').then(function (r) {
        var n = r.n8n || {}, extra = [];
        if (n.sinConfigurar) extra.push({ tono: 'suave', texto: 'Para ver las fallas de n8n falta cargar la API key de n8n en el panel.' });
        else if (n.error) extra.push({ tono: 'alerta', texto: 'No pude consultar n8n: ' + n.error });
        else (n.workflows || []).forEach(function (w) {
          extra.push({ tono: 'mal', texto: 'n8n · ' + w.nombre + ': ' + w.cantidad + ' falla' + (w.cantidad > 1 ? 's' : '') + ' en 24 h (la última ' + haceIso(w.ultima) + ')' });
        });
        dibujar(extra);
      }).catch(function () {});
    }

    function kpi(titulo, valor, nota, tono) {
      return h('div', { class: 'kpi' }, [h('small', { text: titulo }), h('b', { text: valor }), nota ? h('span', { class: 'nota ' + (tono || ''), text: nota }) : null]);
    }

    // Lo que hizo el bot contado en criollo, para que el cliente lo entienda de un vistazo.
    function frase(b, at) {
      var partes = ['En los últimos ' + b.periodo + ' días, ' + b.nombre];
      if (at.respuestasBot != null) partes.push(' respondió ' + at.respuestasBot + ' mensaje' + (at.respuestasBot === 1 ? '' : 's') + ' en ' + at.charlasBot + ' charla' + (at.charlasBot === 1 ? '' : 's'));
      else partes.push(' atendió ' + b.charlasSemana + ' charla' + (b.charlasSemana === 1 ? '' : 's'));
      partes.push(at.gestionesPeriodo
        ? ' y pasó ' + at.gestionesPeriodo + ' consulta' + (at.gestionesPeriodo === 1 ? '' : 's') + ' a una persona con número de gestión.'
        : ' y no tuvo que pasar ninguna consulta a una persona.');
      if (at.resolvioSolo != null) partes.push(' Cerca del ' + at.resolvioSolo + '% de las charlas se resolvieron sin pasar a una persona.');
      return partes.join('');
    }

    function bloqueAtencion(b) {
      var at = b.atencion;
      if (!at) return null;
      if (at.error) return h('p', { class: 'nota alerta', text: at.error });
      var cajas = h('div', {});
      cajas.appendChild(h('p', { class: 'frase', text: frase(b, at) }));
      cajas.appendChild(h('div', { class: 'kpis destacar' }, [
        at.respuestasBot != null ? kpi('Respuestas del bot', String(at.respuestasBot), 'en ' + at.charlasBot + ' charlas') : null,
        at.resolvioSolo != null ? kpi('Resueltas por el bot', at.resolvioSolo + '%', 'de las charlas', at.resolvioSolo >= 70 ? 'bien' : '') : null,
        kpi('Gestiones', String(at.gestionesPeriodo), at.resueltasPeriodo + ' resueltas'),
        kpi('Pendientes', String(at.pendientes), at.demoradas ? at.demoradas + ' con más de 24 h' : 'al día', at.demoradas ? 'alerta' : 'bien'),
      ]));
      var areas = Object.keys(at.porArea);
      var fila = h('div', { class: 'graficos' });
      if (areas.length) {
        var max = Math.max.apply(null, areas.map(function (a) { return at.porArea[a]; }));
        fila.appendChild(h('div', { class: 'gbox' }, [h('h4', { text: 'Gestiones por área' })].concat(areas.sort(function (a, c) { return at.porArea[c] - at.porArea[a]; }).map(function (a) {
          return h('div', { class: 'barra-h' }, [
            h('span', { text: nombreArea(a) }),
            h('i', {}, [h('em', { 'data-pct': Math.round(at.porArea[a] / max * 100) })]),
            h('b', { text: String(at.porArea[a]) }),
          ]);
        }))));
      }
      var pend = h('div', { class: 'gbox' }, [h('h4', { text: 'Gestiones pendientes (' + at.pendientes + ')' })]);
      if (!at.ultimasPendientes.length) pend.appendChild(h('p', { class: 'nota bien', text: 'No hay gestiones pendientes.' }));
      at.ultimasPendientes.forEach(function (g) { pend.appendChild(filaGestion(g, b.id, function () { cargar(true); })); });
      if (at.pendientes > at.ultimasPendientes.length) {
        pend.appendChild(h('button', { class: 'btn sec chico', text: 'Ver todas', on: { click: function () { vista = 'gestiones'; pintar(); } } }));
      }
      fila.appendChild(pend);
      cajas.appendChild(fila);
      // Ancho de las barras sin estilos en línea (la CSP los bloquea).
      Array.prototype.forEach.call(cajas.querySelectorAll('em[data-pct]'), function (em) { em.className = 'p' + Math.max(5, Math.round(Number(em.getAttribute('data-pct')) / 5) * 5); });
      return cajas;
    }

    function tarjetaBot(b) {
      var t = h('section', { class: 'bot' });
      var conectado = b.estado === 'open';
      t.appendChild(h('div', { class: 'bot-cab' }, [
        h('div', {}, [h('h3', { text: b.nombre }), yo.rol === 'superadmin' ? h('small', { text: b.empresa }) : null]),
        b.error ? h('span', { class: 'nota mal', text: b.error })
          : h('span', { class: 'estado' + (conectado ? ' open' : '') }, [h('i'), conectado ? 'WhatsApp conectado' : 'WhatsApp desconectado (' + b.estado + ')']),
      ]));
      if (b.error) { var soloAt = bloqueAtencion(b); if (soloAt) t.appendChild(soloAt); return t; }
      t.appendChild(bloqueAtencion(b) || h('span'));
      t.appendChild(h('div', { class: 'kpis' }, [
        kpi('Charlas hoy', String(b.charlasHoy)),
        kpi('Charlas en ' + b.periodo + ' días', String(b.charlasSemana)),
        kpi('Mensajes recibidos', String(b.mensajes.entrantes), b.mensajes.salientes + ' enviados'),
        kpi('Hora pico', b.picoHora == null ? '—' : b.picoHora + ' h', 'cuando más escriben'),
      ]));
      t.appendChild(h('div', { class: 'graficos' }, [
        h('div', { class: 'gbox' }, [h('h4', {}, ['Mensajes por día ', h('span', { class: 'ley ent', text: 'recibidos' }), h('span', { class: 'ley sal', text: 'enviados' })]), graficoDias(b.dias)]),
        h('div', { class: 'gbox' }, [h('h4', { text: 'A qué hora escriben' }), graficoHoras(b.horas)]),
      ]));
      var pend = h('div', { class: 'gbox no-imprimir' }, [h('h4', { text: 'Esperando respuesta (' + b.sinResponder.length + ')' })]);
      if (!b.sinResponder.length) pend.appendChild(h('p', { class: 'nota bien', text: 'Nadie esperando. 👌' }));
      b.sinResponder.forEach(function (c) {
        pend.appendChild(h('button', { class: 'pend', on: { click: function () { abrirLuego = { bot: b.id, jid: c.jid }; vista = 'bandeja'; pintar(); } } }, [
          h('b', { text: c.nombre }), h('small', { text: hace(c.desde) }), h('span', { text: c.texto || '' }),
        ]));
      });
      t.appendChild(pend);
      return t;
    }
    btn.addEventListener('click', function () { cargar(true); });
    cargar(false);
    timer = setInterval(function () { cargar(false); }, 60000);
  }

  // ---------- Pantalla de gestiones ----------
  function gestiones(main) {
    var cont = h('div', { class: 'admin' });
    main.appendChild(cont);
    var selEstado = h('select', { 'aria-label': 'Estado' }, [h('option', { value: '', text: 'Todas' })].concat(ESTADOS.map(function (e) { return h('option', { value: e[0], text: e[1] }); })));
    selEstado.value = 'abierta';
    var selDias = h('select', { 'aria-label': 'Período' }, [7, 30, 90].map(function (d) { return h('option', { value: d, text: 'Últimos ' + d + ' días' }); }));
    selDias.value = '30';
    var buscar = h('input', { type: 'search', placeholder: 'Buscar número, nombre o texto' });
    if (gestionBuscada) { buscar.value = gestionBuscada; selEstado.value = ''; gestionBuscada = null; }
    var lista = h('div', { class: 'gestiones' }, [h('p', { class: 'cargando', text: 'Cargando…' })]);
    cont.appendChild(h('h2', { text: 'Gestiones' }));
    cont.appendChild(h('p', { class: 'nota', text: 'Las consultas que los bots pasaron a una persona. Las pendientes se ven siempre; las resueltas, las del período elegido.' }));
    cont.appendChild(h('div', { class: 'form' }, [selEstado, selDias, buscar]));
    cont.appendChild(lista);
    var datos = [];
    function dibujar() {
      lista.textContent = '';
      var q = buscar.value.trim().toLowerCase();
      var vis = datos.filter(function (g) {
        return !q || [g.numero, g.nombre, g.resumen, g.bot.nombre].join(' ').toLowerCase().indexOf(q) >= 0;
      });
      if (!vis.length) { lista.appendChild(h('div', { class: 'vacio', text: 'No hay gestiones con ese filtro.' })); return; }
      vis.forEach(function (g) {
        var f = filaGestion(g, g.bot.id, function () { if (selEstado.value && g.estado !== selEstado.value) cargar(); });
        f.insertBefore(h('small', { class: 'nota', text: g.bot.nombre + (yo.rol === 'superadmin' ? ' · ' + g.bot.empresa : '') + ' · ' + fechaCorta(g.creado) }), f.firstChild);
        var fb = botonFicha(g.bot.empresa_id, g.telefono);
        if (fb) f.querySelector('.g-acc').appendChild(fb);
        lista.appendChild(f);
      });
    }
    function cargar() {
      api('GET', '/api/gestiones?dias=' + selDias.value + (selEstado.value ? '&estado=' + selEstado.value : '')).then(function (r) {
        if (!r.configurado) { lista.textContent = ''; lista.appendChild(h('div', { class: 'vacio', text: 'Falta conectar la base de los bots para ver las gestiones.' })); return; }
        datos = r.gestiones;
        dibujar();
        if (r.errores && r.errores.length) lista.insertBefore(h('p', { class: 'nota alerta', text: 'No pude leer las gestiones de: ' + r.errores.join(', ') }), lista.firstChild);
      }).catch(function (x) { lista.textContent = ''; lista.appendChild(h('p', { class: 'error', text: x.message })); });
    }
    selEstado.addEventListener('change', cargar);
    selDias.addEventListener('change', cargar);
    buscar.addEventListener('input', dibujar);
    cargar();
  }

  // ---------- Administrar ----------
  function admin(main) {
    var cont = h('div', { class: 'admin' });
    main.appendChild(cont);
    var esSuper = yo.rol === 'superadmin';
    var empresas = [];

    function mostrarClave(donde, email, clave) {
      donde.textContent = '';
      donde.appendChild(h('div', { class: 'aviso' }, ['Contraseña temporal para ' + email + ': ', h('code', { text: clave }),
        h('br'), 'Pasásela por un canal seguro. Se muestra una sola vez y al entrar la tiene que cambiar.']));
    }

    function seccionEmpresas() {
      var box = h('div');
      cont.appendChild(h('h2', { text: 'Empresas' })); cont.appendChild(box);
      var nom = h('input', { placeholder: 'Nombre de la empresa' });
      var err = h('p', { class: 'error' });
      var editor = h('div');
      var abierta = null; // empresa con el editor de marca y plan abierto
      function cargar() {
        return api('GET', '/api/empresas').then(function (l) {
          empresas = l; box.textContent = '';
          var deTope = function (n, tope) { return tope == null ? String(n) : n + ' de ' + tope; };
          var t = h('table', {}, [h('tr', {}, [h('th', { text: 'Empresa' }), h('th', { text: 'Plan' }), h('th', { text: 'Usuarios activos' }), h('th', { text: 'Bots' }), h('th', { text: 'Estado' }), h('th')])]);
          l.forEach(function (e) {
            t.appendChild(h('tr', {}, [h('td', {}, [e.nombre, e.marca ? h('span', { class: 'tag ok', text: 'Con marca' }) : null]),
              h('td', { text: e.plan_nombre || '—' }),
              h('td', { text: deTope(e.usuarios_activos, e.plan_usuarios) }), h('td', { text: deTope(e.bots, e.plan_bots) }),
              h('td', {}, [h('span', { class: 'tag' + (e.activa ? '' : ' off'), text: e.activa ? 'Activa' : 'Pausada' })]),
              h('td', { class: 'acciones' }, [
                h('button', { class: 'btn sec', text: 'Marca y plan', on: { click: function () { abierta = e.id; editorMarcaPlan(editor, e, recargarTodo); editor.scrollIntoView({ behavior: 'smooth', block: 'start' }); } } }),
                h('button', { class: 'btn sec', text: e.activa ? 'Pausar' : 'Activar', on: { click: function () {
                  api('PATCH', '/api/empresas/' + e.id, { activa: !e.activa }).then(recargarTodo);
                } } })])]));
          });
          box.appendChild(t);
          box.appendChild(editor);
          if (abierta && !editor.childNodes.length) abierta = null;
          box.appendChild(h('form', { class: 'form', on: { submit: function (ev) {
            ev.preventDefault(); err.textContent = '';
            api('POST', '/api/empresas', { nombre: nom.value }).then(function () { nom.value = ''; recargarTodo(); }).catch(function (x) { err.textContent = x.message; });
          } } }, [nom, h('button', { class: 'btn', type: 'submit', text: 'Agregar empresa' })]));
          box.appendChild(err);
        });
      }
      return cargar;
    }

    // Marca blanca y plan de una empresa (solo el administrador general).
    function editorMarcaPlan(donde, e, alGuardar) {
      donde.textContent = '';
      var marca = e.marca || {};
      var nombre = h('input', { maxlength: 60, placeholder: e.nombre, value: marca.nombre && marca.nombre !== e.nombre ? marca.nombre : '' });
      var colorTxt = h('input', { maxlength: 7, placeholder: '#1D7FE3', value: marca.color || '' });
      var colorSel = h('input', { type: 'color', value: marca.color || '#1D7FE3', 'aria-label': 'Elegir color' });
      var archivo = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
      var logoNuevo; // undefined = no cambia, '' = sacarlo, data URL = nuevo
      var muestra = h('div', { class: 'marca-muestra' });
      var errM = h('p', { class: 'error' });
      function pintarMuestra() {
        muestra.textContent = '';
        var c = /^#[0-9a-fA-F]{6}$/.test(colorTxt.value) ? colorTxt.value : '';
        if (c) muestra.style.setProperty('--muestra', colorLegible(c)); else muestra.style.removeProperty('--muestra');
        var src = logoNuevo === undefined ? marca.logo : logoNuevo;
        muestra.appendChild(h('div', { class: 'marca-barra' }, [src ? h('img', { src: src, alt: '' }) : null, h('b', { text: nombre.value.trim() || e.nombre }), h('span', { class: 'marca-boton', text: 'Botón' })]));
      }
      colorSel.addEventListener('input', function () { colorTxt.value = colorSel.value.toUpperCase(); pintarMuestra(); });
      colorTxt.addEventListener('input', function () { if (/^#[0-9a-fA-F]{6}$/.test(colorTxt.value)) colorSel.value = colorTxt.value; pintarMuestra(); });
      nombre.addEventListener('input', pintarMuestra);
      // El logo se achica en el navegador (hasta 480 x 160) y se guarda como PNG: pesa poco y no puede traer código.
      archivo.addEventListener('change', function () {
        var f = archivo.files && archivo.files[0]; errM.textContent = '';
        if (!f) return;
        if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { errM.textContent = 'El logo tiene que ser PNG, JPG o WEBP'; return; }
        var lector = new FileReader();
        lector.onload = function () {
          var img = new Image();
          img.onload = function () {
            var esc = Math.min(1, 480 / img.width, 160 / img.height);
            var cv = document.createElement('canvas');
            cv.width = Math.max(1, Math.round(img.width * esc)); cv.height = Math.max(1, Math.round(img.height * esc));
            cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
            logoNuevo = cv.toDataURL('image/png');
            pintarMuestra();
          };
          img.onerror = function () { errM.textContent = 'No pude abrir esa imagen'; };
          img.src = lector.result;
        };
        lector.readAsDataURL(f);
      });
      var sacar = h('button', { class: 'btn sec', type: 'button', text: 'Sacar logo', on: { click: function () { logoNuevo = ''; archivo.value = ''; pintarMuestra(); } } });
      var formMarca = h('form', { class: 'marca-form', on: { submit: function (ev) {
        ev.preventDefault(); errM.textContent = '';
        var cuerpo = { nombre: nombre.value, color: colorTxt.value.trim() };
        if (logoNuevo !== undefined) cuerpo.logo = logoNuevo;
        api('PUT', '/api/empresas/' + e.id + '/marca', cuerpo).then(function (r) {
          e.marca = r.marca; marca = r.marca || {}; logoNuevo = undefined; errM.textContent = '';
          okM.hidden = false; setTimeout(function () { okM.hidden = true; }, 2500); pintarMuestra(); alGuardar();
        }).catch(function (x) { errM.textContent = x.message; });
      } } }, [
        h('h3', { text: 'Marca de ' + e.nombre }),
        h('p', { class: 'nota', text: 'Es lo que ve la gente de ' + e.nombre + ' al entrar al panel y lo que sale en su informe del mes. Vacío = se ve como PC Workers.' }),
        h('label', { text: 'Nombre comercial' }), nombre,
        h('label', { text: 'Color principal' }), h('div', { class: 'marca-color' }, [colorSel, colorTxt]),
        h('label', { text: 'Logo (PNG, JPG o WEBP)' }), h('div', { class: 'marca-color' }, [archivo, sacar]),
        h('label', { text: 'Así se ve' }), muestra,
        h('button', { class: 'btn', type: 'submit', text: 'Guardar marca' }),
      ]);
      var okM = h('span', { class: 'nota bien', text: 'Guardado', hidden: true });
      formMarca.appendChild(okM); formMarca.appendChild(errM);

      var tope = function (v) { return v == null ? '' : String(v); };
      var planNom = h('input', { maxlength: 40, placeholder: 'Ej: Bot + CRM', value: e.plan_nombre || '' });
      var planBots = h('input', { type: 'number', min: 0, placeholder: 'Sin tope', value: tope(e.plan_bots) });
      var planUsu = h('input', { type: 'number', min: 0, placeholder: 'Sin tope', value: tope(e.plan_usuarios) });
      var planIa = h('input', { type: 'number', min: 0, placeholder: 'El general', value: tope(e.plan_ia_mes) });
      var usoP = h('p', { class: 'nota' });
      var errP = h('p', { class: 'error' });
      function pintarUso(u) {
        if (!u) return;
        var t = function (x) { return x.usados + (x.tope == null ? ' (sin tope)' : ' de ' + x.tope); };
        usoP.textContent = 'Hoy usa: ' + t(u.bots) + ' bots, ' + t(u.usuarios) + ' usuarios activos y ' + t(u.ia) + ' análisis del copiloto este mes.';
      }
      api('GET', '/api/plan?empresa=' + e.id).then(pintarUso).catch(function () {});
      var formPlan = h('form', { class: 'marca-form', on: { submit: function (ev) {
        ev.preventDefault(); errP.textContent = '';
        api('PUT', '/api/empresas/' + e.id + '/plan', { nombre: planNom.value, bots: planBots.value, usuarios: planUsu.value, ia_mes: planIa.value })
          .then(function (r) { pintarUso(r.uso); okP.hidden = false; setTimeout(function () { okP.hidden = true; }, 2500); alGuardar(); })
          .catch(function (x) { errP.textContent = x.message; });
      } } }, [
        h('h3', { text: 'Plan de ' + e.nombre }),
        h('p', { class: 'nota', text: 'Topes de lo que puede usar. Vacío = sin tope. Si llega al tope, el panel no deja sumar más y avisa.' }),
        h('label', { text: 'Nombre del plan' }), planNom,
        h('div', { class: 'grilla3' }, [
          h('div', {}, [h('label', { text: 'Bots' }), planBots]),
          h('div', {}, [h('label', { text: 'Usuarios activos' }), planUsu]),
          h('div', {}, [h('label', { text: 'Análisis de IA por mes' }), planIa]),
        ]),
        usoP,
        h('button', { class: 'btn', type: 'submit', text: 'Guardar plan' }),
      ]);
      var okP = h('span', { class: 'nota bien', text: 'Guardado', hidden: true });
      formPlan.appendChild(okP); formPlan.appendChild(errP);
      donde.appendChild(h('div', { class: 'marca-plan' }, [formMarca, formPlan,
        h('button', { class: 'btn sec cerrar', type: 'button', text: 'Cerrar', on: { click: function () { donde.textContent = ''; } } })]));
      pintarMuestra();
    }

    // Para el administrador de una empresa: lo que usa de su plan.
    function seccionPlan() {
      var box = h('div');
      cont.appendChild(h('h2', { text: 'Tu plan' })); cont.appendChild(box);
      return function () {
        return api('GET', '/api/plan').then(function (u) {
          box.textContent = '';
          var k = function (titulo, x, nota) {
            var lleno = x.tope != null && x.usados >= x.tope;
            return h('div', { class: 'kpi' }, [h('small', { text: titulo }), h('b', { text: x.tope == null ? String(x.usados) : x.usados + ' de ' + x.tope }),
              h('span', { class: 'nota ' + (lleno ? 'alerta' : ''), text: lleno ? 'llegaste al tope del plan' : nota })]);
          };
          if (u.plan) box.appendChild(h('p', { class: 'nota', text: 'Plan: ' + u.plan }));
          box.appendChild(h('div', { class: 'kpis' }, [k('Bots', u.bots, u.bots.tope == null ? 'sin tope' : ''), k('Usuarios activos', u.usuarios, u.usuarios.tope == null ? 'sin tope' : ''),
            k('Análisis de IA este mes', u.ia, 'del copiloto de la ficha')]));
        }).catch(function () { box.textContent = ''; });
      };
    }

    function selectorEmpresa() {
      var s = h('select', { 'aria-label': 'Empresa' }, [h('option', { value: '', text: 'Empresa…' })]);
      empresas.forEach(function (e) { s.appendChild(h('option', { value: e.id, text: e.nombre })); });
      return s;
    }

    function seccionBots() {
      var box = h('div');
      cont.appendChild(h('h2', { text: 'Bots (instancias de WhatsApp)' })); cont.appendChild(box);
      return function () {
        return api('GET', '/api/bots').then(function (l) {
          box.textContent = '';
          var t = h('table', {}, [h('tr', {}, [h('th', { text: 'Bot' }), h('th', { text: 'Empresa' }), h('th', { text: 'Instancia en Evolution' }), h('th')])]);
          l.forEach(function (b) {
            var acciones = b.fabrica ? [
              h('button', { class: 'btn sec', text: 'Probar', on: { click: function () { fabrica.probar(b); } } }),
              h('button', { class: 'btn sec', text: 'QR', on: { click: function () { fabrica.qr(b); } } }),
              h('button', { class: 'btn sec', text: 'Editar', on: { click: function () { fabrica.editar(b); } } }),
              h('button', { class: 'btn' + (b.modo_prueba ? '' : ' sec'), text: b.modo_prueba ? 'Pasar a producción' : 'Volver a prueba', on: { click: function () {
                var msg = b.modo_prueba ? '¿Pasar ' + b.nombre + ' a producción? Va a empezar a contestarle a TODOS los clientes.' : '¿Volver ' + b.nombre + ' a modo prueba? Solo le va a contestar al número de prueba.';
                if (confirm(msg)) api('PUT', '/api/fabrica/' + b.id, { modo_prueba: !b.modo_prueba }).then(recargarTodo).catch(function (x) { alert(x.message); });
              } } }),
              h('button', { class: 'btn peligro', text: 'Eliminar', on: { click: function () {
                if (confirm('¿Eliminar ' + b.nombre + ' por completo? Se borra el workflow de n8n y se desconecta el WhatsApp. No se puede deshacer.'))
                  api('DELETE', '/api/fabrica/' + b.id).then(function (r) { if (r.avisos && r.avisos.length) alert('Ojo: ' + r.avisos.join(' · ')); recargarTodo(); });
              } } }),
            ] : [h('button', { class: 'btn peligro', text: 'Quitar del CRM', on: { click: function () {
                if (confirm('¿Quitar ' + b.nombre + ' del CRM? El bot sigue andando en WhatsApp.')) api('DELETE', '/api/bots/' + b.id).then(recargarTodo);
              } } })];
            t.appendChild(h('tr', {}, [h('td', {}, [b.nombre, b.fabrica ? h('span', { class: 'tag' + (b.modo_prueba ? ' prueba' : ' ok'), text: b.modo_prueba ? 'En prueba' : 'En producción' }) : null]),
              h('td', { text: b.empresa }), h('td', { text: b.instancia }), h('td', { class: 'acciones' }, acciones)]));
          });
          if (!l.length) t.appendChild(h('tr', {}, [h('td', { colspan: 4, text: 'Todavía no hay bots cargados.' })]));
          box.appendChild(t);
          var nom = h('input', { placeholder: 'Nombre (ej: Mateo)' });
          var inst = h('input', { placeholder: 'Instancia (ej: pcworkers)' });
          var emp = selectorEmpresa();
          var err = h('p', { class: 'error' });
          box.appendChild(h('form', { class: 'form', on: { submit: function (ev) {
            ev.preventDefault(); err.textContent = '';
            api('POST', '/api/bots', { nombre: nom.value, instancia: inst.value, empresa_id: Number(emp.value) })
              .then(recargarTodo).catch(function (x) { err.textContent = x.message; });
          } } }, [nom, inst, emp, h('button', { class: 'btn', type: 'submit', text: 'Agregar bot existente' })]));
          box.appendChild(err);
        });
      };
    }

    function seccionUsuarios() {
      var box = h('div');
      cont.appendChild(h('h2', { text: 'Usuarios' })); cont.appendChild(box);
      return function () {
        return api('GET', '/api/usuarios').then(function (l) {
          box.textContent = '';
          var aviso = h('div');
          var t = h('table', {}, [h('tr', {}, [h('th', { text: 'Nombre' }), h('th', { text: 'Email' }), esSuper ? h('th', { text: 'Empresa' }) : null, h('th', { text: 'Rol' }), h('th', { text: 'Estado' }), h('th')])]);
          l.forEach(function (u) {
            var editable = u.rol !== 'superadmin' && u.id !== yo.id;
            t.appendChild(h('tr', {}, [h('td', { text: u.nombre }), h('td', { text: u.email }), esSuper ? h('td', { text: u.empresa || '—' }) : null,
              h('td', { text: { superadmin: 'Admin general', admin: 'Administrador', agente: 'Agente' }[u.rol] }),
              h('td', {}, [h('span', { class: 'tag' + (u.activo ? '' : ' off'), text: u.activo ? 'Activo' : 'Bloqueado' })]),
              h('td', {}, editable ? [
                h('button', { class: 'btn sec', text: u.activo ? 'Bloquear' : 'Activar', on: { click: function () { api('PATCH', '/api/usuarios/' + u.id, { activo: !u.activo }).then(recargarTodo); } } }),
                h('button', { class: 'btn sec', text: 'Nueva contraseña', on: { click: function () {
                  if (confirm('¿Generar una contraseña temporal para ' + u.email + '?')) api('POST', '/api/usuarios/' + u.id + '/reiniciar-clave').then(function (r) { mostrarClave(aviso, u.email, r.claveTemporal); });
                } } }),
              ] : [])]));
          });
          box.appendChild(t);
          box.appendChild(aviso);
          var nom = h('input', { placeholder: 'Nombre' });
          var em = h('input', { type: 'email', placeholder: 'Email' });
          var rol = h('select', {}, [h('option', { value: 'agente', text: 'Agente' }), h('option', { value: 'admin', text: 'Administrador' })]);
          var emp = esSuper ? selectorEmpresa() : null;
          var err = h('p', { class: 'error' });
          box.appendChild(h('form', { class: 'form', on: { submit: function (ev) {
            ev.preventDefault(); err.textContent = '';
            api('POST', '/api/usuarios', { nombre: nom.value, email: em.value, rol: rol.value, empresa_id: emp ? Number(emp.value) : undefined })
              .then(function (r) { var mail = em.value; recargarTodo().then(function () { mostrarClave(cont.querySelector('#avisoU'), mail, r.claveTemporal); }); })
              .catch(function (x) { err.textContent = x.message; });
          } } }, [nom, em, rol, emp, h('button', { class: 'btn', type: 'submit', text: 'Agregar usuario' })]));
          box.appendChild(err);
          box.appendChild(h('div', { id: 'avisoU' }));
        });
      };
    }

    // ---------- Conexión del WhatsApp de cada bot (también Lara y Mateo, que no son de la fábrica) ----------
    // Si un bot se desvincula, el administrador lo vuelve a conectar desde acá: con el QR o con un código.
    // Nunca desconecta ni borra nada, y si el WhatsApp está conectado no genera códigos.
    var ESTADO_NOMBRE = { open: 'Conectado', connecting: 'Esperando vinculación', close: 'Desconectado' };
    function seccionConexion() {
      var box = h('div');
      var panelCon = h('div');
      cont.appendChild(h('h2', { text: 'Conexión de WhatsApp' }));
      cont.appendChild(h('p', { class: 'nota', text: 'Si un bot aparece desconectado, tocá Reconectar y vinculá el WhatsApp del bot de nuevo. No se pierde ninguna charla.' }));
      cont.appendChild(box); cont.appendChild(panelCon);
      var tCon = null;
      function parar() { if (tCon) { clearInterval(tCon); tCon = null; } }

      function reconectar(b, alTerminar) {
        parar();
        panelCon.textContent = '';
        var caja = h('div', { class: 'qr conexion' });
        var cuerpo = h('div');
        var err = h('p', { class: 'error' });
        var bQr = h('button', { class: 'btn sec', type: 'button', text: 'Mostrar QR' });
        var bCod = h('button', { class: 'btn sec', type: 'button', text: 'Usar código de vinculación' });
        var bCerrar = h('button', { class: 'btn sec chico', type: 'button', text: 'Cerrar', on: { click: function () { parar(); panelCon.textContent = ''; } } });
        caja.appendChild(h('div', { class: 'cli-card-cab' }, [h('h3', { text: 'Reconectar ' + b.nombre }), h('span', { class: 'espacio' }), bCerrar]));
        caja.appendChild(h('p', { text: 'En el celular que tiene el WhatsApp del bot: WhatsApp → Dispositivos vinculados → Vincular un dispositivo. Elegí una forma:' }));
        caja.appendChild(h('div', { class: 'acciones' }, [bQr, bCod]));
        caja.appendChild(err); caja.appendChild(cuerpo);
        panelCon.appendChild(caja);
        panelCon.scrollIntoView({ behavior: 'smooth' });

        function conectado() {
          parar();
          cuerpo.textContent = ''; err.textContent = '';
          bQr.hidden = true; bCod.hidden = true;
          cuerpo.appendChild(h('div', { class: 'aviso', text: '✅ El WhatsApp de ' + b.nombre + ' quedó conectado. Ya puede contestar de nuevo.' }));
          if (alTerminar) alTerminar();
        }
        function vigilar(cada, fn) { parar(); var vueltas = 0; tCon = setInterval(function () {
          if (!document.body.contains(caja) || ++vueltas > 50) { parar(); return; } fn(); }, cada); }

        bQr.addEventListener('click', function () {
          err.textContent = ''; cuerpo.textContent = '';
          cuerpo.appendChild(h('p', { text: 'Generando el QR…' }));
          function mirar() {
            api('GET', '/api/bots/' + b.id + '/qr').then(function (r) {
              if (r.estado === 'open') return conectado();
              cuerpo.textContent = '';
              cuerpo.appendChild(h('p', { text: 'Escaneá este código con el celular del bot. Se renueva solo.' }));
              if (r.qr) cuerpo.appendChild(h('img', { src: r.qr, alt: 'Código QR para vincular WhatsApp', width: 260, height: 260 }));
              else cuerpo.appendChild(h('p', { text: 'Todavía no hay código. Esperá unos segundos…' }));
            }).catch(function (x) { err.textContent = x.message; });
          }
          mirar(); vigilar(6000, mirar);
        });

        bCod.addEventListener('click', function () {
          err.textContent = ''; cuerpo.textContent = '';
          cuerpo.appendChild(h('p', { text: 'Pidiendo el código…' }));
          api('POST', '/api/bots/' + b.id + '/codigo').then(function (r) {
            if (r.estado === 'open') return conectado();
            cuerpo.textContent = '';
            cuerpo.appendChild(h('p', { text: 'En el celular del bot (el número que termina en ' + r.terminaEn + '): Vincular un dispositivo → Vincular con el número de teléfono, y escribí este código:' }));
            cuerpo.appendChild(h('p', { class: 'codigo-vinc', text: r.codigo.replace(/^(.{4})(.{4})$/, '$1-$2') }));
            cuerpo.appendChild(h('p', { class: 'nota', text: 'Vence en un par de minutos. Si vence, podés pedir otro.' }));
            vigilar(5000, function () {
              api('GET', '/api/bots/' + b.id + '/conexion').then(function (c) { if (c.estado === 'open') conectado(); }).catch(function () {});
            });
          }).catch(function (x) { cuerpo.textContent = ''; err.textContent = x.message; });
        });
      }

      return function () {
        return api('GET', '/api/bots').then(function (l) {
          box.textContent = '';
          if (!l.length) { box.appendChild(h('p', { class: 'nota', text: 'Todavía no hay bots cargados.' })); return; }
          var t = h('table', {}, [h('tr', {}, [h('th', { text: 'Bot' }), esSuper ? h('th', { text: 'Empresa' }) : null, h('th', { text: 'WhatsApp' }), h('th')])]);
          l.forEach(function (b) {
            var estado = h('span', { class: 'tag', text: 'Revisando…' });
            var acc = h('td', { class: 'acciones' });
            t.appendChild(h('tr', {}, [h('td', { text: b.nombre }), esSuper ? h('td', { text: b.empresa }) : null, h('td', {}, [estado]), acc]));
            function revisar() {
              return api('GET', '/api/bots/' + b.id + '/conexion').then(function (c) {
                var ok = c.estado === 'open';
                estado.textContent = (ESTADO_NOMBRE[c.estado] || c.estado) + (c.terminaEn ? ' · termina en ' + c.terminaEn : '');
                estado.className = 'tag ' + (ok ? 'ok' : 'off');
                acc.textContent = '';
                if (!ok) acc.appendChild(h('button', { class: 'btn', text: 'Reconectar', on: { click: function () { reconectar(b, revisar); } } }));
              }).catch(function (x) { estado.textContent = 'No pude ver el estado'; estado.className = 'tag off'; estado.title = x.message; });
            }
            revisar();
          });
          box.appendChild(t);
        });
      };
    }

    // ---------- Números del equipo: el copiloto no los analiza y no salen en Clientes ----------
    function seccionEquipo() {
      var box = h('div');
      cont.appendChild(h('h2', { text: 'Números del equipo' }));
      cont.appendChild(h('p', { class: 'nota', text: 'Cargá los WhatsApp del dueño, de los empleados y de prueba. Sus charlas no aparecen en Clientes y el copiloto no las analiza. Los números de los bots se excluyen solos.' }));
      cont.appendChild(box);
      var fmtTel = function (t) { return String(t).replace(/^(\d{2})(\d{4})(\d{4})$/, '$1 $2-$3'); };
      return function () {
        return api('GET', '/api/equipo').then(function (r) {
          box.textContent = '';
          var t = h('table', {}, [h('tr', {}, [h('th', { text: 'De quién' }), h('th', { text: 'Número' }), h('th', { text: 'Vale para' }), h('th')])]);
          r.numeros.forEach(function (n) {
            t.appendChild(h('tr', {}, [h('td', { text: n.nombre }), h('td', { text: fmtTel(n.tel) }), h('td', { text: n.global ? 'Todas las empresas' : n.empresa }),
              h('td', { class: 'acciones' }, n.editable ? [h('button', { class: 'btn sec', text: 'Quitar', on: { click: function () {
                if (confirm('¿Quitar el número de ' + n.nombre + '? Sus charlas van a volver a aparecer en Clientes.')) api('DELETE', '/api/equipo/' + n.id).then(recargarTodo);
              } } })] : [])]));
          });
          r.bots.forEach(function (x) {
            t.appendChild(h('tr', { class: 'auto' }, [h('td', { text: 'WhatsApp del bot (' + x.instancia + ')' }), h('td', { text: fmtTel(x.tel) }), h('td', { text: 'Automático' }), h('td')]));
          });
          if (!r.numeros.length && !r.bots.length) t.appendChild(h('tr', {}, [h('td', { colspan: 4, text: 'Todavía no hay números cargados.' })]));
          box.appendChild(t);
          var num = h('input', { placeholder: 'Número (ej: 11 5384-5275)', inputmode: 'tel' });
          var nom = h('input', { placeholder: 'De quién es (ej: Hernán)' });
          var emp = null;
          if (esSuper) {
            emp = h('select', { 'aria-label': 'Empresa' }, [h('option', { value: '', text: 'Todas las empresas' })]);
            empresas.forEach(function (e) { emp.appendChild(h('option', { value: e.id, text: e.nombre })); });
          }
          var err = h('p', { class: 'error' });
          box.appendChild(h('form', { class: 'form', on: { submit: function (ev) {
            ev.preventDefault(); err.textContent = '';
            api('POST', '/api/equipo', { numero: num.value, nombre: nom.value, empresa_id: emp && emp.value ? Number(emp.value) : null })
              .then(recargarTodo).catch(function (x) { err.textContent = x.message; });
          } } }, [num, nom, emp, h('button', { class: 'btn', type: 'submit', text: 'Agregar número' })]));
          box.appendChild(err);
        });
      };
    }


    // ---------- Seguimientos y alertas: cliente caliente sin respuesta y parte diario por WhatsApp ----------
    function seccionAlertas() {
      var box = h('div', { class: 'alertas-cfg' });
      cont.appendChild(h('h2', { text: 'Alertas y parte diario' }));
      cont.appendChild(box);
      return function () {
        return Promise.all([api('GET', '/api/ajustes/seguimientos'), api('GET', '/api/bots')]).then(function (rs) {
          var cfg = rs[0], bots = rs[1];
          box.textContent = '';
          var err = h('p', { class: 'error' }), msj = h('p', { class: 'nota' });
          var calAct = h('input', { type: 'checkbox' }); calAct.checked = cfg.calientes.activo;
          var calHoras = h('input', { type: 'number', min: '1', max: '72', step: '1', value: String(cfg.calientes.horas), class: 'corto' });
          var parAct = h('input', { type: 'checkbox' }); parAct.checked = cfg.parte.activo;
          var parNum = h('input', { inputmode: 'tel', placeholder: 'Ej: 11 5384-5275', value: cfg.parte.numero ? '+' + cfg.parte.numero : '' });
          var parBot = h('select', {}, [h('option', { value: '', text: 'Elegí el bot que lo manda' })]
            .concat(bots.map(function (b) { return h('option', { value: b.id, text: b.nombre + ' · ' + b.empresa }); })));
          parBot.value = cfg.parte.botId ? String(cfg.parte.botId) : '';
          var parHora = h('input', { type: 'time', value: cfg.parte.hora, class: 'corto' });
          var vista = h('pre', { class: 'parte-vista', hidden: true });
          function cuerpo() {
            return { calientes: { activo: calAct.checked, horas: Number(calHoras.value) },
              parte: { activo: parAct.checked, numero: parNum.value, botId: parBot.value ? Number(parBot.value) : null, hora: parHora.value } };
          }
          var guardar = h('button', { class: 'btn', type: 'submit', text: 'Guardar' });
          var ver = h('button', { class: 'btn sec', type: 'button', text: 'Ver cómo queda el parte', on: { click: function () {
            ver.disabled = true; err.textContent = '';
            api('POST', '/api/ajustes/parte/vista-previa').then(function (r) { vista.textContent = r.texto; vista.hidden = false; })
              .catch(function (x) { err.textContent = x.message; }).finally(function () { ver.disabled = false; });
          } } });
          var probar = h('button', { class: 'btn sec', type: 'button', text: 'Mandarlo ahora', on: { click: function () {
            if (!window.confirm('Se manda el parte ahora por WhatsApp al número guardado. ¿Sigo?')) return;
            probar.disabled = true; err.textContent = '';
            api('POST', '/api/ajustes/parte/probar').then(function (r) { msj.className = 'nota bien'; msj.textContent = 'Listo: salió por ' + r.bot + '.'; })
              .catch(function (x) { err.textContent = x.message; }).finally(function () { probar.disabled = false; });
          } } });
          box.appendChild(h('form', { class: 'cli-card', on: { submit: function (e) {
            e.preventDefault(); err.textContent = ''; msj.className = 'nota'; msj.textContent = 'Guardando…'; guardar.disabled = true;
            api('PUT', '/api/ajustes/seguimientos', cuerpo()).then(function (r) {
              msj.className = 'nota bien'; msj.textContent = 'Guardado.';
              parNum.value = r.parte.numero ? '+' + r.parte.numero : '';
            }).catch(function (x) { msj.textContent = ''; err.textContent = x.message; }).finally(function () { guardar.disabled = false; });
          } } }, [
            h('h3', { text: 'Cliente caliente sin respuesta' }),
            h('p', { class: 'nota', text: 'Avisa al celu del equipo (push) cuando un cliente que la IA marcó caliente, o que está en negociación, escribió por WhatsApp y nadie le contesta, o tiene una gestión abierta que nadie tomó. Avisa una vez por espera, de 8 a 22 hs.' }),
            h('label', { class: 'check' }, [calAct, ' Avisar']),
            h('label', { class: 'campo' }, ['Avisar después de (horas sin respuesta)', calHoras]),
            h('h3', { text: 'Parte diario por WhatsApp' }),
            h('p', { class: 'nota', text: 'Una vez por día, a la hora elegida, sale un mensaje con los seguimientos vencidos y de hoy, los calientes que esperan, las gestiones sin resolver y cómo va el embudo de cada empresa. Lo manda el WhatsApp del bot que elijas; si le contestás, le estás escribiendo a ese bot.' }),
            h('label', { class: 'check' }, [parAct, ' Mandar el parte todos los días']),
            h('label', { class: 'campo' }, ['A qué número', parNum]),
            h('label', { class: 'campo' }, ['Desde qué bot', parBot]),
            h('label', { class: 'campo' }, ['A qué hora', parHora]),
            cfg.parte.ultimo ? h('p', { class: 'nota chica', text: 'Último parte: ' + cfg.parte.ultimo.split('-').reverse().join('/') + '.' }) : null,
            h('div', { class: 'botones' }, [guardar, ver, probar]),
            msj, err, vista,
          ]));
        });
      };
    }

    // ---------- Fábrica de bots ----------
    function seccionFabrica() {
      var box = h('div');
      cont.appendChild(h('h2', { text: 'Fábrica de bots' })); cont.appendChild(box);
      var editando = null; // bot que se está editando, o null si es uno nuevo
      var campos = {};
      var err = h('p', { class: 'error' });
      var vista = h('pre', { class: 'prompt', hidden: true });
      var panelQr = h('div');
      var avisoMotor = h('div', { class: 'aviso', hidden: true, text: 'Este bot se armó con la fábrica anterior: el menú, las áreas y el catálogo no se aplican. El resto se guarda igual.' });
      // Vista del menú tal como le llega al cliente por WhatsApp (misma regla que el servidor).
      var menuPrevia = h('div', { class: 'menu-previa' });
      var EMOJIS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
      function opcionesMenu(t) {
        return String(t || '').split(/\r?\n/).map(function (l) { return l.trim().replace(/^(\d{1,2}\s*[.)\-:]?|[0-9]\uFE0F?\u20E3|🔟)\s*/u, '').replace(/^\*+|\*+$/g, '').trim(); }).filter(Boolean);
      }
      function pintarMenu() {
        if (!campos.menu_opciones) return;
        var ops = opcionesMenu(campos.menu_opciones.value).slice(0, 10);
        var usted = campos.tratamiento && campos.tratamiento.value === 'usted';
        if (!ops.some(function (o) { return /persona|asesor|humano|vendedor|operador|alguien/i.test(o.normalize('NFD').replace(/[\u0300-\u036f]/g, '')); })) ops.splice(Math.min(ops.length, 9), 0, 'Hablar con una persona');
        menuPrevia.textContent = '';
        menuPrevia.appendChild(h('small', { text: 'Así ve el menú el cliente' }));
        var b = h('div', { class: 'burbuja bot' });
        b.appendChild(h('span', { text: usted ? '¿En qué lo puedo ayudar? Responda con el número de la opción:' : '¿En qué te puedo ayudar? Respondé con el número de la opción:' }));
        ops.slice(0, 10).forEach(function (o, i) { b.appendChild(h('span', {}, [EMOJIS[i] + ' ', h('b', { text: o })])); });
        b.appendChild(h('em', { text: usted ? 'Escriba 0 para volver a este menú.' : 'Escribí 0 para volver a este menú.' }));
        menuPrevia.appendChild(b);
      }
      function campo(clave, etiqueta, opciones) {
        opciones = opciones || {};
        var el;
        if (opciones.select) {
          el = h('select', {}, opciones.select.map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
        } else if (opciones.largo) {
          el = h('textarea', { rows: opciones.largo, placeholder: opciones.ph || '' });
        } else {
          el = h('input', { placeholder: opciones.ph || '' });
        }
        campos[clave] = el;
        return h('label', { class: 'campo' + (opciones.ancho ? ' ancho' : '') }, [h('span', { text: etiqueta }), el]);
      }
      function datos() {
        var d = {};
        ['nombre_bot', 'negocio', 'rubro', 'tratamiento', 'tono', 'menu_opciones', 'areas', 'horarios', 'direccion', 'envios', 'pagos', 'productos', 'faq', 'derivar_cuando', 'numero_avisos', 'extra', 'prefijo_gestion', 'catalogo_url']
          .forEach(function (k) { d[k] = campos[k].value; });
        return d;
      }
      function llenar(d) {
        Object.keys(campos).forEach(function (k) { if (d[k] != null) campos[k].value = d[k]; });
        pintarMenu();
      }
      var empSel; var inst = h('input', { placeholder: 'ej: donpepe' }); var prueba = h('input', { placeholder: '5491112345678' });
      var titulo = h('h3', { text: 'Bot nuevo' });
      var botonCrear = h('button', { class: 'btn', type: 'submit', text: 'Crear bot (queda en modo prueba)' });
      var botonCancelar = h('button', { class: 'btn sec', type: 'button', text: 'Cancelar edición', hidden: true, on: { click: function () { nuevo(); } } });
      var filaInstancia = h('div', { class: 'grilla' });
      var form = h('form', { class: 'fabrica', on: { submit: function (ev) {
        ev.preventDefault(); err.textContent = ''; botonCrear.disabled = true;
        var p = editando
          ? api('PUT', '/api/fabrica/' + editando.id, { datos: datos(), catalogo: campos.catalogo.value, numero_prueba: prueba.value })
          : api('POST', '/api/fabrica', { empresa_id: Number(empSel.value), instancia: inst.value, numero_prueba: prueba.value, datos: datos(), catalogo: campos.catalogo.value });
        p.then(function (r) {
          var era = editando; nuevo();
          return recargarTodo().then(function () {
            if (!era) mostrarQr({ id: r.id, nombre: 'el bot nuevo' });
            else panelQr.textContent = '', panelQr.appendChild(h('div', { class: 'aviso', text: 'Listo: ' + era.nombre + ' quedó actualizado.' }));
          });
        }).catch(function (x) { err.textContent = x.message; }).finally(function () { botonCrear.disabled = false; });
      } } });

      function nuevo() {
        editando = null; form.reset(); titulo.textContent = 'Bot nuevo';
        botonCrear.textContent = 'Crear bot (queda en modo prueba)'; botonCancelar.hidden = true;
        filaInstancia.hidden = false; vista.hidden = true; avisoMotor.hidden = true; pintarMenu();
      }
      function editar(b) {
        editando = b; nuevo(); editando = b;
        titulo.textContent = 'Editando ' + b.nombre; botonCrear.textContent = 'Guardar cambios';
        botonCancelar.hidden = false; filaInstancia.hidden = true;
        prueba.value = b.numero_prueba || '';
        form.scrollIntoView({ behavior: 'smooth' });
        // El catálogo pegado no viene en la lista de bots: se pide aparte.
        api('GET', '/api/fabrica/' + b.id).then(function (r) {
          if (editando !== b) return;
          llenar(r.datos || {}); campos.catalogo.value = r.catalogo || '';
          avisoMotor.hidden = r.motor === 'plantilla';
        }).catch(function (x) { err.textContent = x.message; });
      }
      // ---- Probar el bot desde el panel (sin WhatsApp) ----
      var panelPrueba = h('div');
      function probar(b) {
        panelPrueba.textContent = '';
        var sesion = 'p' + Date.now().toString(36);
        var charla = h('div', { class: 'prueba-charla', 'aria-live': 'polite' });
        var entrada = h('input', { placeholder: 'Escribile como si fueras un cliente…', maxlength: 2000 });
        var enviar = h('button', { class: 'btn', type: 'submit', text: 'Enviar' });
        function burbuja(quien, texto, nota) {
          charla.appendChild(h('div', { class: 'burbuja ' + quien }, [h('span', { text: texto }), nota ? h('small', { text: nota }) : null]));
          charla.scrollTop = charla.scrollHeight;
        }
        var form = h('form', { class: 'prueba-form', on: { submit: function (ev) {
          ev.preventDefault();
          var texto = entrada.value.trim(); if (!texto) return;
          burbuja('yo', texto); entrada.value = ''; enviar.disabled = true;
          var escribiendo = h('div', { class: 'burbuja bot', text: 'Escribiendo…' }); charla.appendChild(escribiendo);
          api('POST', '/api/fabrica/' + b.id + '/probar', { texto: texto, sesion: sesion }).then(function (r) {
            escribiendo.remove();
            var mensajes = r.mensajes && r.mensajes.length ? r.mensajes : [r.reply];
            var nota = !r.derivar ? null : r.mensajes
              ? 'Acá pasaría a una persona (área: ' + (r.motivo || 'general').replace(/_/g, ' ') + ')' + (r.numero_gestion ? '. Gestión de prueba ' + r.numero_gestion + ', no gasta numeración.' : '.')
              : 'Acá pasaría a una persona (' + (r.motivo || 'consulta') + '): ' + r.resumen + '. En WhatsApp el cliente recibe además su número de gestión.';
            mensajes.forEach(function (m, i) { burbuja('bot', m, i === mensajes.length - 1 ? nota : null); });
          }).catch(function (x) { escribiendo.remove(); burbuja('error', x.message); })
            .finally(function () { enviar.disabled = false; entrada.focus(); });
        } } }, [entrada, enviar]);
        panelPrueba.appendChild(h('div', { class: 'fabrica prueba' }, [
          h('div', { class: 'res-cab' }, [h('h3', { text: 'Probar a ' + b.nombre }), h('div', { class: 'res-acc' }, [
            h('button', { class: 'btn sec chico', type: 'button', text: 'Empezar de nuevo', on: { click: function () { probar(b); } } }),
            h('button', { class: 'btn sec chico', type: 'button', text: 'Cerrar', on: { click: function () { panelPrueba.textContent = ''; } } }),
          ])]),
          h('p', { class: 'nota', text: 'Charlá con el bot como un cliente. No sale nada por WhatsApp ni avisa al equipo; si deriva, la gestión sale como de prueba. Si algo no te gusta, tocá Editar, corregí el formulario y volvé a probar.' }),
          charla, form,
        ]));
        panelPrueba.scrollIntoView({ behavior: 'smooth' });
        entrada.focus();
      }

      var tQr = null;
      function mostrarQr(b) {
        if (tQr) clearInterval(tQr);
        panelQr.textContent = '';
        var caja = h('div', { class: 'qr' }, [h('p', { text: 'Conectando ' + b.nombre + '…' })]);
        panelQr.appendChild(caja);
        panelQr.scrollIntoView({ behavior: 'smooth' });
        var vueltas = 0;
        function mirar() {
          if (!document.body.contains(caja) || ++vueltas > 60) { clearInterval(tQr); return; }
          api('GET', '/api/bots/' + b.id + '/qr').then(function (r) {
            caja.textContent = '';
            if (r.estado === 'open') {
              clearInterval(tQr);
              caja.appendChild(h('div', { class: 'aviso', text: '✅ WhatsApp conectado. El bot está en modo prueba: escribile desde el número de prueba. Cuando esté bien, tocá "Pasar a producción".' }));
              caja.appendChild(h('button', { class: 'btn sec', type: 'button', text: 'Probar acá en el panel', on: { click: function () { probar(b); } } }));
              return;
            }
            caja.appendChild(h('p', { text: 'Antes de conectar el WhatsApp podés probarlo acá: ' }, [h('button', { class: 'btn sec chico', type: 'button', text: 'Probar en el panel', on: { click: function () { probar(b); } } })]));
            caja.appendChild(h('p', { text: 'Para conectarlo, en el celular del negocio: WhatsApp → Dispositivos vinculados → Vincular un dispositivo, y escaneá este código. Se renueva solo.' }));
            if (r.qr) caja.appendChild(h('img', { src: r.qr, alt: 'Código QR para vincular WhatsApp', width: 260, height: 260 }));
            else caja.appendChild(h('p', { text: 'Todavía no hay código. Esperá unos segundos…' }));
            if (r.codigo) caja.appendChild(h('p', { text: 'O vinculá con el código: ' + r.codigo }));
          }).catch(function (x) { caja.textContent = ''; caja.appendChild(h('p', { class: 'error', text: x.message })); });
        }
        mirar(); tQr = setInterval(mirar, 6000);
      }

      var cargado = false;
      function cargar() {
        empSel = selectorEmpresa();
        if (cargado) { var viejo = filaInstancia.querySelector('select'); if (viejo) viejo.replaceWith(empSel); return Promise.resolve(); }
        cargado = true;
        return Promise.all([api('GET', '/api/fabrica/estado'), api('GET', '/api/fabrica/plantillas').catch(function () { return []; })]).then(function (rs) {
          var est = rs[0], plantillas = rs[1];
          box.textContent = '';
          if (est.falta.length) box.appendChild(h('div', { class: 'aviso', text: 'Para crear bots falta configurar: ' + est.falta.join(', ') + '.' }));
          var selPlantilla = h('select', { 'aria-label': 'Plantilla' }, [h('option', { value: '', text: 'Elegí un rubro para arrancar…' })]
            .concat(plantillas.map(function (p) { return h('option', { value: p.id, text: p.nombre }); })));
          selPlantilla.addEventListener('change', function () {
            var p = plantillas.filter(function (x) { return x.id === selPlantilla.value; })[0];
            if (!p) return;
            var lleno = Object.keys(p.datos).some(function (k) { return campos[k] && campos[k].value.trim() && campos[k].value !== p.datos[k]; });
            if (lleno && !confirm('La plantilla reemplaza lo que ya escribiste en esos campos. ¿Seguimos?')) { selPlantilla.value = ''; return; }
            llenar(p.datos);
            err.textContent = 'Completá todo lo que dice [completar: …]. Hasta que no quede ninguno, el bot no se puede crear.';
          });
          var filaPlantilla = h('label', { class: 'campo plantilla' }, [h('span', { text: 'Plantilla por rubro (opcional)' }), selPlantilla]);
          filaInstancia.appendChild(h('label', { class: 'campo' }, [h('span', { text: 'Empresa' }), empSel]));
          filaInstancia.appendChild(h('label', { class: 'campo' }, [h('span', { text: 'Instancia (sin espacios)' }), inst]));
          var grilla = h('div', { class: 'grilla' }, [
            h('label', { class: 'campo' }, [h('span', { text: 'Número que prueba el bot' }), prueba]),
            campo('nombre_bot', 'Nombre del bot', { ph: 'ej: Sofi' }),
            campo('negocio', 'Nombre del negocio', { ph: 'ej: Ferretería Don Pepe' }),
            campo('numero_avisos', 'WhatsApp para avisos de derivación', { ph: '5491112345678 (opcional)' }),
            campo('prefijo_gestion', 'Prefijo de los números de gestión', { ph: 'Vacío = iniciales del negocio (ej: FDP-1001)' }),
            campo('tratamiento', 'Trato', { select: [['vos', 'De vos'], ['usted', 'De usted']] }),
            campo('tono', 'Tono', { select: [['cercano', 'Cercano'], ['profesional', 'Profesional']] }),
            campo('rubro', '¿Qué hace el negocio?', { largo: 2, ancho: true, ph: 'Una o dos líneas: qué vende, dónde, para quién.' }),
            campo('menu_opciones', 'Opciones del menú (una por renglón)', { largo: 5, ph: 'Productos y precios\nHorarios y ubicación\nEstado de mi gestión\n(Hablar con una persona se agrega sola)' }),
            menuPrevia,
            campo('areas', 'Áreas a las que deriva (una por renglón)', { largo: 3, ancho: true, ph: 'Ventas\nSoporte técnico\n(cada una da número de gestión; "Atención general" se agrega sola)' }),
            campo('horarios', 'Horarios', { largo: 2 }),
            campo('direccion', 'Dirección y zona', { largo: 2 }),
            campo('envios', 'Envíos y entregas', { largo: 2 }),
            campo('pagos', 'Medios de pago', { largo: 2 }),
            campo('productos', 'Servicios y precios fijos (texto)', { largo: 4, ancho: true, ph: 'Lo que no esté en este campo ni en el catálogo, el bot no lo inventa: deriva.' }),
            campo('catalogo', 'Catálogo (opcional): un producto por renglón', { largo: 8, ancho: true, ph: 'Producto | precio | precio anterior | stock | categoría\nLátex interior 20 L | 58.900 | 62.000 | sí | pinturas\nMartillo carpintero | 12.500\nTaladro 13 mm | consultar | | sin stock\n\nTambién sirve "Martillo $12.500". El bot solo lee los productos que coinciden con cada mensaje.' }),
            campo('catalogo_url', 'O link a un catálogo JSON (en vez de pegarlo)', { ancho: true, ph: 'https://… (formato { productos: [ { n, p, o, s, c } ] }, como Universo Colón)' }),
            campo('faq', 'Preguntas frecuentes', { largo: 5, ancho: true }),
            campo('derivar_cuando', '¿Cuándo pasar a una persona?', { largo: 2, ancho: true, ph: 'Vacío = reclamos, presupuestos especiales o si piden hablar con alguien.' }),
            campo('extra', 'Indicaciones extra', { largo: 3, ancho: true }),
          ]);
          campos.menu_opciones.addEventListener('input', pintarMenu);
          campos.tratamiento.addEventListener('change', pintarMenu);
          pintarMenu();
          form.appendChild(titulo);
          form.appendChild(avisoMotor);
          form.appendChild(filaPlantilla);
          form.appendChild(filaInstancia);
          form.appendChild(grilla);
          form.appendChild(h('div', { class: 'botones' }, [
            botonCrear,
            h('button', { class: 'btn sec', type: 'button', text: 'Ver qué va a leer el bot', on: { click: function () {
              err.textContent = '';
              api('POST', '/api/fabrica/vista-previa', { datos: datos(), catalogo: campos.catalogo.value })
                .then(function (r) {
                  var extra = '';
                  if (r.catalogo) {
                    extra = '\n\n— PRIMEROS PRODUCTOS DEL CATÁLOGO —\n' + r.catalogo.muestra.map(function (p) {
                      return '- ' + p.n + ' | ' + (p.p > 0 ? '$ ' + Math.round(p.p).toLocaleString('es-AR') : 'consultar precio') + (p.s === false ? ' | sin stock' : '');
                    }).join('\n') + (r.catalogo.descartados ? '\n(' + r.catalogo.descartados + ' renglones no se entendieron)' : '');
                  }
                  vista.textContent = r.prompt + extra; vista.hidden = false;
                }).catch(function (x) { err.textContent = x.message; });
            } } }),
            botonCancelar,
          ]));
          form.appendChild(err);
          form.appendChild(vista);
          box.appendChild(form);
          box.appendChild(panelQr);
          box.appendChild(panelPrueba);
        });
      }
      return { cargar: cargar, editar: editar, qr: mostrarQr, probar: probar };
    }

    var cargarPlan = !esSuper && yo.rol === 'admin' ? seccionPlan() : null;
    var cargarCon = seccionConexion();
    var cargarEmp = esSuper ? seccionEmpresas() : null;
    var cargarBots = esSuper ? seccionBots() : null;
    var fabrica = esSuper ? seccionFabrica() : null;
    var cargarUsu = seccionUsuarios();
    var cargarEq = seccionEquipo();
    var cargarAlertas = esSuper ? seccionAlertas() : null;
    function recargarTodo() {
      return (cargarEmp ? cargarEmp() : Promise.resolve()).then(function () {
        return Promise.all([cargarBots ? cargarBots() : null, cargarCon(), cargarUsu(), cargarEq(), cargarAlertas ? cargarAlertas() : null, fabrica ? fabrica.cargar() : null, cargarPlan ? cargarPlan() : null]);
      });
    }
    recargarTodo();
  }

  function cargarYo() {
    return api('GET', '/api/yo').then(function (u) { yo = u; aplicarMarca(u.marca); pintar(); revisarAvisos(); }).catch(function () { yo = null; pintar(); });
  }
  cargarYo();
})();
