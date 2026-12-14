/**
 * Kakeibo · puente entre la app del celular y el Sheet.
 * Se pega en el Sheet → Extensiones → Apps Script (archivo Código.gs) y se implementa como «Aplicación web»
 * (ejecutar como: yo · quién tiene acceso: cualquier usuario).
 * La CLAVE real va solo en la copia privada; en el repositorio queda este marcador.
 * El Sheet hace todas las cuentas con sus fórmulas: aquí solo se leen sus valores y se escriben movimientos.
 */
var CLAVE = 'PON_AQUI_LA_CLAVE';
var TZ = 'America/Guayaquil';

// ---------- utilidades ----------
function salida_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function hoja_(n) {
  var h = SpreadsheetApp.getActive().getSheetByName(n);
  if (!h) throw new Error('Falta la pestaña «' + n + '»');
  return h;
}
function num_(v) { return typeof v === 'number' ? v : (v === '' || v == null ? null : Number(v)); }
function txt_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return v == null ? '' : String(v);
}
// Filas de una tabla con encabezado en la fila 1 hasta la primera fila cuyo A empieza con «TOTAL» o queda vacía al final.
function tabla_(nombre, ncol) {
  var h = hoja_(nombre);
  var n = h.getLastRow();
  if (n < 2) return [];
  return h.getRange(2, 1, n - 1, ncol).getValues();
}

// ---------- leer ----------
function estado_() {
  var ss = SpreadsheetApp.getActive();
  var deudas = [], meDeben = [];
  var s1 = tabla_('S1 Deudas', 12), enMeDeben = false;
  s1.forEach(function (r, i) {
    var a = txt_(r[0]);
    if (a === 'ME DEBEN') { enMeDeben = true; return; }
    if (!a || a === 'TOTAL' || a === 'Quién') return;
    if (!enMeDeben) {
      deudas.push({ fila: i + 2, nombre: a, aQuien: txt_(r[1]), saldo: num_(r[2]), cuota: num_(r[3]), frecuencia: txt_(r[4]),
        cuando: txt_(r[5]), pagado: num_(r[6]) || 0, queda: num_(r[7]) || 0, estado: txt_(r[8]), desde: txt_(r[10]), nota: txt_(r[11]) });
    } else {
      meDeben.push({ fila: i + 2, nombre: a, monto: num_(r[1]), cobrado: num_(r[2]) || 0, falta: num_(r[3]), nota: txt_(r[4]) });
    }
  });

  var fijos = [], porPagarTarjeta = 0;
  tabla_('S2 Fijos', 9).forEach(function (r) {
    var a = txt_(r[0]);
    if (!a || a.indexOf('TOTAL') === 0) return;
    if (a.indexOf('POR PAGAR') === 0) { porPagarTarjeta = num_(r[1]) || 0; return; }
    fijos.push({ nombre: a, monto: num_(r[1]), frecuencia: txt_(r[2]), dia: txt_(r[3]), cuenta: txt_(r[4]), hasta: txt_(r[5]),
      pagadoMes: num_(r[6]) || 0, estadoMes: txt_(r[7]), nota: txt_(r[8]) });
  });

  var variables = [];
  tabla_('S3 Variables', 8).forEach(function (r) {
    var a = txt_(r[0]);
    if (!a || a === 'TOTAL') return;
    variables.push({ nombre: a, subtipos: txt_(r[1]), tope: num_(r[2]), margen: num_(r[3]), gastado: num_(r[4]) || 0,
      queda: num_(r[5]), estado: txt_(r[6]), porDia: num_(r[7]) });
  });

  var sobres = [];
  tabla_('S4 Ahorros', 10).forEach(function (r) {
    var a = txt_(r[0]);
    if (!a || a.indexOf('TOTAL') === 0) return;
    sobres.push({ nombre: a, donde: txt_(r[1]), aporte: txt_(r[3]), cada: txt_(r[4]), meta: num_(r[5]),
      para: txt_(r[6]), saldo: num_(r[7]), avance: r[8], nota: txt_(r[9]) });
  });

  var cuentas = [];
  tabla_('Cuentas', 8).forEach(function (r) {
    var a = txt_(r[0]);
    if (!a) return;
    cuentas.push({ nombre: a, tipo: txt_(r[1]), estimado: num_(r[4]), real: num_(r[5]), fechaReal: txt_(r[6]), nota: txt_(r[7]) });
  });

  var ajustes = {};
  tabla_('Ajustes', 2).forEach(function (r) { var k = txt_(r[0]); if (k && /^[a-z_]+$/.test(k)) ajustes[k] = r[1]; });

  return { ok: true, hoy: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), deudas: deudas, meDeben: meDeben, fijos: fijos,
    porPagarTarjeta: porPagarTarjeta, variables: variables, sobres: sobres, cuentas: cuentas, ajustes: ajustes,
    movs: movimientos_() };
}

function hojaMov_() {
  var h = hoja_('Movimientos');
  if (h.getMaxColumns() < 12) h.insertColumnsAfter(h.getMaxColumns(), 12 - h.getMaxColumns());
  if (h.getRange(1, 12).getValue() !== 'id') h.getRange(1, 12).setValue('id').setFontWeight('bold');
  return h;
}

function movimientos_() {
  var h = hojaMov_(), n = h.getLastRow();
  if (n < 2) return [];
  var desde = Math.max(2, n - 1499);
  return h.getRange(desde, 1, n - desde + 1, 12).getValues().filter(function (r) { return r[0] !== ''; }).map(function (r) {
    return { fecha: txt_(r[0]), tipo: txt_(r[1]), seccion: txt_(r[2]), categoria: txt_(r[3]), subtipo: txt_(r[4]), monto: num_(r[5]) || 0,
      cuenta: txt_(r[6]), destino: txt_(r[7]), ref: txt_(r[8]), nota: txt_(r[9]), id: txt_(r[11]) };
  });
}

// ---------- escribir ----------
var TIPOS = ['Ingreso', 'Gasto', 'Pago', 'Mover', 'Ajuste'];

function fecha_(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) throw new Error('Fecha no válida');
  var p = String(s).split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
}

function idsExistentes_(h) {
  var n = h.getLastRow();
  if (n < 2) return {};
  var m = {};
  h.getRange(2, 12, n - 1, 1).getValues().forEach(function (r, i) { if (r[0]) m[String(r[0])] = i + 2; });
  return m;
}

function agregarMov_(h, ids, id, d) {
  if (!id || ids[id]) return; // ya estaba: el celular lo reenvió
  if (TIPOS.indexOf(d.tipo) < 0) throw new Error('Tipo no válido');
  var monto = Number(d.monto);
  if (!isFinite(monto) || (d.tipo !== 'Ajuste' && monto <= 0)) throw new Error('Monto no válido');
  var fila = [fecha_(d.fecha), d.tipo, d.seccion || '', d.categoria || '', d.subtipo || '', Math.round(monto * 100) / 100,
    d.cuenta || '', d.destino || '', d.ref || '', String(d.nota || '').slice(0, 200),
    Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'), id];
  var r = h.getLastRow() + 1;
  h.getRange(r, 1, 1, 12).setValues([fila]);
  h.getRange(r, 1).setNumberFormat('dd-mm-yyyy');
  ids[id] = r;
}

function borrarMov_(h, id) {
  var ids = idsExistentes_(h);
  if (ids[id]) h.deleteRow(ids[id]);
}

// Saldo real de una cuenta: guarda el ajuste (real − estimado) y la fecha.
function saldoReal_(h, ids, a) {
  var c = hoja_('Cuentas'), datos = c.getRange(2, 1, Math.max(1, c.getLastRow() - 1), 7).getValues();
  for (var i = 0; i < datos.length; i++) {
    if (String(datos[i][0]) !== a.cuenta) continue;
    var real = Math.round(Number(a.monto) * 100) / 100;
    if (!isFinite(real)) throw new Error('Saldo no válido');
    var dif = Math.round((real - Number(datos[i][4] || 0)) * 100) / 100, esAhorro = /^ahorro/i.test(String(datos[i][1]));
    if (dif !== 0) {
      agregarMov_(h, ids, a.id, { fecha: a.fecha, tipo: 'Ajuste', seccion: 'Cuentas', categoria: 'Saldo real',
        monto: dif, cuenta: a.cuenta,
        nota: esAhorro ? 'Interés o diferencia con el banco' : 'Diferencia con el saldo real' });
    }
    c.getRange(i + 2, 6, 1, 2).setValues([[real, fecha_(a.fecha)]]);
    c.getRange(i + 2, 7).setNumberFormat('dd-mm-yyyy');
    return;
  }
  throw new Error('No existe la cuenta');
}

// Deuda nueva: primera fila libre de la tabla de deudas (antes de TOTAL); si no hay, inserta una fila con sus fórmulas.
function nuevaDeuda_(d) {
  var h = hoja_('S1 Deudas'), col = h.getRange(1, 1, h.getLastRow(), 1).getValues();
  var total = -1;
  for (var i = 1; i < col.length; i++) if (String(col[i][0]) === 'TOTAL') { total = i + 1; break; }
  if (total < 0) throw new Error('No encuentro la fila TOTAL de deudas');
  for (i = 1; i < total - 1; i++) if (String(col[i][0]).toLowerCase() === String(d.nombre).toLowerCase()) throw new Error('Ya existe esa deuda');
  // fila libre = A vacía y con las fórmulas ya puestas en G
  var formulas = h.getRange(1, 7, total, 1).getFormulas();
  var fila = -1;
  for (i = 2; i < total; i++) if (col[i - 1][0] === '' && formulas[i - 1][0]) { fila = i; break; }
  if (fila < 0) {
    h.insertRowAfter(2); // dentro de la tabla: el TOTAL se estira solo
    fila = 3;
    h.getRange(2, 7, 1, 4).copyTo(h.getRange(fila, 7, 1, 4));
  }
  var saldo = Number(d.saldo), cuota = Number(d.cuota);
  if (!d.nombre || !(saldo > 0)) throw new Error('Falta nombre o saldo');
  h.getRange(fila, 1, 1, 6).setValues([[String(d.nombre).slice(0, 40), String(d.aQuien || d.nombre).slice(0, 40), saldo,
    cuota > 0 ? cuota : '', d.frecuencia || 'Mensual', d.cuando || '']]);
  h.getRange(fila, 11, 1, 2).setValues([[d.desde || '', String(d.nota || '').slice(0, 200)]]);
}

function doPost(e) {
  var p;
  try { p = JSON.parse(e.postData.contents); } catch (err) { return salida_({ ok: false, error: 'json' }); }
  if (p.k !== CLAVE) return salida_({ ok: false, error: 'clave' });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var hechas = [], errores = [];
  try {
    var h = hojaMov_(), ids = idsExistentes_(h);
    (p.acciones || []).forEach(function (a) {
      try {
        if (a.t === 'mov') agregarMov_(h, ids, a.id, a.d);
        else if (a.t === 'borrar') { borrarMov_(h, a.id); ids = idsExistentes_(h); }
        else if (a.t === 'saldo') saldoReal_(h, ids, a);
        else if (a.t === 'deuda') nuevaDeuda_(a.d);
        else throw new Error('Acción desconocida');
        hechas.push(a.id);
      } catch (err) {
        errores.push({ id: a.id, error: String(err.message || err) });
      }
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  var r = estado_();
  r.hechas = hechas;
  r.errores = errores;
  return salida_(r);
}

function doGet(e) {
  if (!e || !e.parameter || e.parameter.k !== CLAVE) return salida_({ ok: false, error: 'clave' });
  if (e.parameter.avisos === 'ver' && typeof verAvisos_ === 'function') return salida_(verAvisos_(e.parameter.hoy, e.parameter.hora));
  return salida_(estado_());
}
