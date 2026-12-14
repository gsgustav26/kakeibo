/**
 * Kakeibo · avisos por Telegram (Fase 4).
 * Va como archivo aparte («Avisos.gs») en el MISMO proyecto de Apps Script que Codigo.gs (usa su estado_() y TZ).
 * Una vez: ejecutar instalarAvisos() desde el editor (pide permisos) → queda revisando cada hora.
 * El token y el chat reales van solo en la copia privada; en el repositorio quedan estos marcadores.
 */
var TG_TOKEN = 'PON_AQUI_EL_TOKEN';
var TG_CHAT = 'PON_AQUI_EL_CHAT';

var AVISOS_CFG = {
  horaManana: 8,      // avisos del día (cobro, pagos, rueda, VOO)
  horaNoche: 20,      // resumen del domingo y «no has anotado»
  horaFin: 22,        // después de esta hora no se manda nada
  diasSinAnotar: 3,
  diasSaldoViejo: 7,
  ruedaEspeciales: { '2027-03-16': 20, '2027-03-23': 20 },
  fechas: [
    { f: '2027-07-01', t: 'Desde julio <b>Gustos sube a $150</b>. Cambia el tope en la pestaña «S3 Variables» (o pídemelo).' }
  ]
};

// ---------- fechas (todo con texto aaaa-mm-dd) ----------
function fd_(s) { var p = String(s).split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
function fi_(d) { return d.toISOString().slice(0, 10); }
function masDias_(s, n) { var d = fd_(s); d.setUTCDate(d.getUTCDate() + n); return fi_(d); }
function finMes_(s) { var d = fd_(s); return fi_(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))); }
function laboral_(s) { var d = fd_(s); while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1); return fi_(d); }
function esFecha_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s)); }
function diasEntre_(a, b) { return Math.round((fd_(b) - fd_(a)) / 86400000); }
var DIAS_ = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
var MESES_ = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
function corta_(s) { var d = fd_(s); return d.getUTCDate() + '-' + MESES_[d.getUTCMonth()]; }

function plata_(n) {
  n = Math.round((Number(n) || 0) * 100) / 100;
  var neg = n < 0, s = Math.abs(n).toFixed(2).split('.');
  var ent = s[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (neg ? '−$' : '$') + ent + (s[1] === '00' ? '' : ',' + s[1]);
}
function h_(t) { return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function primerNumero_(t) { var m = String(t).match(/\d+/); return m ? +m[0] : null; }
function vence_(t) { var m = String(t).match(/vence\s*(?:el\s*)?(\d+)/i); return m ? +m[1] : null; }

// ---------- qué toca pagar ----------
function esTarjeta_(e, cuenta) {
  return e.cuentas.some(function (c) { return c.nombre === cuenta && /^tarjeta/i.test(c.tipo); });
}
function pagadoEnMes_(e, ref, mes) {
  return e.movs.filter(function (m) { return m.tipo === 'Pago' && m.ref === ref && m.fecha.slice(0, 7) === mes; })
    .reduce(function (s, m) { return s + (m.monto || 0); }, 0);
}
// Fijo mensual: ¿a qué cobro le toca? día ≥ 28 o «fin de mes» → fin; 15–27 → quincena; 1–14 → fin (del mes anterior).
function cobroDeFijo_(dia) {
  if (/fin/i.test(dia)) return 'fin';
  var n = primerNumero_(dia);
  if (n == null) return null;
  return n >= 15 && n < 28 ? 'quincena' : 'fin';
}

// Lo que se paga con el cobro de hoy (cual = 'quincena' | 'fin').
function listaDelCobro_(e, hoy, cual) {
  var mes = hoy.slice(0, 7), lista = [];
  // hasta: fecha del siguiente cobro (fin de mes, o el 15 del mes que viene)
  var hasta = cual === 'quincena' ? finMes_(hoy) : masDias_(finMes_(hoy), 15);
  e.deudas.forEach(function (d) {
    if (d.estado !== 'Activa' || !(d.queda > 0)) return;
    if (esFecha_(d.cuando)) {
      if (d.cuando >= hoy && d.cuando < hasta || d.cuando < hoy && d.cuando.slice(0, 7) === mes)
        lista.push({ nombre: d.nombre, monto: d.queda, extra: (d.cuando < hoy ? 'atrasada, era para el ' : 'para el ') + corta_(d.cuando) });
      return;
    }
    var esFin = /fin de mes/i.test(d.cuando), esQuin = /quincena/i.test(d.cuando);
    if ((cual === 'fin' && (esFin || !esQuin)) || (cual === 'quincena' && esQuin)) {
      var cuota = Math.min(d.cuota || 0, d.queda), falta = cuota - pagadoEnMes_(e, d.nombre, mes);
      if (falta > 0.005) lista.push({ nombre: d.nombre, monto: falta, extra: d.desde ? 'desde ' + d.desde : '' });
    }
  });
  e.fijos.forEach(function (f) {
    if (f.frecuencia !== 'Mensual' || esTarjeta_(e, f.cuenta) || cobroDeFijo_(f.dia) !== cual) return;
    var n = primerNumero_(f.dia);
    if (cual === 'fin' && n != null && n < 15) { lista.push({ nombre: f.nombre, monto: f.monto, extra: 'del mes que viene' }); return; }
    var falta = f.monto - (f.pagadoMes || 0);
    if (falta > 0.005) lista.push({ nombre: f.nombre, monto: falta, extra: n != null ? 'día ' + n + (vence_(f.dia) ? ', vence el ' + vence_(f.dia) : '') : '' });
  });
  if (cual === 'fin' && e.porPagarTarjeta > 0.005) {
    var t = e.cuentas.filter(function (c) { return /^tarjeta/i.test(c.tipo); })[0];
    lista.push({ nombre: 'Pagar la ' + (t ? t.nombre : 'tarjeta'), monto: e.porPagarTarjeta, extra: 'lo que se cargó este mes' });
  }
  return lista;
}

// ---------- el corazón: decide qué avisos tocan (no manda nada) ----------
// e = estado_() · hoy = 'aaaa-mm-dd' · hora = 0–23 · mem = memoria guardada
// Devuelve { avisos: [{clave, texto}], semaforo: {...} }
function calcularAvisos_(e, hoy, hora, mem) {
  var C = AVISOS_CFG, av = [], env = (mem && mem.enviados) || {};
  var mes = hoy.slice(0, 7), dow = fd_(hoy).getUTCDay(), aj = e.ajustes || {};
  function poner(clave, texto) { if (!env[clave]) av.push({ clave: clave, texto: texto }); }
  function ultimo(pref) { // fecha más reciente en que se mandó un aviso con ese prefijo
    var u = ''; Object.keys(env).forEach(function (k) { if (k.indexOf(pref + ':') === 0 && k.slice(pref.length + 1) > u) u = k.slice(pref.length + 1); });
    return u;
  }
  var semaforo = { mes: mes, v: {} };
  if (hora < 7 || hora >= C.horaFin) return { avisos: [], semaforo: (mem && mem.semaforo) || semaforo };

  // 1) Semáforo de variables: a cualquier hora, solo cuando cambia a amarillo o rojo.
  var antes = (mem && mem.semaforo && mem.semaforo.mes === mes) ? mem.semaforo.v : {};
  var NIVEL = { 'Verde': 0, 'Amarillo': 1, 'Rojo': 2 };
  e.variables.forEach(function (v) {
    if (!v.tope) return;
    semaforo.v[v.nombre] = v.estado;
    var a = NIVEL[antes[v.nombre]] || 0, n = NIVEL[v.estado] || 0;
    if (n > a) {
      if (n === 1) poner('sem:' + v.nombre + ':1:' + mes, '🟡 <b>' + h_(v.nombre) + ' en amarillo</b>: llevas ' + plata_(v.gastado) + ' de ' + plata_(v.tope) +
        '. Quedan ' + plata_(v.queda) + ' hasta fin de mes' + (v.porDia > 0 ? ' (' + plata_(v.porDia) + ' por día)' : '') + '.');
      else poner('sem:' + v.nombre + ':2:' + mes, '🔴 <b>Te pasaste en ' + h_(v.nombre) + '</b>: ' + plata_(v.gastado) + ' de ' + plata_(v.tope) +
        ' (' + plata_(v.gastado - v.tope) + ' de más). Lo que gastes aquí sale del Colchón.');
    }
  });

  // 2) Avisos de la mañana.
  if (hora >= C.horaManana) {
    var quin = laboral_(mes + '-' + String(aj.dia_quincena || 15).padStart(2, '0'));
    var fin = laboral_(finMes_(hoy));
    var cobro = hoy === quin ? 'quincena' : (hoy === fin ? 'fin' : null);
    var enCobro = {};
    if (cobro) {
      var l = listaDelCobro_(e, hoy, cobro), total = 0, t = '💰 <b>Hoy cobras ' + (cobro === 'fin' ? 'el fin de mes' : 'la quincena') + '.</b>';
      if (l.length) {
        t += '\nPara pagar con este cobro:';
        l.forEach(function (x) { total += x.monto; enCobro[x.nombre] = 1; t += '\n• ' + h_(x.nombre) + ': <b>' + plata_(x.monto) + '</b>' + (x.extra ? ' (' + h_(x.extra) + ')' : ''); });
        t += '\nTotal: <b>' + plata_(total) + '</b>';
      } else t += '\nNo hay pagos pendientes para este cobro.';
      if (cobro === 'fin' && aj.voo_aporte_mensual) t += '\nAl sobre VOO: ' + plata_(aj.voo_aporte_mensual) + ' (Mover → Ahorro Flexible).';
      t += '\nLo que sobre → Colchón. Anota cada pago con «Pagado» en Kakeibo.';
      poner('cobro:' + hoy, t);
    }

    // Deudas con fecha fija: el día antes y el mismo día (si no entró en el aviso del cobro).
    e.deudas.forEach(function (d) {
      if (d.estado !== 'Activa' || !(d.queda > 0) || !esFecha_(d.cuando)) return;
      if (masDias_(hoy, 1) === d.cuando) poner('ded:' + d.nombre + ':' + hoy, '📌 Mañana (' + corta_(d.cuando) + ') toca pagar <b>' + h_(d.nombre) + ' ' + plata_(d.queda) + '</b>.');
      if (hoy === d.cuando && !enCobro[d.nombre]) poner('ded:' + d.nombre + ':' + hoy, '📌 Hoy toca pagar <b>' + h_(d.nombre) + ' ' + plata_(d.queda) + '</b>.');
      if (d.cuando < hoy && diasEntre_(d.cuando, hoy) % 3 === 0 && diasEntre_(d.cuando, hoy) <= 15)
        poner('ded:' + d.nombre + ':' + hoy, '⚠️ <b>' + h_(d.nombre) + ' ' + plata_(d.queda) + '</b> era para el ' + corta_(d.cuando) + ' y no está anotado como pagado. Si ya pagaste, toca «Pagado» en Kakeibo.');
    });

    // Fijos mensuales del banco: el día que toca y el día antes de que venza.
    var dia = fd_(hoy).getUTCDate();
    e.fijos.forEach(function (f) {
      if (f.frecuencia !== 'Mensual' || esTarjeta_(e, f.cuenta) || f.estadoMes === 'Pagado') return;
      var n = primerNumero_(f.dia), v = vence_(f.dia);
      if (n === dia && !(cobro && cobroDeFijo_(f.dia) === cobro)) poner('fijo:' + f.nombre + ':' + hoy, '📌 Hoy toca <b>' + h_(f.nombre) + ' ' + plata_(f.monto) + '</b>' + (v ? ' (vence el ' + v + ')' : '') + (f.nota ? '. ' + h_(f.nota) : '') + '.');
      if (v && v - 1 === dia) poner('fijo:' + f.nombre + ':' + hoy, '⏰ <b>' + h_(f.nombre) + ' ' + plata_(f.monto) + ' vence mañana</b> y no está anotado como pagado.');
    });

    // Fijos semanales (rueda): el día de la semana que toca.
    e.fijos.forEach(function (f) {
      if (f.frecuencia !== 'Semanal' || (f.hasta && hoy > f.hasta)) return;
      if (DIAS_[dow] !== String(f.dia).toLowerCase()) return;
      var monto = C.ruedaEspeciales[hoy] != null ? C.ruedaEspeciales[hoy] : f.monto;
      var t = '🔁 Hoy toca <b>' + h_(f.nombre) + ' ' + plata_(monto) + '</b>.';
      if (f.hasta && hoy === f.hasta) {
        var s = e.sobres.filter(function (x) { return x.nombre.indexOf(f.nombre) === 0; })[0];
        t += '\n🎉 Es el último pago y <b>hoy cobras el pozo' + (s && s.meta ? ' (' + plata_(s.meta) + ' tuyos)' : '') + '</b>. Anótalo en Kakeibo: Ahorros → «Me dieron el pozo» (va al Flexi).';
      } else if (f.hasta) {
        var quedan = Math.floor(diasEntre_(hoy, f.hasta) / 7);
        t += ' Después de hoy quedan ' + quedan + (quedan === 1 ? ' semana' : ' semanas') + ' (termina el ' + corta_(f.hasta) + ').';
      }
      poner('sem7:' + f.nombre + ':' + hoy, t);
    });

    // VOO: si el sobre ya llegó a la compra, recordar cada 3 días hasta que se compre.
    var voo = e.sobres.filter(function (x) { return /^VOO por comprar/i.test(x.nombre); })[0];
    var compra = Number(aj.voo_compra) || 150;
    if (voo && voo.saldo >= compra - 0.005) {
      var u = ultimo('voo');
      if (!u || diasEntre_(u, hoy) >= 3) poner('voo:' + hoy, '📈 Tienes <b>' + plata_(voo.saldo) + '</b> en el sobre «VOO por comprar». Toca comprar VOO: pasa la plata a Hapi y compra. En Kakeibo: Ahorros → «Ya compré VOO».');
    }

    // Me deben: el día 1 de cada mes.
    if (dia === 1) {
      var deben = e.meDeben.filter(function (m) { return m.falta > 0; });
      if (deben.length) {
        var tot = deben.reduce(function (s, m) { return s + m.falta; }, 0);
        poner('deben:' + mes, '🤝 Te deben <b>' + plata_(tot) + '</b>: ' + deben.map(function (m) { return h_(m.nombre) + ' ' + plata_(m.falta); }).join(', ') + '. Si alguien paga, anótalo con «Me pagó» (va al Flexi).');
      }
    }

    // Fechas especiales.
    C.fechas.forEach(function (x) { if (x.f === hoy) poner('fecha:' + hoy, '🗓️ ' + x.t); });
  }

  // 3) Avisos de la noche.
  if (hora >= C.horaNoche) {
    // No has anotado nada.
    if (e.movs.length) {
      var ultMov = e.movs.map(function (m) { return m.fecha; }).sort().pop();
      var sin = diasEntre_(ultMov, hoy), uA = ultimo('anotar');
      if (sin >= C.diasSinAnotar && (!uA || diasEntre_(uA, hoy) >= C.diasSinAnotar))
        poner('anotar:' + hoy, '✏️ Hace ' + sin + ' días que no anotas nada en Kakeibo (último: ' + corta_(ultMov) + '). ¿Se te pasó algún gasto?');
    }
    // Resumen del domingo.
    if (dow === 0) {
      var r = '📒 <b>Resumen de la semana</b>';
      e.variables.forEach(function (v) {
        if (!v.tope) { if (v.gastado) r += '\n• ' + h_(v.nombre) + ': ' + plata_(v.gastado) + ' este mes'; return; }
        var ic = v.estado === 'Rojo' ? '🔴' : v.estado === 'Amarillo' ? '🟡' : '🟢';
        r += '\n' + ic + ' ' + h_(v.nombre) + ': ' + plata_(v.gastado) + ' de ' + plata_(v.tope) + ' · quedan ' + plata_(v.queda) + (v.porDia > 0 ? ' (' + plata_(v.porDia) + '/día)' : '');
      });
      var pend = listaDelCobro_(e, hoy, 'quincena').concat(listaDelCobro_(e, hoy, 'fin'));
      var vistos = {}, totP = 0;
      pend.forEach(function (x) { if (!vistos[x.nombre]) { vistos[x.nombre] = 1; totP += x.monto; } });
      if (totP > 0) r += '\n💳 Pagos pendientes (quincena y fin de mes): ' + plata_(totP);
      var flexi = e.cuentas.filter(function (c) { return /^ahorro/i.test(c.tipo); })[0];
      if (flexi) r += '\n🏦 ' + h_(flexi.nombre) + ': ' + plata_(flexi.estimado);
      var viejas = e.cuentas.filter(function (c) {
        return /^(débito|debito|ahorro)/i.test(c.tipo) && (!c.fechaReal || diasEntre_(c.fechaReal, hoy) >= C.diasSaldoViejo);
      }).map(function (c) { return c.nombre; });
      if (viejas.length) r += '\n👉 Revisa en el banco y corrige el saldo real de ' + h_(viejas.join(' y ')) + ' (Inicio → toca la cuenta).';
      poner('resumen:' + hoy, r);
    }
  }
  return { avisos: av, semaforo: semaforo };
}

// ---------- lo que corre en Google ----------
function memoria_() {
  var p = PropertiesService.getScriptProperties().getProperty('avisos_memoria');
  try { return p ? JSON.parse(p) : {}; } catch (err) { return {}; }
}
function guardarMemoria_(m) {
  var lim = Utilities.formatDate(new Date(Date.now() - 60 * 86400000), TZ, 'yyyy-MM-dd');
  Object.keys(m.enviados || {}).forEach(function (k) { var f = k.match(/(\d{4}-\d{2}(-\d{2})?)$/); if (f && f[1] < lim.slice(0, f[1].length)) delete m.enviados[k]; });
  PropertiesService.getScriptProperties().setProperty('avisos_memoria', JSON.stringify(m));
}

function enviarTelegram_(texto) {
  var r = UrlFetchApp.fetch('https://api.telegram.org/bot' + TG_TOKEN + '/sendMessage', {
    method: 'post', muteHttpExceptions: true,
    payload: { chat_id: TG_CHAT, text: texto, parse_mode: 'HTML', disable_web_page_preview: 'true' }
  });
  return r.getResponseCode() === 200;
}

// La que corre cada hora.
function revisarAvisos() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    var ahora = new Date(), hoy = Utilities.formatDate(ahora, TZ, 'yyyy-MM-dd'), hora = Number(Utilities.formatDate(ahora, TZ, 'H'));
    var mem = memoria_(); mem.enviados = mem.enviados || {};
    var res = calcularAvisos_(estado_(), hoy, hora, mem);
    res.avisos.forEach(function (a) { if (enviarTelegram_(a.texto)) mem.enviados[a.clave] = 1; });
    mem.semaforo = res.semaforo;
    guardarMemoria_(mem);
  } finally { lock.releaseLock(); }
}

// Ver qué avisos tocarían (sin mandar). Lo usa doGet con ?avisos=ver&hoy=aaaa-mm-dd&hora=8
function verAvisos_(hoy, hora) {
  var ahora = new Date();
  hoy = esFecha_(hoy) ? hoy : Utilities.formatDate(ahora, TZ, 'yyyy-MM-dd');
  hora = hora === '' || hora == null || isNaN(+hora) ? Number(Utilities.formatDate(ahora, TZ, 'H')) : +hora;
  var mem = memoria_();
  return { ok: true, hoy: hoy, hora: hora, avisos: calcularAvisos_(estado_(), hoy, hora, mem).avisos,
    instalado: ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'revisarAvisos'; }) };
}

// Ejecutar UNA vez desde el editor. Pide permisos, deja la revisión cada hora y manda un mensaje de prueba.
function instalarAvisos() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'revisarAvisos') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('revisarAvisos').timeBased().everyHours(1).create();
  // Que el semáforo de hoy no dispare avisos viejos: se guarda el estado actual como punto de partida.
  var mem = memoria_(); mem.enviados = mem.enviados || {};
  var hoy = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  mem.semaforo = calcularAvisos_(estado_(), hoy, 12, mem).semaforo;
  guardarMemoria_(mem);
  var ok = enviarTelegram_('✅ <b>Kakeibo conectado.</b> Desde ahora te aviso aquí: cobros y qué pagar, deudas y fijos por vencer, rueda, VOO, semáforo de gastos, «Me deben» el día 1 y el resumen de los domingos.');
  Logger.log(ok ? 'Listo: avisos instalados y mensaje de prueba enviado.' : 'Avisos instalados, pero Telegram no respondió: revisa TG_TOKEN y TG_CHAT.');
}

function quitarAvisos() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'revisarAvisos') ScriptApp.deleteTrigger(t); });
  Logger.log('Avisos apagados.');
}
