// Panel del CRM. Sin frameworks: arma la pantalla con DOM y habla con /api.
(function () {
  'use strict';
  var app = document.getElementById('app');
  var yo = null;
  var vista = 'bandeja';
  var timer = null;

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
  function limpiar() { if (timer) { clearInterval(timer); timer = null; } app.textContent = ''; }

  // ---------- pantallas ----------
  function pintar() {
    limpiar();
    if (!yo) return login();
    if (yo.debe_cambiar_clave) return cambiarClave(true);
    app.appendChild(barra());
    var main = h('main');
    app.appendChild(main);
    if (vista === 'admin') admin(main); else if (vista === 'clave') { main.appendChild(formClave(false)); } else bandeja(main);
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
        .then(function () { vista = 'bandeja'; return cargarYo(); }).catch(function (x) { err.textContent = x.message; });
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

  function barra() {
    function tab(id, txt) {
      return h('button', { class: vista === id ? 'on' : '', text: txt, on: { click: function () { vista = id; pintar(); } } });
    }
    var esAdmin = yo.rol === 'superadmin' || yo.rol === 'admin';
    return h('header', { class: 'top' }, [
      h('b', { text: 'CRM' }),
      h('nav', {}, [tab('bandeja', 'Charlas'), esAdmin ? tab('admin', 'Administrar') : null]),
      h('div', { class: 'yo' }, [
        h('span', { text: yo.nombre + (yo.empresa ? ' · ' + yo.empresa : '') }),
        h('button', { class: 'btn sec', text: 'Contraseña', on: { click: function () { vista = 'clave'; pintar(); } } }),
        h('button', { class: 'btn sec', text: 'Salir', on: { click: salir } }),
      ]),
    ]);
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
      api('GET', '/api/bots/' + id + '/chats').then(function (l) { chats = l; pintarLista(); })
        .catch(function (x) { lista.textContent = ''; lista.appendChild(h('div', { class: 'vacio', text: x.message })); });
    }
    function pintarLista() {
      var q = buscar.value.trim().toLowerCase();
      lista.textContent = '';
      var f = chats.filter(function (c) { return !q || (c.nombre || '').toLowerCase().indexOf(q) > -1 || c.numero.indexOf(q) > -1; });
      if (!f.length) { lista.appendChild(h('div', { class: 'vacio', text: chats.length ? 'Nada con esa búsqueda.' : 'Todavía no hay charlas.' })); return; }
      f.forEach(function (c) {
        lista.appendChild(h('button', { class: 'chat' + (actual && actual.jid === c.jid ? ' on' : ''), on: { click: function () { abrir(c); } } }, [
          h('div', { class: 'n' }, [h('span', { text: c.nombre || ('+' + c.numero) }), h('small', { text: hora(c.ts) })]),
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
          .then(function () { txt.value = ''; setTimeout(cargarMsgs, 800); })
          .catch(function (x) { err.textContent = x.message; }).finally(function () { btn.disabled = false; txt.focus(); });
      }
      btn.addEventListener('click', mandar);
      txt.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); mandar(); } });
      conv.appendChild(h('div', { class: 'cab' }, [
        h('button', { class: 'btn sec volver', text: '←', 'aria-label': 'Volver', on: { click: function () { cont.classList.remove('abierta'); actual = null; } } }),
        h('div', {}, [h('b', { text: c.nombre || ('+' + c.numero) }), h('div', { class: 'estado', text: '+' + c.numero })]),
      ]));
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
      cargarChats();
      timer = setInterval(function () { cargarChats(); if (actual && actual._recargar) actual._recargar(); }, 10000);
    });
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
      function cargar() {
        return api('GET', '/api/empresas').then(function (l) {
          empresas = l; box.textContent = '';
          var t = h('table', {}, [h('tr', {}, [h('th', { text: 'Empresa' }), h('th', { text: 'Usuarios' }), h('th', { text: 'Bots' }), h('th', { text: 'Estado' }), h('th')])]);
          l.forEach(function (e) {
            t.appendChild(h('tr', {}, [h('td', { text: e.nombre }), h('td', { text: String(e.usuarios) }), h('td', { text: String(e.bots) }),
              h('td', {}, [h('span', { class: 'tag' + (e.activa ? '' : ' off'), text: e.activa ? 'Activa' : 'Pausada' })]),
              h('td', {}, [h('button', { class: 'btn sec', text: e.activa ? 'Pausar' : 'Activar', on: { click: function () {
                api('PATCH', '/api/empresas/' + e.id, { activa: !e.activa }).then(recargarTodo);
              } } })])]));
          });
          box.appendChild(t);
          box.appendChild(h('form', { class: 'form', on: { submit: function (ev) {
            ev.preventDefault(); err.textContent = '';
            api('POST', '/api/empresas', { nombre: nom.value }).then(function () { nom.value = ''; recargarTodo(); }).catch(function (x) { err.textContent = x.message; });
          } } }, [nom, h('button', { class: 'btn', type: 'submit', text: 'Agregar empresa' })]));
          box.appendChild(err);
        });
      }
      return cargar;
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
            t.appendChild(h('tr', {}, [h('td', { text: b.nombre }), h('td', { text: b.empresa }), h('td', { text: b.instancia }),
              h('td', {}, [h('button', { class: 'btn peligro', text: 'Quitar del CRM', on: { click: function () {
                if (confirm('¿Quitar ' + b.nombre + ' del CRM? El bot sigue andando en WhatsApp.')) api('DELETE', '/api/bots/' + b.id).then(recargarTodo);
              } } })])]));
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

    var cargarEmp = esSuper ? seccionEmpresas() : null;
    var cargarBots = esSuper ? seccionBots() : null;
    var cargarUsu = seccionUsuarios();
    function recargarTodo() {
      return (cargarEmp ? cargarEmp() : Promise.resolve()).then(function () {
        return Promise.all([cargarBots ? cargarBots() : null, cargarUsu()]);
      });
    }
    recargarTodo();
  }

  function cargarYo() {
    return api('GET', '/api/yo').then(function (u) { yo = u; pintar(); }).catch(function () { yo = null; pintar(); });
  }
  cargarYo();
})();
