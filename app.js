/* Kakeibo · app del celular. Los datos viven en el Sheet del dueño; aquí solo hay código.
   Guarda en el celular: la conexión (enlace + clave), la última copia del Sheet y la cola de lo anotado sin internet. */
'use strict';
var VERSION = '2.0.0';
var $ = function (s, r) { return (r || document).querySelector(s); };
var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

// ---------- almacenamiento local ----------
var LS = {
  get: function (k, d) { try { var v = localStorage.getItem('kk.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set: function (k, v) { localStorage.setItem('kk.' + k, JSON.stringify(v)); },
  del: function (k) { localStorage.removeItem('kk.' + k); }
};
var cfg = LS.get('cfg', null);      // { url, k } o { demo: true }
var servidor = LS.get('estado', null); // última copia del Sheet
var cola = LS.get('cola', []);      // acciones pendientes de subir
var vista = 'inicio';
var abiertos = {};                  // qué detalles están abiertos en la pantalla
var tarjetaVer = '';                // tarjeta elegida en la pantalla Tarjetas
var mesVer = null;                  // 'yyyy-mm' en la pantalla Mes
var sincronizando = false, sinRed = false;

// ---------- formato ----------
function plata(n, sinSigno) {
  n = Number(n) || 0;
  var s = Math.abs(n).toLocaleString('es-EC', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 && !sinSigno ? '−' : '') + '$' + s;
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function hoyISO() { var d = new Date(); return d.getFullYear() + '-' + dos(d.getMonth() + 1) + '-' + dos(d.getDate()); }
function dos(n) { return (n < 10 ? '0' : '') + n; }
var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
var DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
function fechaCorta(iso) {
  if (!iso) return '';
  var p = iso.split('-'), d = new Date(+p[0], +p[1] - 1, +p[2]);
  return DIAS[d.getDay()] + ' ' + (+p[2]) + '-' + MESES[+p[1] - 1].slice(0, 3);
}
function nombreMes(ym) { var p = ym.split('-'); return MESES[+p[1] - 1] + ' ' + p[0]; }
function mesDe(iso) { return String(iso).slice(0, 7); }
function nuevoId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function svg(id, cls) { return '<svg class="i ' + (cls || '') + '" aria-hidden="true"><use href="#' + id + '"/></svg>'; }

// ---------- estado visto = Sheet + lo pendiente de subir ----------
function copia(o) { return JSON.parse(JSON.stringify(o)); }
// Cuentas por su tipo en el Sheet: la principal (débito), la de ahorro y la tarjeta de crédito
function cuentaTipo(e, re) { var c = e.cuentas.find(function (x) { return re.test(x.tipo); }); return c ? c.nombre : ''; }
function principal(e) { return cuentaTipo(e, /d[ée]bito/i) || (e.cuentas[0] || {}).nombre || ''; }
function ahorro(e) { return cuentaTipo(e, /^ahorro/i); }
function tarjeta(e) { return cuentaTipo(e, /tarjeta/i); }
// Todas las tarjetas (cuentas de tipo «Tarjeta»). Si en Deudas hay una con el mismo nombre, esa es su parte diferida en cuotas.
function tarjetas(e) { return e.cuentas.filter(function (c) { return /tarjeta/i.test(c.tipo); }).map(function (c) { return c.nombre; }); }
function esTarjeta(e, n) { return !!n && tarjetas(e).indexOf(n) >= 0; }
function redondo(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function comprasTarjeta(e, t) { // compras aún sin pagar, sin contar lo diferido
  var c = e.cuentas.find(function (x) { return x.nombre === t; });
  return Math.max(0, redondo(t === tarjeta(e) ? e.porPagarTarjeta : (c && c.estimado)));
}
function diferidoTarjeta(e, t) { return e.deudas.find(function (d) { return d.nombre === t && d.queda > 0; }) || null; }
function cuotaPendiente(e, d) {
  if (!d || !d.cuota) return 0;
  var mes = mesDe(hoyISO());
  var pagado = e.movs.filter(function (m) { return m.tipo === 'Pago' && m.ref === d.nombre && mesDe(m.fecha) === mes && m.categoria !== 'Corrección'; })
    .reduce(function (s, m) { return s + m.monto; }, 0);
  return redondo(Math.min(d.queda, Math.max(0, d.cuota - pagado)));
}
// Un pago a la tarjeta cubre primero la cuota del mes, luego las compras y, si sobra, adelanta lo diferido
function partesPago(e, t, monto) {
  var d = diferidoTarjeta(e, t), compras = comprasTarjeta(e, t);
  if (!d) return { deuda: 0, compras: monto };
  var deuda = Math.min(monto, cuotaPendiente(e, d)), resto = redondo(monto - deuda);
  var aCompras = Math.min(resto, compras); resto = redondo(resto - aCompras);
  var extra = Math.min(resto, redondo(d.queda - deuda)); resto = redondo(resto - extra);
  return { deuda: redondo(deuda + extra), compras: redondo(aCompras + resto) };
}
function pagarTarjeta(e, t, monto, cuenta, fecha, nota) {
  var p = partesPago(e, t, monto), acciones = [];
  if (p.deuda > 0) acciones.push({ t: 'mov', d: { fecha: fecha, tipo: 'Pago', seccion: 'S1 Deudas', categoria: 'Deuda', monto: p.deuda, cuenta: cuenta, ref: t, nota: nota || '' } });
  if (p.compras > 0) acciones.push({ t: 'mov', d: { fecha: fecha, tipo: 'Mover', seccion: 'Mover', categoria: 'Pagar tarjeta', monto: p.compras, cuenta: cuenta, destino: t, ref: '', nota: nota || '' } });
  encolarVarias(acciones);
}
function encolarVarias(acciones) {
  if (!acciones.length) return;
  acciones.slice(0, -1).forEach(function (x) { x.id = nuevoId(); cola.push(x); });
  encolar(acciones[acciones.length - 1]);
}
function sobrePrincipal(e) { return sobresFlexi(e)[0] || ''; }
function estadoVisto() {
  if (!servidor) return null;
  var e = copia(servidor), mesHoy = mesDe(hoyISO());
  var borrados = {};
  cola.forEach(function (a) { if (a.t === 'borrar') borrados[a.id] = true; });
  // un borrado pendiente quita el movimiento y revierte su efecto
  e.movs = e.movs.filter(function (m) {
    if (m.id && borrados[m.id]) { efecto(e, m, -1, mesHoy); return false; }
    return true;
  });
  cola.forEach(function (a) {
    if (a.t === 'mov') { var m = Object.assign({ id: a.id, pendiente: true }, a.d); e.movs.push(m); efecto(e, m, 1, mesHoy); }
    if (a.t === 'saldo') {
      var c = e.cuentas.find(function (x) { return x.nombre === a.cuenta; });
      if (c) { var dif = a.monto - (c.estimado || 0); c.estimado = a.monto; c.real = a.monto; c.fechaReal = a.fecha;
        if (a.cuenta === ahorro(e)) ajusteSobre(e, sobrePrincipal(e), dif); }
    }
    if (a.t === 'deuda') {
      e.deudas.push({ nombre: a.d.nombre, aQuien: a.d.aQuien, saldo: +a.d.saldo, cuota: +a.d.cuota || null, frecuencia: a.d.frecuencia,
        cuando: a.d.cuando, pagado: 0, queda: +a.d.saldo, estado: 'Activa', desde: a.d.desde, nota: a.d.nota, pendiente: true });
    }
  });
  // el sobre principal (Colchón) es lo libre del ahorro: saldo de la cuenta menos los otros sobres (igual que el Sheet)
  var fx = e.cuentas.find(function (c) { return c.nombre === ahorro(e); }), sp = sobrePrincipal(e);
  if (fx && sp) {
    var otros = e.sobres.filter(function (s) { return s.donde === fx.nombre && s.nombre !== sp; }).reduce(function (t, s) { return t + (s.saldo || 0); }, 0);
    e.sobres.find(function (s) { return s.nombre === sp; }).saldo = Math.round(((fx.estimado || 0) - otros) * 100) / 100;
  }
  // colores de variables siempre calculados aquí (mismo criterio que el Sheet)
  e.variables.forEach(function (v) { colorVariable(v, e); });
  return e;
}
function ajusteSobre(e, nombre, d) { var s = e.sobres.find(function (x) { return x.nombre === nombre; }); if (s) s.saldo = (s.saldo || 0) + d; }
function cuentaMas(e, nombre, d) {
  if (esTarjeta(e, nombre)) { if (nombre === tarjeta(e)) e.porPagarTarjeta -= d; var t = e.cuentas.find(function (x) { return x.nombre === nombre; }); if (t) t.estimado = (t.estimado || 0) - d; return; }
  var c = e.cuentas.find(function (x) { return x.nombre === nombre; });
  if (c) c.estimado = (c.estimado || 0) + d;
}
// efecto de un movimiento sobre los totales (s = 1 suma, −1 revierte)
function efecto(e, m, s, mesHoy) {
  var v = m.monto * s, esteMes = mesDe(m.fecha) === mesHoy;
  if (m.tipo === 'Ingreso') {
    cuentaMas(e, m.cuenta, v);
    var p = e.meDeben.find(function (x) { return x.nombre === m.ref; });
    if (p) { p.cobrado += v; p.falta = Math.max(0, p.monto - p.cobrado); }
    var ru = e.sobres.find(function (x) { return x.nombre === m.ref && /^rueda/i.test(x.nombre); });
    if (ru) ru.saldo = s > 0 ? 0 : (ru.meta || 0);
  } else if (m.tipo === 'Gasto') {
    cuentaMas(e, m.cuenta, -v);
    if (esteMes) {
      var va = e.variables.find(function (x) { return x.nombre === m.categoria; });
      if (va) va.gastado += v;
      var f = e.fijos.find(function (x) { return x.nombre === m.ref; });
      if (f) { f.pagadoMes += v; if (f.frecuencia === 'Mensual') f.estadoMes = f.pagadoMes >= f.monto ? 'Pagado' : 'Pendiente'; }
    }
  } else if (m.tipo === 'Pago') {
    cuentaMas(e, m.cuenta, -v);
    var d = e.deudas.find(function (x) { return x.nombre === m.ref; });
    if (d) { d.pagado += v; d.queda = Math.max(0, d.saldo - d.pagado); d.estado = d.queda <= 0 ? 'Terminada' : 'Activa'; }
  } else if (m.tipo === 'Mover') {
    cuentaMas(e, m.cuenta, -v); cuentaMas(e, m.destino, v);
    var so = e.sobres.find(function (x) { return x.nombre === m.ref; });
    if (so) { if (so.donde === m.destino) so.saldo += v; if (so.donde === m.cuenta) so.saldo -= v; }
    // fuera del ahorro (VOO comprado en Hapi): sube con lo que llega a su lugar
    e.sobres.forEach(function (x) { if (x !== so && x.donde && x.donde === m.destino && x.donde !== ahorro(e) && x.saldo != null) x.saldo += v; });
  } else if (m.tipo === 'Ajuste') {
    cuentaMas(e, m.cuenta, v);
    if (m.cuenta === ahorro(e)) ajusteSobre(e, sobrePrincipal(e), v);
    if (m.seccion === 'S4 Ahorros' && m.ref) ajusteSobre(e, m.ref, v); // pasar entre sobres
  }
}
function colorVariable(v, e) {
  if (!v.tope) { v.estado = '—'; v.queda = null; v.porDia = null; return; }
  var margen = v.margen != null ? v.margen : 0.1;
  v.queda = v.tope - v.gastado;
  v.estado = v.gastado <= v.tope ? 'Verde' : (v.gastado <= v.tope * (1 + margen) ? 'Amarillo' : 'Rojo');
  var h = new Date(), fin = new Date(h.getFullYear(), h.getMonth() + 1, 0).getDate();
  v.porDia = Math.max(0, v.queda) / Math.max(1, fin - h.getDate() + 1);
}
var CLASE_ESTADO = { Verde: 'verde', Amarillo: 'ambar', Rojo: 'rojo' };
var COLOR_ESTADO = { Verde: 'var(--ok)', Amarillo: 'var(--warn)', Rojo: 'var(--mal)' };

// ---------- conexión con el Sheet ----------
function guardarLocal() { LS.set('estado', servidor); LS.set('cola', cola); }
function pintarPendientes() {
  var b = $('#pend'), n = cola.length;
  b.textContent = n; b.classList.toggle('oculto', !n);
  $('#btn-sync').setAttribute('aria-label', n ? 'Hay ' + n + ' cambios sin subir. Tocar para subirlos' : 'Actualizar con el Sheet');
  $('#btn-sync').innerHTML = svg(sinRed ? 'i-nube-no' : 'i-sync') + '<span id="pend" class="pend' + (n ? '' : ' oculto') + '">' + n + '</span>';
  $('#btn-sync').classList.toggle('girando', sincronizando);
}
function sincronizar(silencioso) {
  if (!cfg || sincronizando) return Promise.resolve();
  if (cfg.demo) { demoAplicar(); return Promise.resolve(); }
  sincronizando = true; pintarPendientes();
  var envio = cola.slice();
  var p = envio.length
    ? fetch(cfg.url, { method: 'POST', body: JSON.stringify({ k: cfg.k, acciones: envio }), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow' })
    : fetch(cfg.url + (cfg.url.indexOf('?') < 0 ? '?' : '&') + 'k=' + encodeURIComponent(cfg.k) + '&t=' + Date.now(), { redirect: 'follow' });
  return p.then(function (r) { return r.json(); }).then(function (r) {
    if (!r.ok) throw new Error(r.error === 'clave' ? 'La clave no coincide con la del Sheet' : 'El Sheet respondió con un error');
    var listos = {};
    (r.hechas || []).forEach(function (id) { listos[id] = true; });
    (r.errores || []).forEach(function (x) { listos[x.id] = true; });
    cola = cola.filter(function (a) { return !listos[a.id]; });
    delete r.hechas; var errores = r.errores || []; delete r.errores;
    servidor = r; sinRed = false; guardarLocal();
    if (errores.length) aviso('No se pudo guardar: ' + errores.map(function (x) { return x.error; }).join(' · '));
    else if (envio.length && !silencioso) aviso('Guardado en tu Sheet');
  }).catch(function (err) {
    sinRed = true;
    if (!silencioso) aviso(String(err.message).indexOf('clave') >= 0 ? err.message : 'Sin conexión: queda guardado en el celular y se sube después');
  }).then(function () {
    sincronizando = false; pintarPendientes(); pintar();
    // si se anotó algo mientras se subía, subirlo ya
    if (!sinRed && cola.some(function (a) { return envio.indexOf(a) < 0; })) sincronizar(true);
  });
}
function encolar(a) {
  a.id = a.id || nuevoId();
  cola.push(a); LS.set('cola', cola);
  pintarPendientes(); pintar();
  sincronizar(true).then(function () { if (sinRed && cola.some(function (x) { return x.id === a.id; })) aviso('Anotado. Se sube al Sheet cuando haya internet'); });
  return a.id;
}
function nuevoMov(d) { d.fecha = d.fecha || hoyISO(); return encolar({ t: 'mov', d: d }); }

// ---------- vistas ----------
function pintar() {
  var e = estadoVisto(), main = $('#vista');
  $$('.nav button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === (vista === 'mes' ? 'inicio' : vista)); });
  $('#fab').disabled = !e;
  if (!cfg) { $('#titulo').textContent = 'Kakeibo'; $('#subtitulo').textContent = 'Conectar con tu Sheet'; main.innerHTML = vistaConexion(); enlazarConexion(); return; }
  if (!e) { main.innerHTML = '<div class="esq"></div><div class="esq"></div><div class="esq"></div>'; return; }
  var titulos = { inicio: 'Hola' + (e.ajustes && e.ajustes.nombre ? ', ' + e.ajustes.nombre : ''), mes: 'En qué se me fue', tarjetas: 'Tarjetas', deudas: 'Deudas', ahorros: 'Ahorros' };
  $('#titulo').textContent = titulos[vista];
  $('#subtitulo').textContent = (cfg.demo ? 'Modo de prueba · ' : '') + fechaCorta(hoyISO());
  main.innerHTML = ({ inicio: vistaInicio, mes: vistaMes, tarjetas: vistaTarjetas, deudas: vistaDeudas, ahorros: vistaAhorros })[vista](e);
}

function barra(pct, color, tope) {
  pct = Math.max(0, Math.min(100, pct || 0));
  return '<div class="barra-av" style="--c:' + color + '"><i style="width:' + pct.toFixed(1) + '%"></i>' +
    (tope ? '<span class="tope" style="left:' + tope + '%"></span>' : '') + '</div>';
}

function filaMov(m, conBorrar) {
  var signo = { Ingreso: '+', Gasto: '−', Pago: '−', Mover: '', Ajuste: m.monto >= 0 ? '+' : '−' }[m.tipo];
  var color = { Ingreso: 'var(--ok)', Gasto: 'var(--s3)', Pago: 'var(--s1)', Mover: 'var(--s2)', Ajuste: 'var(--suave)' }[m.tipo];
  if (m.tipo === 'Gasto' && m.seccion === 'S2 Fijos') color = 'var(--s2)';
  var titulo = m.tipo === 'Mover' ? m.cuenta + ' → ' + m.destino : (m.ref || m.subtipo || m.categoria || m.tipo);
  var detalle = [m.tipo === 'Mover' ? m.ref : m.cuenta, m.nota].filter(Boolean).join(' · ');
  var etq = conBorrar && m.id ? 'button' : 'div';
  return '<' + etq + ' class="mov"' + (etq === 'button' ? ' type="button" data-borrar="' + esc(m.id) + '"' : '') + ' style="--c:' + color + '"><span class="punto"></span><span class="txt"><b>' + esc(titulo) + '</b>' +
    (detalle || m.pendiente ? '<span class="sub">' + esc(detalle) + (m.pendiente ? ' <span class="ambar">sin subir</span>' : '') + '</span>' : '') + '</span>' +
    '<span class="monto num ' + (m.tipo === 'Ingreso' ? 'verde' : '') + '">' + signo + plata(Math.abs(m.monto), true) + '</span></' + etq + '>';
}

function cuentasVisibles(e) { return e.cuentas.filter(function (c) { return c.tipo.indexOf('solo ver') < 0 && !esTarjeta(e, c.nombre); }); }

function pendientesDelMes(e) {
  var mes = mesDe(hoyISO()), lista = [];
  e.fijos.forEach(function (f) {
    if (f.frecuencia === 'Mensual' && f.estadoMes !== 'Pagado')
      lista.push({ tipo: 'fijo', nombre: f.nombre, monto: f.monto - f.pagadoMes, cuando: 'día ' + f.dia, cuenta: f.cuenta });
    if (f.frecuencia === 'Semanal' && (!f.hasta || vencida(f.hasta) === false)) {
      var ult = e.movs.filter(function (m) { return m.ref === f.nombre; }).map(function (m) { return m.fecha; }).sort().pop();
      if (ult && (new Date(hoyISO()) - new Date(ult)) / 864e5 < 6) return;
      lista.push({ tipo: 'fijo', nombre: f.nombre, monto: f.monto, cuando: 'cada ' + f.dia.toLowerCase() + (ult ? ' · último ' + fechaCorta(ult) : ''), cuenta: f.cuenta });
    }
  });
  e.deudas.forEach(function (d) {
    if (d.estado !== 'Activa' || !d.cuota) return;
    var pagadoMes = e.movs.filter(function (m) { return m.tipo === 'Pago' && m.ref === d.nombre && mesDe(m.fecha) === mes && m.categoria !== 'Corrección'; })
      .reduce(function (s, m) { return s + m.monto; }, 0);
    var cuota = Math.min(d.cuota, d.queda);
    if (pagadoMes < cuota && d.frecuencia !== 'Una vez' || (d.frecuencia === 'Una vez' && d.queda > 0))
      lista.push({ tipo: 'deuda', nombre: d.nombre, monto: cuota - (d.frecuencia === 'Una vez' ? 0 : pagadoMes), cuando: d.cuando, cuenta: d.desde });
  });
  return lista;
}
// '23-mar-2027' → ¿ya pasó?
function vencida(txt) {
  var iso = String(txt).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return new Date(+iso[1], +iso[2] - 1, +iso[3], 23, 59) < new Date();
  var m = String(txt).match(/(\d{1,2})-([a-z]{3})[a-z]*-(\d{4})/i);
  if (!m) return false;
  var mes = MESES.findIndex(function (x) { return x.slice(0, 3) === m[2].toLowerCase(); });
  return new Date(+m[3], mes, +m[1], 23, 59) < new Date();
}

function abrirPagarTarjeta(t) {
  var e = estadoVisto(); if (!e) return;
  var d = diferidoTarjeta(e, t), sugerido = redondo(comprasTarjeta(e, t) + cuotaPendiente(e, d));
  var html = cabecera('Pagué la ' + t) + '<form novalidate>' +
    '<label class="campo"><span>¿Cuánto pagaste?</span><input class="monto-in num" name="monto" inputmode="decimal" autocomplete="off" placeholder="0,00" value="' + (sugerido > 0 ? sugerido.toFixed(2).replace('.', ',') : '') + '"></label>' +
    '<div class="campo"><span>¿De dónde salió?</span>' + chips('cuenta', nombresCuentas(e, false), principal(e)) + '</div>' +
    '<label class="campo"><span>Fecha</span><input type="date" name="fecha" value="' + hoyISO() + '"></label>' +
    '<p class="ayuda">Pon lo que pagaste según el estado de cuenta.' + (d ? ' Primero cubre la cuota del mes y luego las compras.' : '') + '</p>' +
    '<button class="btn prim ancho" type="submit">' + svg('i-check', 'p') + 'Confirmar pago</button></form>';
  abrirHoja(html, function (hoja) {
    enlazarChips(hoja);
    $('form', hoja).onsubmit = function (ev) {
      ev.preventDefault();
      var m = leerMonto($('[name=monto]', hoja)), cuenta = elegido(hoja, 'cuenta'), fecha = $('[name=fecha]', hoja).value || hoyISO();
      if (!(m > 0)) { aviso('Escribe el monto'); return; }
      cerrarHoja();
      pagarTarjeta(estadoVisto(), t, m, cuenta, fecha, '');
      aviso('Pago de la ' + t + ' anotado');
    };
  });
}

// Fila que se abre al tocarla: el detalle solo se ve si se pide
function plegable(clave, titulo, sub, valor, cuerpo) {
  var ab = !!abiertos[clave];
  return '<div class="plg' + (ab ? ' abierto' : '') + '"><button type="button" class="plg-cab" data-plegar="' + esc(clave) + '" aria-expanded="' + ab + '">' +
    '<span class="plg-t"><b>' + esc(titulo) + '</b>' + (sub ? '<span class="sub">' + sub + '</span>' : '') + '</span>' +
    (valor ? '<b class="num plg-v">' + valor + '</b>' : '') + svg('i-der', 'p flecha') + '</button>' +
    (ab ? '<div class="plg-c">' + cuerpo() + '</div>' : '') + '</div>';
}
function lista(filas) { return filas.length ? '<div class="card lista">' + filas.join('') + '</div>' : ''; }
function sumaMontos(arr) { return arr.reduce(function (s, m) { return s + m.monto; }, 0); }
function movsPorDia(movs) {
  if (!movs.length) return '<p class="vacio">Nada anotado.</p>';
  var dia = '', h = '';
  movs.slice().sort(function (a, b) { return a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0; }).forEach(function (m) {
    if (m.fecha !== dia) { dia = m.fecha; h += '<p class="dia">' + esc(dia === hoyISO() ? 'Hoy' : fechaCorta(dia)) + '</p>'; }
    h += filaMov(m, true);
  });
  return h + '<p class="ayuda">Toca uno para verlo completo o borrarlo.</p>';
}

function vistaInicio(e) {
  var h = '';
  // 1. lo que queda para gastar
  e.variables.filter(function (v) { return v.tope; }).forEach(function (v) {
    var mal = v.queda < 0;
    h += '<div class="card heroe"><span class="titulo-card">' + esc(v.nombre) + '</span>' +
      '<span class="enorme num ' + (mal ? 'rojo' : '') + '">' + plata(Math.abs(v.queda), true) + '</span>' +
      '<p class="lema">' + (mal ? 'es lo que te pasaste este mes' : 'te quedan este mes') + '</p>' +
      barra(v.gastado / v.tope * 100, COLOR_ESTADO[v.estado] || 'var(--s3)') +
      '<p class="sub">Llevas ' + plata(v.gastado) + ' de ' + plata(v.tope) + (mal ? '' : ' · ' + plata(v.porDia) + ' por día') + '</p></div>';
  });
  // 2. lo que hay
  var cs = cuentasVisibles(e), fijas = cs.filter(function (c) { return c.nombre === principal(e) || c.nombre === ahorro(e); });
  h += '<div class="dos">' + fijas.map(function (c) {
    return '<button type="button" class="card ficha" data-corregir="' + esc(c.nombre) + '"><span class="sub">' + esc(c.nombre) + '</span><b class="mediano num">' + plata(c.estimado) + '</b></button>';
  }).join('') + '</div>';
  // 3. lo demás, plegado
  var pend = pendientesDelMes(e), filas = [];
  if (pend.length) filas.push(plegable('pend', 'Por pagar', pend.length + (pend.length === 1 ? ' pago este mes' : ' pagos este mes'), plata(sumaMontos(pend)), function () {
    return pend.map(function (p) {
      return '<div class="fila alta"><span><b>' + esc(p.nombre) + '</b> <span class="num">' + plata(p.monto) + '</span><br><span class="sub">' + esc(p.cuando) + '</span></span>' +
        '<button class="btn chico" type="button" data-pagar="' + esc(p.tipo) + '|' + esc(p.nombre) + '">Pagado</button></div>';
    }).join('');
  }));
  var otras = cs.filter(function (c) { return fijas.indexOf(c) < 0; });
  if (otras.length) filas.push(plegable('otras', 'Otras cuentas', esc(otras.map(function (c) { return c.nombre; }).join(' y ')), plata(otras.reduce(function (s, c) { return s + (c.estimado || 0); }, 0)), function () {
    return otras.map(function (c) { return '<button type="button" class="tocable fila" data-corregir="' + esc(c.nombre) + '"><span>' + esc(c.nombre) + '</span><b class="num">' + plata(c.estimado) + '</b></button>'; }).join('');
  }));
  filas.push('<div class="plg"><button type="button" class="plg-cab" data-ir="mes"><span class="plg-t"><b>En qué se me fue</b><span class="sub">Resumen del mes y movimientos</span></span>' + svg('i-der', 'p') + '</button></div>');
  return h + lista(filas) + '<p class="ayuda centro">Toca una cuenta para corregir su saldo.</p>';
}

function vistaMes(e) {
  var ym = mesVer || mesDe(hoyISO());
  var movs = e.movs.filter(function (m) { return mesDe(m.fecha) === ym; });
  var grupos = function (arr, clave) { var g = {}; arr.forEach(function (m) { var k = clave(m) || 'Sin detalle'; g[k] = (g[k] || 0) + m.monto; }); return g; };
  var orden = function (g) { return Object.keys(g).sort(function (a, b) { return g[b] - g[a]; }); };
  var lineas = function (g) { return orden(g).map(function (k) { return '<div class="fila alta"><span>' + esc(k) + '</span><span class="num">' + plata(g[k]) + '</span></div>'; }).join(''); };
  var nombresFijos = e.fijos.map(function (f) { return f.nombre; });
  var ingresos = movs.filter(function (m) { return m.tipo === 'Ingreso'; });
  var pagos = movs.filter(function (m) { return m.tipo === 'Pago' && m.categoria !== 'Corrección'; });
  var fijos = movs.filter(function (m) { return m.tipo === 'Gasto' && (m.seccion === 'S2 Fijos' || nombresFijos.indexOf(m.ref) >= 0); });
  var vars = movs.filter(function (m) { return m.tipo === 'Gasto' && fijos.indexOf(m) < 0; });
  var aFlexi = movs.filter(function (m) { return m.tipo === 'Mover' && m.destino === ahorro(e); });
  var deFlexi = movs.filter(function (m) { return m.tipo === 'Mover' && m.cuenta === ahorro(e); });

  var h = '<button class="btn enlace volver" type="button" data-ir="inicio">' + svg('i-izq', 'p') + 'Volver a Inicio</button>' +
    '<div class="card"><div class="fila"><button class="icono-btn" type="button" data-mes="-1" aria-label="Mes anterior">' + svg('i-izq') + '</button>' +
    '<h2>' + esc(nombreMes(ym)) + '</h2><button class="icono-btn" type="button" data-mes="1" aria-label="Mes siguiente">' + svg('i-der') + '</button></div></div>';
  var filas = [];
  e.variables.forEach(function (v) {
    var mv = vars.filter(function (m) { return m.categoria === v.nombre; }), g = sumaMontos(mv);
    if (v.tope) {
      var sg = grupos(mv, function (m) { return m.subtipo; }), max = Math.max.apply(null, orden(sg).map(function (k) { return sg[k]; }).concat([1]));
      h += '<div class="card"><span class="titulo-card">' + esc(v.nombre) + '</span><span class="grande num ' + (g > v.tope ? 'rojo' : '') + '">' + plata(g) + '</span><p class="sub">de ' + plata(v.tope) + (g > v.tope ? ' · te pasaste ' + plata(g - v.tope) : '') + '</p>' +
        orden(sg).map(function (k) {
          return '<div class="rubro"><div class="fila"><span>' + esc(k) + '</span><b class="num">' + plata(sg[k]) + '</b></div>' + barra(sg[k] / max * 100, 'var(--s3)') + '</div>';
        }).join('') + (mv.length ? '' : '<p class="vacio">Sin gastos en este mes.</p>') + '</div>';
    } else if (g) filas.push(plegable('v:' + v.nombre, v.nombre, 'Fuera del tope', plata(g), function () { return movsPorDia(mv); }));
  });
  if (ingresos.length) filas.unshift(plegable('m:in', 'Lo que entró', '', plata(sumaMontos(ingresos)), function () { return lineas(grupos(ingresos, function (m) { return m.ref || m.categoria; })); }));
  if (fijos.length) filas.push(plegable('m:fi', 'Pagos fijos', '', plata(sumaMontos(fijos)), function () { return lineas(grupos(fijos, function (m) { return m.ref; })); }));
  if (pagos.length) filas.push(plegable('m:de', 'Deudas pagadas', '', plata(sumaMontos(pagos)), function () { return lineas(grupos(pagos, function (m) { return m.ref; })); }));
  if (aFlexi.length || deFlexi.length) filas.push(plegable('m:ah', 'Ahorro', 'Lo que metiste menos lo que sacaste', plata(sumaMontos(aFlexi) - sumaMontos(deFlexi)), function () {
    return '<div class="fila alta"><span>Metiste</span><span class="num">' + plata(sumaMontos(aFlexi)) + '</span></div><div class="fila alta"><span>Sacaste</span><span class="num">' + plata(sumaMontos(deFlexi)) + '</span></div>';
  }));
  filas.push(plegable('m:mv', 'Todos los movimientos', movs.length + ' anotados', '', function () { return movsPorDia(movs); }));
  return h + lista(filas);
}

// Tarjetas: una pestaña por tarjeta
function vistaTarjetas(e) {
  var ts = tarjetas(e);
  if (!ts.length) return '<div class="card"><p class="vacio">No hay tarjetas en tu Sheet.</p></div>';
  if (ts.indexOf(tarjetaVer) < 0) tarjetaVer = ts[0];
  var t = tarjetaVer, d = diferidoTarjeta(e, t), compras = comprasTarjeta(e, t), debe = redondo(compras + (d ? d.queda : 0)), cuota = cuotaPendiente(e, d);
  var toca = d ? redondo(cuota + compras) : compras;
  var h = ts.length > 1 ? '<div class="seg" role="tablist" aria-label="Tarjeta">' + ts.map(function (n) {
    return '<button type="button" role="tab" data-ver-tarjeta="' + esc(n) + '" class="' + (n === t ? 'on' : '') + '" aria-selected="' + (n === t) + '">' + esc(n) + '</button>';
  }).join('') + '</div>' : '';
  h += '<div class="card heroe"><span class="titulo-card">Por pagar en la ' + esc(t) + '</span><span class="enorme num">' + plata(toca) + '</span>' +
    '<p class="lema">' + (debe > toca + 0.005 ? 'de ' + plata(debe) + ' que debes en total' : (debe > 0.005 ? 'es todo lo que debes' : 'no debes nada')) + '</p>' +
    '<button class="btn prim ancho" type="button" data-gasto-tarjeta="' + esc(t) + '">' + svg('i-mas', 'p') + 'Anotar gasto</button>' +
    (debe > 0.005 ? '<button class="btn ancho" type="button" data-pagar-tarjeta="' + esc(t) + '">' + svg('i-check', 'p') + 'Ya la pagué</button>' : '') + '</div>';

  var pago = function (m) { return m.categoria !== 'Corrección' && ((m.tipo === 'Mover' && m.destino === t) || (m.tipo === 'Pago' && m.ref === t)); };
  var desde = e.movs.filter(pago).map(function (m) { return m.fecha; }).sort().pop() || '';
  var gastos = e.movs.filter(function (m) { return m.tipo === 'Gasto' && m.cuenta === t; });
  var nuevos = gastos.filter(function (m) { return m.fecha >= desde; });
  var antes = e.movs.filter(function (m) { return pago(m) || (gastos.indexOf(m) >= 0 && nuevos.indexOf(m) < 0); }).slice(-15);
  var filas = [plegable('t:co', 'Mis compras', nuevos.length ? nuevos.length + (nuevos.length === 1 ? ' compra' : ' compras') + (desde ? ' desde el último pago' : '') : 'Sin compras nuevas', nuevos.length ? plata(sumaMontos(nuevos)) : '', function () { return movsPorDia(nuevos); })];
  if (d) filas.push(plegable('t:cu', 'Saldo anterior y cuotas', cuota > 0 ? 'Este mes toca ' + plata(cuota) : 'Este mes ya está', plata(d.queda), function () {
    return '<p class="sub">Es lo que ya debías antes, repartido en cuotas. Llevas pagado ' + plata(d.pagado) + ' de ' + plata(d.saldo) + '.</p>' + barra(d.saldo ? d.pagado / d.saldo * 100 : 0, 'var(--ok)');
  }));
  var cupo = Number(e.ajustes && e.ajustes.cupo_tarjetas) || 0;
  if (cupo) {
    var usado = ts.reduce(function (s, n) { var x = diferidoTarjeta(e, n); return s + comprasTarjeta(e, n) + (x ? x.queda : 0); }, 0), libre = redondo(cupo - usado);
    filas.push(plegable('t:cp', 'Cupo libre', ts.length > 1 ? 'Lo comparten tus tarjetas' : 'Estimado', plata(libre), function () {
      return barra(usado / cupo * 100, usado > cupo * 0.9 ? 'var(--mal)' : 'var(--s2)') + '<p class="sub">Usado ' + plata(usado) + ' de ' + plata(cupo) + '. Es un estimado: manda lo que diga el banco.</p>';
    }));
  }
  if (antes.length) filas.push(plegable('t:an', 'Anteriores', 'Pagos y compras ya pagadas', '', function () { return movsPorDia(antes); }));
  return h + lista(filas) + '<button class="btn enlace" type="button" data-corregir-deuda="__t:' + esc(t) + '">' + svg('i-lapiz', 'p') + 'No cuadra con el banco</button>';
}

function vistaDeudas(e) {
  var activas = e.deudas.filter(function (d) { return d.estado !== 'Terminada'; });
  var hechas = e.deudas.filter(function (d) { return d.estado === 'Terminada'; });
  var debeT = tarjetas(e).reduce(function (s, n) { return s + comprasTarjeta(e, n); }, 0);
  var total = activas.reduce(function (s, d) { return s + d.queda; }, 0) + debeT;
  var mes = activas.reduce(function (s, d) { return s + cuotaPendiente(e, d); }, 0);
  var h = '<div class="card heroe"><span class="titulo-card">Cuotas por pagar este mes</span><span class="enorme num">' + plata(mes) + '</span>' +
    '<p class="lema">de ' + plata(total) + ' que debes en total</p></div>';
  var filas = activas.map(function (d) {
    var pend = cuotaPendiente(e, d);
    var sub = pend > 0 ? plata(pend) + ' este mes' : (d.cuota === 0 ? 'Este mes no toca' : (d.cuota ? 'Este mes ya está' : ''));
    return plegable('d:' + d.nombre, d.nombre, sub + (d.pendiente ? ' · <span class="ambar">sin subir</span>' : ''), plata(d.queda), function () {
      return barra(d.saldo ? d.pagado / d.saldo * 100 : 0, 'var(--ok)') + '<p class="sub">Llevas pagado ' + plata(d.pagado) + ' de ' + plata(d.saldo) + '. ' + esc([d.frecuencia, d.cuando].filter(Boolean).join(' · ')) + '</p>' +
        (d.nota ? '<p class="sub">' + esc(d.nota) + '</p>' : '') +
        '<div class="dos"><button class="btn prim" type="button" data-pagar="deuda|' + esc(d.nombre) + '">Pagado</button>' +
        '<button class="btn" type="button" data-corregir-deuda="' + esc(d.nombre) + '">Corregir</button></div>';
    });
  });
  if (debeT > 0.005) filas.push('<div class="plg"><button type="button" class="plg-cab" data-ir="tarjetas"><span class="plg-t"><b>Compras con tarjeta</b><span class="sub">Ver en Tarjetas</span></span><b class="num plg-v">' + plata(debeT) + '</b>' + svg('i-der', 'p') + '</button></div>');
  h += lista(filas);
  var deben = e.meDeben.filter(function (p) { return p.falta > 0; }), otras = [];
  if (deben.length) otras.push(plegable('d:me', 'Me deben a mí', deben.length + (deben.length === 1 ? ' persona' : ' personas'), plata(deben.reduce(function (s, p) { return s + p.falta; }, 0)), function () {
    return deben.map(function (p) {
      return '<div class="fila alta"><span><b>' + esc(p.nombre) + '</b> <span class="num">' + plata(p.falta) + '</span></span><button class="btn chico" type="button" data-cobro="' + esc(p.nombre) + '">Me pagó</button></div>';
    }).join('');
  }));
  if (hechas.length) otras.push(plegable('d:ok', 'Terminadas', hechas.length + (hechas.length === 1 ? ' deuda pagada' : ' deudas pagadas'), '', function () {
    return hechas.map(function (d) { return '<div class="fila alta"><span>' + esc(d.nombre) + '</span><span class="num verde">' + plata(d.saldo) + '</span></div>'; }).join('');
  }));
  return h + lista(otras) + '<button class="btn enlace" type="button" data-nueva-deuda="1">' + svg('i-mas', 'p') + 'Agregar una deuda</button>';
}

// Interés que la app estima desde el último saldo real del banco (el banco manda: al escribir el saldo real se corrige)
function interesEstimado(e) {
  var fx = e.cuentas.find(function (c) { return c.nombre === ahorro(e); });
  var tasa = Number(e.ajustes && e.ajustes.tasa_flexi_anual) || 0;
  if (!fx || !tasa || !/^\d{4}-\d{2}-\d{2}$/.test(fx.fechaReal || '')) return null;
  var dias = Math.max(0, Math.round((new Date(hoyISO()) - new Date(fx.fechaReal)) / 864e5));
  return { dias: dias, monto: Math.max(0, fx.estimado || 0) * tasa / 365 * dias, desde: fx.fechaReal };
}
function vooSobres(e) {
  return { porComprar: e.sobres.find(function (s) { return /^voo por/i.test(s.nombre); }), comprado: e.sobres.find(function (s) { return /^voo compr/i.test(s.nombre); }) };
}
function mesDeCompraVOO(e) {
  var meses = String((e.ajustes && e.ajustes.voo_meses_compra) || '').split(',').map(function (x) { return Number(x); });
  return meses.indexOf(new Date().getMonth() + 1) >= 0;
}
function vistaAhorros(e) {
  var a = ahorro(e), flexi = e.cuentas.find(function (c) { return c.nombre === a; }), ie = interesEstimado(e);
  var h = '<div class="card heroe"><span class="titulo-card">' + esc(a) + '</span><span class="enorme num">' + plata(flexi ? flexi.estimado : 0) + '</span>' +
    '<p class="lema">' + (ie && ie.dias > 0 ? 'y unos ' + plata(ie.monto) + ' de interés por confirmar' : 'al día con el banco') + '</p>' +
    '<div class="dos"><button class="btn prim" type="button" data-al-flexi="1">' + svg('i-mas', 'p') + 'Meter</button>' +
    '<button class="btn" type="button" data-sacar="' + esc(sobrePrincipal(e)) + '">Sacar</button></div>' +
    '<button class="btn enlace" type="button" data-corregir="' + esc(a) + '">' + svg('i-lapiz', 'p') + 'Poner el saldo del banco</button></div>';

  var voo = vooSobres(e), vooCompra = Number(e.ajustes && e.ajustes.voo_compra) || 0;
  var compradoMes = voo.porComprar && e.movs.some(function (m) { return m.tipo === 'Mover' && m.ref === voo.porComprar.nombre && m.cuenta === a && m.destino !== principal(e) && mesDe(m.fecha) === mesDe(hoyISO()) && m.categoria === 'Compra VOO'; });
  if (voo.porComprar && vooCompra && mesDeCompraVOO(e) && !compradoMes && (voo.porComprar.saldo || 0) >= vooCompra - 0.005) {
    h += '<div class="card"><h3>Ya puedes comprar VOO</h3><p class="sub">Tienes ' + plata(voo.porComprar.saldo) + ' apartados. Compra ' + plata(vooCompra) + ' en ' + esc((voo.comprado || {}).donde || 'Hapi') + '.</p>' +
      '<button class="btn prim ancho" type="button" data-voo="1">' + svg('i-check', 'p') + 'Ya compré VOO</button></div>';
  }
  var enFlexi = sobresFlexi(e), sp = sobrePrincipal(e);
  function filaSobre(s) {
    var esRueda = /^rueda/i.test(s.nombre), pct = s.meta ? Math.round((s.saldo || 0) / s.meta * 100) : 0, color = /jap/i.test(s.nombre) ? 'var(--sakura)' : 'var(--s4)';
    var sub = esRueda ? (s.saldo ? 'Por cobrar' + (s.para ? ' el ' + esc(/^\d{4}-\d{2}-\d{2}$/.test(s.para) ? fechaCorta(s.para) : s.para) : '') : 'Cobrado')
      : (s.meta ? pct + ' % de ' + plata(s.meta) : (s.saldo == null ? esc(s.donde) : ''));
    return plegable('s:' + s.nombre, s.nombre, sub, s.saldo == null ? '' : plata(s.saldo), function () {
      var c = s.meta && !esRueda ? barra(pct, color) + (s.para ? '<p class="sub">Para: ' + esc(fechaTexto(s.para)) + '</p>' : '') : '';
      if (s.nombre === sp) c += '<p class="sub">Es lo libre de ' + esc(a) + ': lo que no apartaste para otra cosa.</p>';
      else if (s.nota) c += '<p class="sub">' + esc(s.nota) + '</p>';
      if (esRueda && s.saldo) c += '<button class="btn ancho" type="button" data-pozo="' + esc(s.nombre) + '">' + svg('i-check', 'p') + 'Me dieron el pozo</button>';
      if (enFlexi.indexOf(s.nombre) >= 0) {
        c += '<div class="dos"><button class="btn" type="button" data-meter="' + esc(s.nombre) + '">Meter</button><button class="btn" type="button" data-sacar="' + esc(s.nombre) + '"' + ((s.saldo || 0) <= 0 ? ' disabled' : '') + '>Sacar</button></div>' +
          (enFlexi.length > 1 ? '<button class="btn enlace" type="button" data-pasar="' + esc(s.nombre) + '">Pasar a otro sobre</button>' : '');
      }
      return c || '<p class="sub">Solo para ver.</p>';
    });
  }
  var dentro = e.sobres.filter(function (s) { return enFlexi.indexOf(s.nombre) >= 0; }), fuera = e.sobres.filter(function (s) { return enFlexi.indexOf(s.nombre) < 0; });
  return h + (dentro.length ? '<h2 class="sep">Para qué es esa plata</h2>' + lista(dentro.map(filaSobre)) : '') +
    (fuera.length ? '<h2 class="sep">En otros lados</h2>' + lista(fuera.map(filaSobre)) : '');
}

// Pasar plata entre sobres del ahorro: no sale del banco, solo cambia de sobre.
// El sobre principal no se anota (es lo que sobra); los demás llevan un «Ajuste» de S4 Ahorros con su nombre.
function abrirEntreSobres(desde) {
  var e = estadoVisto(); if (!e) return;
  var sb = sobresFlexi(e), sp = sobrePrincipal(e), est = { desde: desde || sp, hacia: '' };
  function saldo(n) { var s = e.sobres.find(function (x) { return x.nombre === n; }); return s ? s.saldo || 0 : 0; }
  function cuerpo() {
    if (!est.hacia || est.hacia === est.desde) est.hacia = sb.filter(function (n) { return n !== est.desde; })[0];
    return '<div class="campo"><span>Sale de</span>' + chips('desde', sb.map(function (n) { return { v: n, t: n + ' · ' + plata(saldo(n)) }; }), est.desde) + '</div>' +
      '<div class="campo"><span>Va a</span>' + chips('hacia', sb.filter(function (n) { return n !== est.desde; }), est.hacia) + '</div>';
  }
  var html = cabecera('Pasar entre sobres') + '<form novalidate>' +
    '<label class="campo"><span>Monto</span><input class="monto-in num" name="monto" inputmode="decimal" autocomplete="off" placeholder="0,00"></label>' +
    '<div id="cuerpo"></div><p class="ayuda">La plata sigue en ' + esc(ahorro(e)) + '; solo cambia de sobre.</p>' +
    '<button class="btn prim ancho" type="submit">' + svg('i-check', 'p') + 'Pasar</button></form>';
  abrirHoja(html, function (hoja) {
    function repintar() {
      $('#cuerpo', hoja).innerHTML = cuerpo();
      enlazarChips($('#cuerpo', hoja), function (g, v) { est[g] = v; if (g === 'desde') repintar(); });
    }
    repintar();
    setTimeout(function () { $('[name=monto]', hoja).focus(); }, 300);
    $('form', hoja).onsubmit = function (ev) {
      ev.preventDefault();
      var m = leerMonto($('[name=monto]', hoja));
      if (!(m > 0)) { aviso('Escribe el monto'); return; }
      if (m > saldo(est.desde) + 0.005) { aviso('En ' + est.desde + ' solo hay ' + plata(saldo(est.desde))); return; }
      var base = { fecha: hoyISO(), tipo: 'Ajuste', seccion: 'S4 Ahorros', categoria: 'Entre sobres', cuenta: '' };
      var acciones = [];
      if (est.desde !== sp) acciones.push({ t: 'mov', d: Object.assign({}, base, { ref: est.desde, monto: -m, nota: 'Pasa a ' + est.hacia }) });
      if (est.hacia !== sp) acciones.push({ t: 'mov', d: Object.assign({}, base, { ref: est.hacia, monto: m, nota: 'Viene de ' + est.desde }) });
      cerrarHoja();
      encolarVarias(acciones);
      aviso(plata(m) + ' pasados a ' + est.hacia);
    };
  });
}

// Compra de VOO: sale del ahorro (sobre «VOO por comprar») y queda como «VOO comprado»
function abrirCompraVOO() {
  var e = estadoVisto(); if (!e) return;
  var voo = vooSobres(e); if (!voo.porComprar) return;
  var monto = Number(e.ajustes && e.ajustes.voo_compra) || voo.porComprar.saldo || 0, lugar = (voo.comprado || {}).donde || 'Hapi';
  var html = cabecera('Compré VOO') + '<form novalidate>' +
    '<label class="campo"><span>¿Cuánto mandaste a ' + esc(lugar) + '?</span><input class="monto-in num" name="monto" inputmode="decimal" value="' + String(monto.toFixed(2)).replace('.', ',') + '"></label>' +
    '<label class="campo"><span>Fecha</span><input type="date" name="fecha" value="' + hoyISO() + '"></label>' +
    '<p class="ayuda">Sale de ' + esc(ahorro(e)) + ' (sobre ' + esc(voo.porComprar.nombre) + ') y se suma a ' + esc(voo.comprado ? voo.comprado.nombre : 'VOO comprado') + '.</p>' +
    '<button class="btn prim ancho" type="submit">' + svg('i-check', 'p') + 'Guardar compra</button></form>';
  abrirHoja(html, function (hoja) {
    $('form', hoja).onsubmit = function (ev) {
      ev.preventDefault();
      var m = leerMonto($('[name=monto]', hoja));
      if (!(m > 0)) { aviso('Escribe el monto'); return; }
      cerrarHoja();
      nuevoMov({ fecha: $('[name=fecha]', hoja).value || hoyISO(), tipo: 'Mover', seccion: 'Mover', categoria: 'Compra VOO', monto: m,
        cuenta: ahorro(e), destino: lugar, ref: voo.porComprar.nombre });
      petalos(); aviso('Compra de VOO guardada');
    };
  });
}
function fechaTexto(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s) ? (function (p) { return MESES[+p[1] - 1].slice(0, 3) + '-' + p[0]; })(s.split('-')) : s; }

// ---------- hoja inferior ----------
var alCerrar = null;
function abrirHoja(html, enlazar) {
  var hoja = $('#hoja'), velo = $('#velo');
  $('#aviso').classList.add('oculto'); // que no tape el teclado
  hoja.innerHTML = '<div class="asa"></div>' + html;
  hoja.classList.remove('oculto'); velo.classList.remove('oculto');
  requestAnimationFrame(function () { hoja.classList.add('ver'); velo.classList.add('ver'); });
  if (enlazar) enlazar(hoja);
  var x = $('[data-cerrar]', hoja); if (x) x.onclick = cerrarHoja;
  history.pushState({ hoja: 1 }, '');
}
function cerrarHoja(desdeAtras) {
  var hoja = $('#hoja'), velo = $('#velo');
  if (!hoja.classList.contains('ver')) return;
  hoja.classList.remove('ver'); velo.classList.remove('ver');
  setTimeout(function () { hoja.classList.add('oculto'); velo.classList.add('oculto'); hoja.innerHTML = ''; }, 280);
  if (desdeAtras !== true && history.state && history.state.hoja) history.back();
  if (alCerrar) { var f = alCerrar; alCerrar = null; f(); }
}
function cabecera(titulo) {
  return '<div class="hoja-cab"><h2 id="hoja-titulo">' + esc(titulo) + '</h2><button class="icono-btn" type="button" data-cerrar="1" aria-label="Cerrar">' + svg('i-x') + '</button></div>';
}
function chips(nombre, opciones, elegida) {
  return '<div class="chips" role="radiogroup" data-grupo="' + nombre + '">' + opciones.map(function (o) {
    var v = typeof o === 'string' ? o : o.v, t = typeof o === 'string' ? o : o.t;
    return '<button type="button" class="chip' + (v === elegida ? ' on' : '') + '" role="radio" aria-checked="' + (v === elegida) + '" data-v="' + esc(v) + '">' + esc(t) + '</button>';
  }).join('') + '</div>';
}
function enlazarChips(raiz, alCambiar) {
  $$('[data-grupo]', raiz).forEach(function (g) {
    g.onclick = function (ev) {
      var b = ev.target.closest('.chip'); if (!b) return;
      $$('.chip', g).forEach(function (c) { c.classList.remove('on'); c.setAttribute('aria-checked', 'false'); });
      b.classList.add('on'); b.setAttribute('aria-checked', 'true');
      if (alCambiar) alCambiar(g.dataset.grupo, b.dataset.v);
    };
  });
}
function elegido(raiz, grupo) { var b = $('[data-grupo="' + grupo + '"] .chip.on', raiz); return b ? b.dataset.v : ''; }
function leerMonto(input) { var v = String(input.value).replace(/\s/g, '').replace(',', '.'); var n = Number(v); return isFinite(n) ? Math.round(n * 100) / 100 : NaN; }

function nombresCuentas(e, conTarjeta) {
  return e.cuentas.filter(function (c) { return c.tipo.indexOf('solo ver') < 0 && (conTarjeta || !esTarjeta(e, c.nombre)); }).map(function (c) { return c.nombre; });
}
function subtiposDe(v) {
  return String(v.subtipos || '').replace(/\(.*?\)/g, '').split(',').map(function (s) { s = s.trim(); return s.charAt(0).toUpperCase() + s.slice(1); }).filter(Boolean);
}
function sobresFlexi(e) { var a = ahorro(e); return e.sobres.filter(function (s) { return s.donde === a; }).map(function (s) { return s.nombre; }); }

// Anotar en dos pasos: 1) cuánto (teclado grande) y con qué; 2) en qué. Tocar el rubro guarda.
var ICONOS = [[/comida|super|almuerzo/i, 'i-comida'], [/g[ée]nesis|pareja|cita/i, 'i-corazon'], [/yu-?gi|carta|juego/i, 'i-cartas'], [/ropa|zapato/i, 'i-ropa'],
  [/transporte|bus|pasaje|gasolina/i, 'i-bus'], [/eventual|regalo|viaje/i, 'i-regalo'], [/sueldo|quincena|gs3dl|rectificadora|negocio/i, 'i-billete'], [/pozo|rueda/i, 'i-ahorros']];
function iconoDe(n) { var x = ICONOS.find(function (i) { return i[0].test(n); }); return x ? x[1] : 'i-puntos'; }
function mosaico(items) {
  return '<div class="mosaico">' + items.map(function (i) {
    return '<button type="button" class="rubro-btn" data-op="' + esc(i.op) + '">' + svg(i.icono || iconoDe(i.t)) + '<span>' + esc(i.t) + '</span>' + (i.s ? '<span class="sub num">' + esc(i.s) + '</span>' : '') + '</button>';
  }).join('') + '</div>';
}
function abrirAnotar(pre) {
  var e = estadoVisto(); if (!e) return;
  pre = pre || {};
  // Con todo ya elegido (cobro, meter o sacar del ahorro, pozo) solo se pide el monto
  var directo = (pre.tipo === 'Mover' && !!pre.destino) || (pre.tipo === 'Ingreso' && !!pre.categoria);
  var est = { paso: 1, tipo: pre.tipo || 'Gasto', txt: pre.monto ? String(redondo(pre.monto)).replace('.', ',') : '', puesto: !!pre.monto,
    cuenta: pre.cuenta || principal(e), destino: pre.destino || '', cat: pre.categoria || '', ref: pre.ref || '', fecha: hoyISO(), nota: '', sub2: '', otro: false };
  var ayer = (function () { var d = new Date(); d.setDate(d.getDate() - 1); return d.getFullYear() + '-' + dos(d.getMonth() + 1) + '-' + dos(d.getDate()); })();
  function monto() { return redondo(est.txt.replace(',', '.')); }
  function verMonto() { return '$' + (est.txt || '0'); }
  function titulo() {
    if (!directo) return 'Anotar';
    if (est.tipo === 'Mover') return est.destino === ahorro(e) ? 'Meter al ahorro' : 'Sacar del ahorro';
    return est.ref ? 'Te pagó ' + est.ref : est.cat;
  }

  function paso1() {
    var h = cabecera(titulo());
    if (!directo) h += '<div class="seg" role="tablist">' + [['Gasto', 'Gasté'], ['Ingreso', 'Me entró'], ['Mover', 'Moví']].map(function (t) {
      return '<button type="button" role="tab" data-tipo="' + t[0] + '" class="' + (t[0] === est.tipo ? 'on' : '') + '" aria-selected="' + (t[0] === est.tipo) + '">' + t[1] + '</button>';
    }).join('') + '</div>';
    h += '<output class="an-monto num" aria-live="polite">' + verMonto() + '</output>';
    if (est.tipo === 'Mover') h += '<p class="ayuda centro">' + (directo ? 'De ' + esc(est.cuenta) + ' a ' + esc(est.destino) + (est.ref ? ' · ' + esc(est.ref) : '') : 'De una cuenta tuya a otra, o para pagar una tarjeta.') + '</p>';
    else h += '<div class="campo"><span>' + (est.tipo === 'Gasto' ? '¿Con qué pagaste?' : '¿A dónde entró?') + '</span><div class="cuentas">' + chips('cuenta', nombresCuentas(e, est.tipo === 'Gasto'), est.cuenta) + '</div></div>';
    return h + '<div class="teclas">' + ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', '<'].map(function (k) {
      return '<button type="button" data-k="' + k + '"' + (k === '<' ? ' aria-label="Borrar"' : (k === ',' ? ' aria-label="Coma"' : '')) + '>' + (k === '<' ? svg('i-borrar') : k) + '</button>';
    }).join('') + '</div><button class="btn prim ancho alto" type="button" id="an-sigue">' + (directo ? svg('i-check', 'p') + 'Guardar' : 'Siguiente') + '</button>';
  }

  function paso2() {
    var frase = est.tipo === 'Gasto' ? 'con ' + est.cuenta : (est.tipo === 'Ingreso' ? 'a ' + est.cuenta : '');
    var esOtro = est.fecha !== hoyISO() && est.fecha !== ayer;
    var h = '<div class="hoja-cab"><button class="icono-btn" type="button" id="an-atras" aria-label="Volver">' + svg('i-izq') + '</button><h2 id="hoja-titulo" class="num">' + plata(monto()) + ' <span class="sub">' + esc(frase) + '</span></h2>' +
      '<button class="icono-btn" type="button" data-cerrar="1" aria-label="Cerrar">' + svg('i-x') + '</button></div>';
    var abajo = '<div class="campo"><span>¿Cuándo?</span>' + chips('dia', [{ v: hoyISO(), t: 'Hoy' }, { v: ayer, t: 'Ayer' }, { v: 'otro', t: esOtro ? fechaCorta(est.fecha) : 'Otro día' }], est.otro || esOtro ? 'otro' : est.fecha) +
      (est.otro ? '<input type="date" id="an-fecha" aria-label="Fecha" max="' + hoyISO() + '" value="' + est.fecha + '">' : '') + '</div>' +
      '<div class="campo"><input id="an-nota" maxlength="120" autocomplete="off" aria-label="Nota opcional" placeholder="Nota (si quieres)" value="' + esc(est.nota) + '"></div>';
    if (est.tipo === 'Gasto') {
      var items = [];
      if (est.sub2 === 'fijo') items = e.fijos.map(function (f) { return { op: 'f|' + f.nombre, t: f.nombre, s: plata(f.monto), icono: 'i-repetir' }; });
      else {
        e.variables.forEach(function (v) {
          var subs = v.tope ? subtiposDe(v) : [];
          if (subs.length) subs.forEach(function (s) { items.push({ op: 'v|' + v.nombre + '|' + s, t: s }); });
          else items.push({ op: 'v|' + v.nombre + '|', t: v.nombre });
        });
        items.push({ op: 'fijo', t: 'Pago fijo', icono: 'i-repetir' });
      }
      h += abajo + '<div class="campo"><span>' + (est.sub2 === 'fijo' ? '¿Qué pago fijo?' : '¿En qué fue? Toca y se guarda') + '</span>' + mosaico(items) + '</div>';
    } else if (est.tipo === 'Ingreso') {
      if (est.sub2 === 'cobro') {
        var ps = e.meDeben.filter(function (p) { return p.falta > 0; });
        h += abajo + '<div class="campo"><span>¿Quién te pagó?</span>' + (ps.length ? mosaico(ps.map(function (p) { return { op: 'c|' + p.nombre, t: p.nombre, s: 'debe ' + plata(p.falta), icono: 'i-personas' }; })) : '<p class="vacio">Nadie te debe.</p>') + '</div>';
      } else {
        var cats = String((e.ajustes && e.ajustes.categorias_ingreso) || 'Sueldo, Negocio, Cobro, Otro').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        if (cats.indexOf('Cobro') < 0) cats.push('Cobro');
        h += abajo + '<div class="campo"><span>¿De qué? Toca y se guarda</span>' + mosaico(cats.map(function (c) { return c === 'Cobro' ? { op: 'cobro', t: 'Me pagaron una deuda', icono: 'i-personas' } : { op: 'i|' + c, t: c }; })) + '</div>';
      }
    } else {
      var cs = nombresCuentas(e, true);
      if (esTarjeta(e, est.cuenta)) est.cuenta = principal(e);
      if (!est.destino || est.destino === est.cuenta) est.destino = cs.filter(function (c) { return c !== est.cuenta; })[0];
      h += '<div class="campo"><span>Salió de</span><div class="cuentas">' + chips('cuenta', nombresCuentas(e, false), est.cuenta) + '</div></div>' +
        '<div class="campo"><span>Entró a</span><div class="cuentas">' + chips('destino', cs.filter(function (c) { return c !== est.cuenta; }), est.destino) + '</div></div>';
      if (est.destino === ahorro(e) || est.cuenta === ahorro(e)) {
        var sb = sobresFlexi(e);
        if (sb.indexOf(est.ref) < 0) est.ref = sb[0] || '';
        h += '<div class="campo"><span>' + (est.destino === ahorro(e) ? '¿Para qué es?' : '¿De cuál sobre sale?') + '</span>' + chips('ref', sb, est.ref) + '</div>';
      } else est.ref = '';
      h += abajo + '<button class="btn prim ancho alto" type="button" id="an-guardar">' + svg('i-check', 'p') + 'Guardar</button>';
    }
    return h;
  }

  abrirHoja('<div class="anotar"></div>', function (hoja) {
    var caja = $('.anotar', hoja), guardado = false;
    function pinta() {
      caja.innerHTML = est.paso === 1 ? paso1() : paso2();
      $('[data-cerrar]', caja).onclick = cerrarHoja;
      hoja.scrollTop = 0;
      enlazarChips(caja, function (g, v) {
        leeNota();
        if (g === 'cuenta') { est.cuenta = v; if (est.paso === 2) pinta(); }
        else if (g === 'destino') { est.destino = v; pinta(); }
        else if (g === 'ref') est.ref = v;
        else if (g === 'dia') { est.otro = v === 'otro'; if (!est.otro) est.fecha = v; pinta(); }
      });
    }
    function leeNota() { var n = $('#an-nota', caja), f = $('#an-fecha', caja); if (n) est.nota = n.value.trim(); if (f && f.value) est.fecha = f.value; }
    function tecla(k) {
      if (k === '<') est.txt = est.puesto ? '' : est.txt.slice(0, -1);
      else {
        if (est.puesto) est.txt = '';
        var lleno = /,\d\d$/.test(est.txt) || (est.txt.indexOf(',') < 0 && est.txt.length >= 6);
        if (k === ',') { if (est.txt.indexOf(',') < 0) est.txt = (est.txt || '0') + ','; }
        else if (!lleno) est.txt = (est.txt === '0' ? '' : est.txt) + k;
      }
      est.puesto = false;
      $('.an-monto', caja).textContent = verMonto();
    }
    function sigue() {
      if (!(monto() > 0)) { aviso('Primero pon cuánto fue'); return; }
      if (directo) return guardar({});
      est.paso = 2; pinta();
    }
    function guardar(x) {
      if (guardado) return; // doble toque
      guardado = true;
      leeNota();
      var m = monto(), d = Object.assign({ fecha: est.fecha || hoyISO(), tipo: est.tipo, monto: m, nota: est.nota, cuenta: est.cuenta }, x);
      if (est.tipo === 'Ingreso') {
        d.seccion = 'Ingreso'; d.categoria = d.categoria || est.cat; d.ref = d.ref || (/cobro/i.test(d.categoria) ? est.ref : '');
        if (/pozo/i.test(d.categoria)) { var r = e.sobres.find(function (s) { return /^rueda/i.test(s.nombre); }); if (r) d.ref = r.nombre; }
      } else if (est.tipo === 'Mover') {
        if (esTarjeta(e, est.destino)) { cerrarHoja(); pagarTarjeta(e, est.destino, m, est.cuenta, d.fecha, d.nota); aviso('Pago de la ' + est.destino + ' anotado'); return; }
        d.seccion = 'Mover'; d.categoria = 'Entre cuentas'; d.destino = est.destino; d.ref = est.ref;
      }
      cerrarHoja();
      var id = nuevoMov(d);
      if (d.tipo === 'Ingreso' && /cobro|pozo|otro/i.test(d.categoria) && ahorro(e) && d.cuenta !== ahorro(e)) {
        aviso('Anotado. ¿Lo mandas a ' + ahorro(e) + '?', 'Mandar', function () { abrirAnotar({ tipo: 'Mover', cuenta: d.cuenta, destino: ahorro(e), monto: m, ref: sobrePrincipal(e) }); });
      } else aviso('Anotado: ' + (d.tipo === 'Mover' ? d.cuenta + ' a ' + d.destino : (d.subtipo || d.ref || d.categoria)) + ', ' + plata(m), 'Deshacer', function () { quitarMov(id); });
    }
    caja.onclick = function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.k) return tecla(b.dataset.k);
      if (b.dataset.tipo) { est.tipo = b.dataset.tipo; est.sub2 = ''; est.ref = ''; est.destino = ''; if (est.tipo !== 'Gasto' && esTarjeta(e, est.cuenta)) est.cuenta = principal(e); return pinta(); }
      if (b.id === 'an-sigue') return sigue();
      if (b.id === 'an-guardar') return guardar({});
      if (b.id === 'an-atras') { leeNota(); if (est.sub2) est.sub2 = ''; else est.paso = 1; return pinta(); }
      if (b.dataset.op) {
        var p = b.dataset.op.split('|');
        if (p[0] === 'fijo' || p[0] === 'cobro') { leeNota(); est.sub2 = p[0]; return pinta(); }
        if (p[0] === 'v') return guardar({ seccion: 'S3 Variables', categoria: p[1], subtipo: p[2] });
        if (p[0] === 'f') return guardar({ seccion: 'S2 Fijos', categoria: 'Fijo', ref: p[1] });
        if (p[0] === 'c') return guardar({ categoria: 'Cobro', ref: p[1] });
        if (p[0] === 'i') return guardar({ categoria: p[1] });
      }
    };
    pinta();
  });
}

// «Pagado» de una deuda o de un fijo
function abrirPagado(tipo, nombre) {
  var e = estadoVisto(), item, monto, cuenta;
  if (tipo === 'deuda') {
    item = e.deudas.find(function (d) { return d.nombre === nombre; }); if (!item) return;
    // cuota 0 = este mes no toca (cuotas por mes del Sheet): el monto queda en blanco para escribirlo
    monto = item.cuota === 0 ? null : Math.min(item.cuota || item.queda, item.queda); cuenta = item.desde || principal(e);
  } else {
    item = e.fijos.find(function (f) { return f.nombre === nombre; }); if (!item) return;
    monto = item.frecuencia === 'Mensual' ? Math.max(0, item.monto - item.pagadoMes) || item.monto : item.monto; cuenta = item.cuenta || principal(e);
  }
  var html = cabecera('Pagado: ' + nombre) + '<form novalidate>' +
    '<label class="campo"><span>Monto</span><input class="monto-in num" name="monto" inputmode="decimal" placeholder="0,00" value="' + (monto == null ? '' : String(monto.toFixed(2)).replace('.', ',')) + '"></label>' +
    (tipo === 'deuda' && item.cuota === 0 ? '<p class="ayuda">Según tu plan, este mes no toca cuota. Si igual pagas, escribe cuánto.</p>' : '') +
    '<div class="campo"><span>Se pagó con</span>' + chips('cuenta', nombresCuentas(e, true), cuenta) + '</div>' +
    '<label class="campo"><span>Fecha</span><input type="date" name="fecha" value="' + hoyISO() + '"></label>' +
    (tipo === 'deuda' ? '<p class="ayuda">Quedan ' + plata(item.queda) + '. Al llegar a cero se cierra sola.</p>' : '') +
    '<button class="btn prim ancho" type="submit">' + svg('i-check', 'p') + 'Confirmar pago</button></form>';
  abrirHoja(html, function (hoja) {
    enlazarChips(hoja);
    $('form', hoja).onsubmit = function (ev) {
      ev.preventDefault();
      var m = leerMonto($('[name=monto]', hoja));
      if (!(m > 0)) { aviso('Escribe el monto'); return; }
      var d = { fecha: $('[name=fecha]', hoja).value || hoyISO(), monto: m, cuenta: elegido(hoja, 'cuenta'), ref: nombre };
      if (tipo === 'deuda') { d.tipo = 'Pago'; d.seccion = 'S1 Deudas'; d.categoria = 'Deuda'; }
      else { d.tipo = 'Gasto'; d.seccion = 'S2 Fijos'; d.categoria = 'Fijo'; }
      var termina = tipo === 'deuda' && m >= item.queda - 0.005;
      cerrarHoja();
      nuevoMov(d);
      if (termina) { petalos(); aviso('¡' + nombre + ' terminada!'); }
    };
  });
}

function abrirCobro(nombre) {
  var e = estadoVisto(), p = e.meDeben.find(function (x) { return x.nombre === nombre; });
  abrirAnotar({ tipo: 'Ingreso', categoria: 'Cobro', ref: nombre, monto: p ? p.falta : '' });
}

function abrirCorregir(cuenta) {
  var e = estadoVisto(), c = e.cuentas.find(function (x) { return x.nombre === cuenta; }); if (!c) return;
  var html = cabecera('Saldo real: ' + cuenta) + '<form novalidate>' +
    '<p class="ayuda">La app cree que hay <b>' + plata(c.estimado) + '</b>. Escribe lo que dice el banco (o lo que hay en la billetera). La diferencia se guarda como ajuste' +
    (cuenta === ahorro(e) ? ' y cuenta como interés ganado de ' + sobrePrincipal(e) : '') + '.</p>' +
    '<label class="campo"><span>Saldo real hoy</span><input class="monto-in num" name="monto" inputmode="decimal" placeholder="' + String((c.estimado || 0).toFixed(2)).replace('.', ',') + '"></label>' +
    (c.fechaReal ? '<p class="ayuda">Última vez corregido: ' + esc(fechaCorta(c.fechaReal)) + '.</p>' : '') +
    '<button class="btn prim ancho" type="submit">' + svg('i-check', 'p') + 'Guardar saldo</button></form>';
  abrirHoja(html, function (hoja) {
    setTimeout(function () { $('[name=monto]', hoja).focus(); }, 300);
    $('form', hoja).onsubmit = function (ev) {
      ev.preventDefault();
      var m = leerMonto($('[name=monto]', hoja));
      if (!isFinite(m) || $('[name=monto]', hoja).value === '') { aviso('Escribe el saldo'); return; }
      var dif = m - (c.estimado || 0);
      cerrarHoja();
      encolar({ t: 'saldo', cuenta: cuenta, monto: m, fecha: hoyISO() });
      aviso(Math.abs(dif) < 0.005 ? 'Cuadra exacto' : 'Ajuste de ' + (dif > 0 ? '+' : '−') + plata(Math.abs(dif), true) + ' guardado');
    };
  });
}

// Corregir lo que se debe (tarjeta o deuda) con el valor real del banco o de la persona.
// Tarjeta: sube = cargo (Gasto en la tarjeta); baja = abono sin cuenta (Mover → tarjeta). Deuda: baja = pago sin cuenta.
function abrirCorregirDeuda(nombre) {
  var e = estadoVisto(); if (!e) return;
  var esT = nombre.indexOf('__t:') === 0, t = esT ? nombre.slice(4) : '', d = esT ? diferidoTarjeta(e, t) : e.deudas.find(function (x) { return x.nombre === nombre; });
  if (!esT && !d) return;
  var ahora = esT ? redondo(comprasTarjeta(e, t) + (d ? d.queda : 0)) : d.queda, titulo = esT ? t : d.nombre;
  var html = cabecera('Corregir: ' + titulo) + '<form novalidate>' +
    '<p class="ayuda">La app dice que debes <b>' + plata(ahora) + '</b>. Escribe lo que dice ' + (esT ? 'la app del banco como deuda total' : 'el banco o la persona') +
    '. La diferencia se guarda como corrección y no toca tus cuentas.</p>' +
    '<label class="campo"><span>Lo que debes de verdad hoy</span><input class="monto-in num" name="monto" inputmode="decimal" placeholder="' + String(ahora.toFixed(2)).replace('.', ',') + '"></label>' +
    '<button class="btn prim ancho" type="submit">' + svg('i-check', 'p') + 'Guardar</button></form>';
  abrirHoja(html, function (hoja) {
    setTimeout(function () { $('[name=monto]', hoja).focus(); }, 300);
    $('form', hoja).onsubmit = function (ev) {
      ev.preventDefault();
      var inp = $('[name=monto]', hoja), m = leerMonto(inp);
      if (inp.value === '' || !isFinite(m) || m < 0) { aviso('Escribe cuánto debes'); return; }
      var dif = Math.round((m - ahora) * 100) / 100;
      if (Math.abs(dif) < 0.005) { cerrarHoja(); aviso('Cuadra exacto'); return; }
      var base = { seccion: esT ? 'Cuentas' : 'S1 Deudas', categoria: 'Corrección', nota: 'Corrección: ' + plata(ahora, true) + ' → ' + plata(m, true) };
      if (esT && dif > 0) nuevoMov(Object.assign(base, { tipo: 'Gasto', monto: dif, cuenta: t, destino: '', ref: '' }));
      else if (esT) { // baja: primero las compras y luego lo diferido
        var baja = -dif, deCompras = d ? Math.min(baja, comprasTarjeta(e, t)) : baja, deCuotas = redondo(baja - deCompras), acc = [];
        if (deCompras > 0) acc.push({ t: 'mov', d: Object.assign({ fecha: hoyISO() }, base, { tipo: 'Mover', monto: deCompras, cuenta: '', destino: t, ref: '' }) });
        if (deCuotas > 0) acc.push({ t: 'mov', d: Object.assign({ fecha: hoyISO() }, base, { seccion: 'S1 Deudas', tipo: 'Pago', monto: deCuotas, cuenta: '', destino: '', ref: t }) });
        encolarVarias(acc);
      }
      else if (dif < 0) nuevoMov(Object.assign(base, { tipo: 'Pago', monto: -dif, cuenta: '', destino: '', ref: d.nombre }));
      else { aviso('Por ahora una deuda solo se puede bajar aquí. Si subió, avísale a Claude y la sube en el Sheet.'); return; }
      cerrarHoja();
      aviso('Corregido: ahora debes ' + plata(m, true));
    };
  });
}

function abrirNuevaDeuda() {
  var e = estadoVisto();
  var html = cabecera('Nueva deuda') + '<form novalidate>' +
    '<label class="campo"><span>Nombre</span><input name="nombre" maxlength="40" autocomplete="off" placeholder="Ej.: Préstamo bici"></label>' +
    '<label class="campo"><span>A quién se le debe</span><input name="aQuien" maxlength="40" autocomplete="off"></label>' +
    '<div class="dos"><label class="campo"><span>Cuánto debes</span><input name="saldo" inputmode="decimal" placeholder="0,00"></label>' +
    '<label class="campo"><span>Cuota</span><input name="cuota" inputmode="decimal" placeholder="0,00"></label></div>' +
    '<div class="campo"><span>Cada cuánto</span>' + chips('frecuencia', ['Mensual', 'Semanal', 'Una vez'], 'Mensual') + '</div>' +
    '<label class="campo"><span>Cuándo se paga</span><input name="cuando" maxlength="40" placeholder="Ej.: Fin de mes"></label>' +
    '<div class="campo"><span>Se paga desde</span>' + chips('desde', nombresCuentas(e, false), principal(e)) + '</div>' +
    '<label class="campo"><span>Nota (opcional)</span><input name="nota" maxlength="120"></label>' +
    '<button class="btn prim ancho" type="submit">' + svg('i-check', 'p') + 'Crear deuda</button></form>';
  abrirHoja(html, function (hoja) {
    enlazarChips(hoja);
    $('form', hoja).onsubmit = function (ev) {
      ev.preventDefault();
      var nombre = $('[name=nombre]', hoja).value.trim(), saldo = leerMonto($('[name=saldo]', hoja)), cuota = leerMonto($('[name=cuota]', hoja));
      if (!nombre) { aviso('Ponle un nombre'); return; }
      if (e.deudas.some(function (d) { return d.nombre.toLowerCase() === nombre.toLowerCase(); })) { aviso('Ya hay una deuda con ese nombre'); return; }
      if (!(saldo > 0)) { aviso('Escribe cuánto debes'); return; }
      cerrarHoja();
      encolar({ t: 'deuda', d: { nombre: nombre, aQuien: $('[name=aQuien]', hoja).value.trim() || nombre, saldo: saldo, cuota: cuota > 0 ? cuota : '',
        frecuencia: elegido(hoja, 'frecuencia'), cuando: $('[name=cuando]', hoja).value.trim(), desde: elegido(hoja, 'desde'), nota: $('[name=nota]', hoja).value.trim() } });
    };
  });
}

function quitarMov(id) {
  if (sincronizando) { setTimeout(function () { quitarMov(id); }, 300); return; } // esperar a saber si ya llegó al Sheet
  var i = cola.findIndex(function (a) { return a.id === id && a.t !== 'borrar'; });
  if (i >= 0) { cola.splice(i, 1); LS.set('cola', cola); pintarPendientes(); pintar(); }
  else encolar({ t: 'borrar', id: id });
  aviso('Borrado');
}
function confirmarBorrar(id) {
  var e = estadoVisto(), m = e.movs.find(function (x) { return x.id === id; }); if (!m) return;
  abrirHoja(cabecera(m.fecha === hoyISO() ? 'Hoy' : fechaCorta(m.fecha)) + '<div class="card">' + filaMov(m, false) + '</div>' +
    '<p class="ayuda">Si lo borras, se quita también del Sheet y los saldos vuelven a como estaban.</p>' +
    '<div class="dos"><button class="btn" type="button" data-cerrar="1">Dejarlo</button><button class="btn peligro" type="button" id="si-borrar">' + svg('i-basura', 'p') + 'Borrar</button></div>',
  function (hoja) {
    $('#si-borrar', hoja).onclick = function () {
      cerrarHoja();
      quitarMov(id);
    };
  });
}

function abrirAjustes() {
  var html = cabecera('Ajustes') + '<div class="conexion">' +
    '<div class="card"><span class="etiqueta">Conexión</span><p class="sub">' + (cfg && cfg.demo ? 'Modo de prueba (datos inventados).' : 'Conectado a tu Sheet.') + '</p>' +
    '<p class="sub">Cambios sin subir: ' + cola.length + (servidor ? ' · última copia del Sheet: ' + esc(fechaCorta(servidor.hoy)) : '') + '</p></div>' +
    '<button class="btn ancho" type="button" id="aj-sync">' + svg('i-sync', 'p') + 'Subir y actualizar ahora</button>' +
    '<button class="btn peligro ancho" type="button" id="aj-salir">Desconectar este celular</button>' +
    '<p class="ayuda">Kakeibo ' + VERSION + '. Tus datos viven en tu Sheet; el celular guarda una copia para funcionar sin internet.</p></div>';
  abrirHoja(html, function (hoja) {
    $('#aj-sync', hoja).onclick = function () { cerrarHoja(); sincronizar(); };
    $('#aj-salir', hoja).onclick = function () {
      if (cola.length && !confirm('Hay ' + cola.length + ' cambios sin subir y se perderán. ¿Desconectar igual?')) return;
      LS.del('cfg'); LS.del('estado'); LS.del('cola'); cfg = null; servidor = null; cola = [];
      cerrarHoja(); pintarPendientes(); pintar();
    };
  });
}

// ---------- primera vez: conectar ----------
function vistaConexion() {
  return '<div class="card conexion"><h2>Conecta tu Sheet</h2>' +
    '<p class="sub">Copia el enlace de conexión que te dio Claude y pégalo aquí. Se hace una sola vez: el celular lo recuerda.</p>' +
    '<label class="campo"><span>Enlace de conexión</span><input id="cx-url" inputmode="url" autocomplete="off" placeholder="https://…#u=…&k=…"></label>' +
    '<label class="campo"><span>Clave (solo si el enlace no la trae)</span><input id="cx-k" autocomplete="off"></label>' +
    '<button class="btn prim ancho" type="button" id="cx-ok">' + svg('i-check', 'p') + 'Conectar</button></div>';
}
function enlazarConexion() {
  $('#cx-ok').onclick = function () {
    var url = $('#cx-url').value.trim(), k = $('#cx-k').value.trim();
    var i = url.indexOf('#');
    if (i >= 0) { var p = new URLSearchParams(url.slice(i + 1)); if (p.get('u')) { url = p.get('u'); k = p.get('k') || k; } }
    if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url) || !k) { aviso('Revisa el enlace y la clave'); return; }
    conectar(url, k);
  };
}
function conectar(url, k) {
  cfg = { url: url, k: k }; LS.set('cfg', cfg); servidor = null; cola = []; LS.set('cola', cola);
  pintar();
  sincronizar().then(function () {
    if (!servidor) { aviso('No pude leer el Sheet. Revisa el enlace y la clave'); LS.del('cfg'); cfg = null; pintar(); }
    else { aviso('Conectado a tu Sheet'); guardarFijo(); }
  });
}
// Pide al celular no borrar lo guardado (la conexión) aunque pase tiempo sin abrir la app.
function guardarFijo() { try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {} }
function leerEnlaceConexion() {
  var h = location.hash.slice(1);
  if (!h) return;
  if (h === 'demo') { history.replaceState(null, '', location.pathname + location.search); cfg = { demo: true }; LS.set('cfg', cfg); servidor = copia(DEMO); LS.set('estado', servidor); return; }
  var p = new URLSearchParams(h), url = p.get('u'), k = p.get('k');
  history.replaceState(null, '', location.pathname + location.search);
  if (url && k && /^https:\/\/script\.google\.com\//.test(url)) conectar(url, k);
}

// ---------- avisos y pétalos ----------
var tAviso = null;
function aviso(txt, boton, accion) {
  var a = $('#aviso');
  a.innerHTML = '<span>' + esc(txt) + '</span>' + (boton ? '<button type="button">' + esc(boton) + '</button>' : '');
  a.classList.remove('oculto');
  if (boton) $('button', a).onclick = function () { a.classList.add('oculto'); accion(); };
  clearTimeout(tAviso);
  tAviso = setTimeout(function () { a.classList.add('oculto'); }, boton ? 7000 : 3200);
}
function petalos() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var c = $('#petalos');
  for (var i = 0; i < 26; i++) {
    var p = document.createElement('i');
    p.className = 'petalo';
    p.style.left = Math.random() * 100 + 'vw';
    p.style.setProperty('--dx', (Math.random() * 120 - 60) + 'px');
    p.style.animationDelay = (Math.random() * 0.6) + 's';
    c.appendChild(p);
  }
  setTimeout(function () { c.innerHTML = ''; }, 3200);
}

// ---------- modo de prueba (datos inventados, nada real) ----------
var DEMO = {
  ok: true, hoy: hoyISO(),
  deudas: [
    { nombre: 'Préstamo tío', aQuien: 'Tío', saldo: 1200, cuota: 200, frecuencia: 'Mensual', cuando: 'Fin de mes', pagado: 400, queda: 800, estado: 'Activa', desde: 'Banco', nota: 'Ejemplo' },
    { nombre: 'Tarjeta A', aQuien: 'Banco A', saldo: 300, cuota: 150, frecuencia: 'Mensual', cuando: 'Día 5', pagado: 150, queda: 150, estado: 'Activa', desde: 'Banco', nota: '' },
    { nombre: 'Celular', aQuien: 'Tienda', saldo: 90, cuota: 90, frecuencia: 'Una vez', cuando: '15', pagado: 90, queda: 0, estado: 'Terminada', desde: 'Banco', nota: '' }
  ],
  meDeben: [{ nombre: 'Amigo 1', monto: 30, cobrado: 0, falta: 30, nota: '' }, { nombre: 'Amigo 2', monto: 50, cobrado: 20, falta: 30, nota: '' }],
  fijos: [
    { nombre: 'Internet', monto: 25, frecuencia: 'Mensual', dia: '20', cuenta: 'Banco', hasta: '', pagadoMes: 0, estadoMes: 'Pendiente', nota: '' },
    { nombre: 'Música', monto: 6, frecuencia: 'Mensual', dia: '10', cuenta: 'Tarjeta', hasta: '', pagadoMes: 6, estadoMes: 'Pagado', nota: '' }
  ],
  porPagarTarjeta: 6,
  variables: [
    { nombre: 'Comida y gustos', subtipos: 'Comida, Transporte, Juegos, Ropa, Otros', tope: 300, margen: 0.1, gastado: 224, queda: 76, estado: 'Verde', porDia: 5 },
    { nombre: 'Eventuales', subtipos: 'Regalos, viajes, imprevistos (sin tope)', tope: null, margen: null, gastado: 0, queda: null, estado: '—', porDia: null }
  ],
  sobres: [
    { nombre: 'Colchón', donde: 'Ahorros', meta: 1500, para: 'sep-2027', saldo: 420, nota: 'Ejemplo de sobre' },
    { nombre: 'VOO por comprar', donde: 'Ahorros', aporte: '75', meta: 150, para: 'Cada 2 meses', saldo: 150, nota: 'Ejemplo' },
    { nombre: 'Japón', donde: 'Ahorros', meta: 1900, para: 'oct-2027', saldo: 60, nota: '' },
    { nombre: 'Rueda (ejemplo)', donde: 'Rueda', meta: 360, para: '2027-03-23', saldo: 360, nota: '' },
    { nombre: 'VOO comprado', donde: 'Hapi', saldo: 0, nota: 'Lo ya invertido' }
  ],
  cuentas: [
    { nombre: 'Banco', tipo: 'Débito', estimado: 310.5, real: 310.5, fechaReal: hoyISO() },
    { nombre: 'Ahorros', tipo: 'Ahorro (4,75 % al año)', estimado: 630, real: 630, fechaReal: (function () { var d = new Date(Date.now() - 20 * 864e5); return d.getFullYear() + '-' + dos(d.getMonth() + 1) + '-' + dos(d.getDate()); })() },
    { nombre: 'Efectivo', tipo: 'Efectivo', estimado: 25, real: null, fechaReal: '' },
    { nombre: 'Tarjeta', tipo: 'Tarjeta (lo que se debe)', estimado: 6, real: null, fechaReal: '' },
    { nombre: 'Tarjeta A', tipo: 'Tarjeta (lo que se debe)', estimado: 0, real: null, fechaReal: '' }
  ],
  ajustes: { cupo_tarjetas: 500, tasa_flexi_anual: 0.0475, margen_topes: 0.1, voo_compra: 150, voo_meses_compra: '1,2,3,4,5,6,7,8,9,10,11,12', categorias_ingreso: 'Sueldo, Negocio, Cobro, Pozo de la rueda, Otro' },
  movs: [
    { fecha: hoyISO(), tipo: 'Gasto', seccion: 'S3 Variables', categoria: 'Comida y gustos', subtipo: 'Juegos', monto: 15, cuenta: 'Banco', destino: '', ref: '', nota: 'Ejemplo', id: 'demo1' },
    { fecha: hoyISO(), tipo: 'Ingreso', seccion: 'Ingreso', categoria: 'Negocio', subtipo: '', monto: 35, cuenta: 'Banco', destino: '', ref: '', nota: 'Ejemplo', id: 'demo2' }
  ]
};
// en modo de prueba lo anotado se aplica a la copia local, sin internet
function demoAplicar() {
  var e = estadoVisto(); if (!e) return;
  e.movs.forEach(function (m) { delete m.pendiente; });
  e.deudas.forEach(function (d) { delete d.pendiente; });
  cola = []; servidor = e; guardarLocal(); pintarPendientes(); pintar();
}

// ---------- arranque ----------
document.addEventListener('click', function (ev) {
  var t = ev.target.closest('button'); if (!t) return;
  if (t.closest('.nav') && t.dataset.v) { vista = t.dataset.v; abiertos = {}; pintar(); window.scrollTo(0, 0); return; }
  if (t.id === 'fab') return abrirAnotar(vista === 'tarjetas' && tarjetaVer ? { cuenta: tarjetaVer } : null);
  if (t.id === 'btn-sync') return sincronizar();
  if (t.id === 'btn-ajustes') return abrirAjustes();
  if (t.dataset.corregir) return abrirCorregir(t.dataset.corregir);
  if (t.dataset.corregirDeuda) return abrirCorregirDeuda(t.dataset.corregirDeuda);
  if (t.dataset.verTarjeta) { tarjetaVer = t.dataset.verTarjeta; return pintar(); }
  if (t.dataset.gastoTarjeta) return abrirAnotar({ cuenta: t.dataset.gastoTarjeta });
  if (t.dataset.pagarTarjeta) return abrirPagarTarjeta(t.dataset.pagarTarjeta);
  if (t.dataset.plegar) { var kp = t.dataset.plegar; if (abiertos[kp]) delete abiertos[kp]; else abiertos[kp] = true; return pintar(); }
  if (t.dataset.ir) { vista = t.dataset.ir; abiertos = {}; mesVer = null; pintar(); window.scrollTo(0, 0); return; }
  if (t.dataset.pagar) { var p = t.dataset.pagar.split('|'); return abrirPagado(p[0], p.slice(1).join('|')); }
  if (t.dataset.cobro) return abrirCobro(t.dataset.cobro);
  if (t.dataset.nuevaDeuda) return abrirNuevaDeuda();
  if (t.dataset.borrar) return confirmarBorrar(t.dataset.borrar);
  if (t.dataset.alFlexi) { var e2 = estadoVisto(); return abrirAnotar({ tipo: 'Mover', cuenta: principal(e2), destino: ahorro(e2), ref: sobrePrincipal(e2) }); }
  if (t.dataset.meter) {
    var e3 = estadoVisto(), s3 = e3.sobres.find(function (x) { return x.nombre === t.dataset.meter; }), ap = Number(s3 && s3.aporte);
    return abrirAnotar({ tipo: 'Mover', cuenta: principal(e3), destino: ahorro(e3), ref: t.dataset.meter, monto: ap > 0 ? ap : '' });
  }
  if (t.dataset.sacar) { var e4 = estadoVisto(); return abrirAnotar({ tipo: 'Mover', cuenta: ahorro(e4), destino: principal(e4), ref: t.dataset.sacar }); }
  if (t.dataset.pasar) return abrirEntreSobres(t.dataset.pasar);
  if (t.dataset.voo) return abrirCompraVOO();
  if (t.dataset.pozo) {
    var e5 = estadoVisto(), s5 = e5.sobres.find(function (x) { return x.nombre === t.dataset.pozo; });
    var catPozo = String((e5.ajustes && e5.ajustes.categorias_ingreso) || '').split(',').map(function (x) { return x.trim(); }).filter(function (x) { return /pozo/i.test(x); })[0] || 'Pozo de la rueda';
    return abrirAnotar({ tipo: 'Ingreso', categoria: catPozo, cuenta: ahorro(e5), monto: s5 ? s5.meta : '' });
  }
  if (t.dataset.mes) {
    var ym = (mesVer || mesDe(hoyISO())).split('-'), d = new Date(+ym[0], +ym[1] - 1 + Number(t.dataset.mes), 1);
    mesVer = d.getFullYear() + '-' + dos(d.getMonth() + 1); pintar();
  }
});
$('#velo').addEventListener('click', cerrarHoja);
window.addEventListener('popstate', function () { cerrarHoja(true); });
window.addEventListener('online', function () { sinRed = false; sincronizar(true); });
document.addEventListener('visibilitychange', function () { if (!document.hidden) sincronizar(true); });

leerEnlaceConexion();
pintarPendientes();
pintar();
if (cfg && !cfg.demo) { sincronizar(true); guardarFijo(); }

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').then(function (reg) { reg.update(); });
  var recargado = false;
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (recargado || !$('#hoja').classList.contains('oculto')) return;
    recargado = true; location.reload();
  });
}
