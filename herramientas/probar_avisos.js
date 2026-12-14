// Pruebas de los avisos (apps-script/Avisos.gs) sin Google: node herramientas/probar_avisos.js [estado.json]
// Sin argumento usa datos inventados. Con un estado.json real, solo imprime los avisos de varias fechas.
const fs = require('fs'), vm = require('vm'), path = require('path');
const ctx = { TZ: 'America/Guayaquil', console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Avisos.gs'), 'utf8'), ctx);
const calc = (e, hoy, hora, mem) => ctx.calcularAvisos_(e, hoy, hora, mem || { enviados: {} });

const ejemplo = () => ({
  deudas: [
    { nombre: 'Banco', saldo: 1000, cuota: 100, frecuencia: 'Mensual', cuando: 'Fin de mes (vence el 16)', queda: 1000, estado: 'Activa', desde: 'Banco A' },
    { nombre: 'Amiga', saldo: 50, cuota: 50, frecuencia: 'Una vez', cuando: '2026-12-15', queda: 50, estado: 'Activa', desde: 'Banco A' },
    { nombre: 'Primo', saldo: 200, cuota: 0, frecuencia: 'Mensual', cuando: 'Fin de mes', queda: 200, estado: 'Activa', desde: 'Banco A' },
    { nombre: 'Vieja', saldo: 10, cuota: 10, frecuencia: 'Mensual', cuando: 'Fin de mes', queda: 0, estado: 'Terminada', desde: '' }
  ],
  meDeben: [{ nombre: 'Juan', monto: 30, falta: 30 }, { nombre: 'Ana', monto: 10, falta: 0 }],
  fijos: [
    { nombre: 'Música', monto: 6, frecuencia: 'Mensual', dia: '11', cuenta: 'Tarjeta X', pagadoMes: 0, estadoMes: 'Pendiente', nota: '' },
    { nombre: 'Teléfono', monto: 20, frecuencia: 'Mensual', dia: '18 (vence 23)', cuenta: 'Banco A', pagadoMes: 0, estadoMes: 'Pendiente', nota: '' },
    { nombre: 'Internet', monto: 25, frecuencia: 'Mensual', dia: 'Fin de mes', cuenta: 'Banco A', pagadoMes: 0, estadoMes: 'Pendiente', nota: '' },
    { nombre: 'Agua', monto: 8, frecuencia: 'Mensual', dia: '5', cuenta: 'Banco A', pagadoMes: 0, estadoMes: 'Pendiente', nota: '' },
    { nombre: 'Rueda', monto: 40, frecuencia: 'Semanal', dia: 'Martes', cuenta: 'Banco A', hasta: '2027-03-23', pagadoMes: 0, estadoMes: '—' }
  ],
  porPagarTarjeta: 17,
  variables: [
    { nombre: 'Supervivencia', tope: 200, gastado: 50, queda: 150, estado: 'Verde', porDia: 9 },
    { nombre: 'Gustos', tope: 100, gastado: 95, queda: 5, estado: 'Amarillo', porDia: 0.3 },
    { nombre: 'Eventuales', tope: null, gastado: 12, estado: '—' }
  ],
  sobres: [{ nombre: 'VOO por comprar', saldo: 75 }, { nombre: 'Rueda (vuelve 23-mar)', saldo: 360, meta: 360 }],
  cuentas: [
    { nombre: 'Banco A', tipo: 'Débito', estimado: 300, fechaReal: '2026-12-01' },
    { nombre: 'Ahorro B', tipo: 'Ahorro (4,75 % al año)', estimado: 500, fechaReal: '2026-12-12' },
    { nombre: 'Tarjeta X', tipo: 'Tarjeta (lo que se debe)', estimado: 17 }
  ],
  ajustes: { dia_quincena: 15, voo_aporte_mensual: 75, voo_compra: 150 },
  movs: [{ fecha: '2026-12-10', tipo: 'Gasto', ref: '', monto: 5 }]
});

if (process.argv[2]) {
  const e = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const fechas = process.argv.slice(3);
  (fechas.length ? fechas : ['2026-12-14', '2026-12-15', '2026-12-17', '2026-12-18', '2026-12-20', '2026-12-22', '2026-12-31', '2027-01-01', '2027-03-23'])
    .forEach(f => [8, 20].forEach(h => calc(e, f, h, { enviados: {}, semaforo: { mes: f.slice(0, 7), v: { Supervivencia: 'Verde', Gustos: 'Verde' } } }).avisos
      .forEach(a => console.log(`\n[${f} ${h}h] ${a.clave}\n${a.texto}`))));
  return;
}

let fallos = 0, n = 0;
function ok(cond, nombre) { n++; if (!cond) { fallos++; console.log('FALLA:', nombre); } }
const claves = r => r.avisos.map(a => a.clave);
const texto = r => r.avisos.map(a => a.texto).join('\n---\n');

// Quincena 15-dic (martes)
let r = calc(ejemplo(), '2026-12-15', 8);
let c = r.avisos.find(a => a.clave === 'cobro:2026-12-15');
ok(c, 'aviso de quincena');
ok(c && /Amiga/.test(c.texto) && /Teléfono/.test(c.texto), 'quincena: Amiga (fecha) y Teléfono (día 18)');
ok(c && !/Banco:/.test(c.texto) && !/Internet/.test(c.texto), 'quincena: sin cosas de fin de mes');
ok(!claves(r).some(k => k.startsWith('ded:Amiga')), 'Amiga no se repite el mismo día del cobro');
ok(claves(r).includes('sem7:Rueda:2026-12-15'), 'martes: rueda');
ok(claves(r).includes('sem:Gustos:1:2026-12'), 'semáforo: Gustos amarillo');
ok(/\$40/.test(texto(r)), 'rueda $40');

// Fin de mes 31-dic (jueves)
r = calc(ejemplo(), '2026-12-31', 8);
c = r.avisos.find(a => a.clave === 'cobro:2026-12-31');
ok(c && /Banco: <b>\$100/.test(c.texto), 'fin: Banco $100');
ok(c && /Internet/.test(c.texto) && /Agua/.test(c.texto) && /del mes que viene/.test(c.texto), 'fin: Internet y Agua del mes que viene');
ok(c && /Pagar la Tarjeta X: <b>\$17/.test(c.texto), 'fin: pagar tarjeta');
ok(c && !/Primo/.test(c.texto) && !/Vieja/.test(c.texto) && !/Música/.test(c.texto), 'fin: sin cuota 0, terminadas ni cargos a la tarjeta');
ok(c && /sobre VOO: \$75/.test(c.texto), 'fin: aporte VOO');

// Fin de mes que cae sábado → viernes (oct-2027: 31 es domingo → 29 viernes)
ok(claves(calc(ejemplo(), '2027-10-29', 9)).includes('cobro:2027-10-29'), 'fin de mes en fin de semana → viernes');
// Quincena en sábado (15-may-2027 es sábado) → viernes 14
ok(claves(calc(ejemplo(), '2027-05-14', 9)).includes('cobro:2027-05-14'), 'quincena en fin de semana → viernes');

// Ya pagado en el mes: no aparece
let e2 = ejemplo(); e2.movs.push({ fecha: '2026-12-31', tipo: 'Pago', ref: 'Banco', monto: 100 });
c = calc(e2, '2026-12-31', 8).avisos.find(a => a.clave.startsWith('cobro'));
ok(c && !/Banco:/.test(c.texto), 'deuda ya pagada no sale');

// Día antes de una deuda con fecha
ok(claves(calc(ejemplo(), '2026-12-14', 8)).includes('ded:Amiga:2026-12-14'), 'deuda con fecha: aviso el día antes');
// Atrasada
ok(claves(calc(ejemplo(), '2026-12-18', 8)).includes('ded:Amiga:2026-12-18'), 'deuda atrasada: aviso cada 3 días');
// Fijo el día 18 y el 22 (vence 23)
ok(claves(calc(ejemplo(), '2026-12-18', 8)).includes('fijo:Teléfono:2026-12-18'), 'fijo: el día que toca');
ok(claves(calc(ejemplo(), '2026-12-22', 8)).includes('fijo:Teléfono:2026-12-22'), 'fijo: el día antes de vencer');
e2 = ejemplo(); e2.fijos[1].estadoMes = 'Pagado';
ok(!claves(calc(e2, '2026-12-22', 8)).some(k => k.startsWith('fijo:')), 'fijo pagado: sin aviso');

// Horas: antes de las 8 no hay avisos de la mañana; de noche nada
ok(!claves(calc(ejemplo(), '2026-12-15', 7)).some(k => k.startsWith('cobro')), '7 h: todavía no');
ok(calc(ejemplo(), '2026-12-15', 23).avisos.length === 0, '23 h: silencio');
ok(calc(ejemplo(), '2026-12-15', 5).avisos.length === 0, '5 h: silencio');

// Ya enviado no se repite
r = calc(ejemplo(), '2026-12-15', 9, { enviados: { 'cobro:2026-12-15': 1 } });
ok(!claves(r).includes('cobro:2026-12-15'), 'no repetir lo enviado');
// Semáforo: si ya estaba amarillo, no repite; si pasa a rojo, avisa
r = calc(ejemplo(), '2026-12-16', 12, { enviados: {}, semaforo: { mes: '2026-12', v: { Gustos: 'Amarillo' } } });
ok(!claves(r).some(k => k.startsWith('sem:')), 'semáforo igual: sin aviso');
e2 = ejemplo(); e2.variables[1].estado = 'Rojo'; e2.variables[1].gastado = 112;
r = calc(e2, '2026-12-16', 12, { enviados: {}, semaforo: { mes: '2026-12', v: { Gustos: 'Amarillo' } } });
ok(claves(r).includes('sem:Gustos:2:2026-12') && /\$12 de más/.test(texto(r)), 'semáforo rojo');
ok(r.semaforo.v.Gustos === 'Rojo', 'semáforo se guarda');

// VOO con plata suficiente, cada 3 días
e2 = ejemplo(); e2.sobres[0].saldo = 150;
ok(claves(calc(e2, '2027-02-27', 8)).includes('voo:2027-02-27'), 'VOO: toca comprar');
ok(!claves(calc(e2, '2027-02-28', 8, { enviados: { 'voo:2027-02-27': 1 } })).some(k => k.startsWith('voo')), 'VOO: no al día siguiente');
ok(claves(calc(e2, '2027-03-02', 8, { enviados: { 'voo:2027-02-27': 1 } })).includes('voo:2027-03-02'), 'VOO: a los 3 días otra vez');

// Rueda: último día y después
r = calc(ejemplo(), '2027-03-23', 8);
ok(/\$20/.test(texto(r)) && /pozo/.test(texto(r)) && /\$360/.test(texto(r)), 'rueda: último pago $20 + pozo $360');
ok(/\$20/.test(texto(calc(ejemplo(), '2027-03-16', 8))), 'rueda 16-mar: $20');
ok(!claves(calc(ejemplo(), '2027-03-30', 8)).some(k => k.startsWith('sem7')), 'rueda terminada: sin aviso');

// Me deben el día 1 y fecha especial de julio
r = calc(ejemplo(), '2027-01-01', 8);
ok(claves(r).includes('deben:2027-01') && /Juan \$30/.test(texto(r)) && !/Ana/.test(texto(r)), 'me deben: solo lo que falta');
ok(claves(calc(ejemplo(), '2027-07-01', 8)).includes('fecha:2027-07-01'), 'julio: subir Gustos');

// Noche: sin anotar 3 días, resumen domingo
ok(claves(calc(ejemplo(), '2026-12-13', 20)).includes('anotar:2026-12-13'), 'no anotó en 3 días');
ok(!claves(calc(ejemplo(), '2026-12-12', 20)).some(k => k.startsWith('anotar')), '2 días: todavía no');
r = calc(ejemplo(), '2026-12-13', 20);
ok(claves(r).includes('resumen:2026-12-13'), 'resumen del domingo');
ok(/Banco A/.test(r.avisos.find(a => a.clave.startsWith('resumen')).texto) && !/Ahorro B y/.test(texto(r)), 'resumen: pide saldo real solo de la cuenta vieja');
ok(!claves(calc(ejemplo(), '2026-12-13', 12)).some(k => k.startsWith('resumen')), 'resumen solo de noche');

// Formato de plata y HTML
ok(ctx.plata_(1234.5) === '$1.234,50' && ctx.plata_(40) === '$40' && ctx.plata_(-12) === '−$12', 'formato de plata');
ok(ctx.h_('a<b>&') === 'a&lt;b&gt;&amp;', 'escapar HTML');

console.log(`${n - fallos} de ${n} pruebas bien`);
process.exit(fallos ? 1 : 0);
