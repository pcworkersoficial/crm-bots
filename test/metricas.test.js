const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/metricas');

const AHORA = Date.UTC(2026, 11, 8, 18, 0, 0) / 1000; // 15:00 en Buenos Aires
const H = 3600;

function falso({ paginas }) {
  return {
    estado: async () => ({ instance: { state: 'open' } }),
    chats: async () => [
      { remoteJid: '111@s.whatsapp.net', pushName: 'Ana', lastMessage: { key: { fromMe: false }, message: { conversation: '¿tienen stock?' }, messageTimestamp: AHORA - 40 * 60 } },
      { remoteJid: '222@s.whatsapp.net', pushName: 'Beto', lastMessage: { key: { fromMe: true }, message: { conversation: 'listo' }, messageTimestamp: AHORA - 2 * H } },
      { remoteJid: '333@s.whatsapp.net', pushName: 'Caro', lastMessage: { key: { fromMe: false }, message: { conversation: 'hola' }, messageTimestamp: AHORA - 5 * 60 } },
      { remoteJid: '999@g.us', pushName: 'Grupo' },
    ],
    mensajesTodos: async (inst, p) => ({ messages: { pages: paginas.length, records: paginas[p - 1] || [] } }),
  };
}
const msg = (jid, ts, deMi) => ({ key: { remoteJid: jid + '@s.whatsapp.net', fromMe: deMi }, messageTimestamp: ts });

test('cuenta charlas, mensajes por día, hora pico y pendientes', async () => {
  const p1 = [msg('111', AHORA - 40 * 60, false), msg('333', AHORA - 5 * 60, false), msg('222', AHORA - 2 * H, true), msg('222', AHORA - 2 * H - 60, false)];
  const p2 = [msg('444', AHORA - 3 * 86400, false), msg('444', AHORA - 3 * 86400 + 30, true), msg('555', AHORA - 9 * 86400, false)];
  const r = await M.calcular(falso({ paginas: [p1, p2] }), 'x', AHORA);
  assert.equal(r.estado, 'open');
  assert.equal(r.charlasHoy, 3);
  assert.equal(r.charlasSemana, 4); // el de hace 9 días no cuenta
  assert.deepEqual(r.mensajes, { entrantes: 4, salientes: 2 });
  assert.equal(r.dias.length, 7);
  assert.equal(r.dias[6].fecha, '2026-12-08');
  assert.deepEqual([r.dias[6].entrantes, r.dias[6].salientes], [3, 1]);
  assert.deepEqual([r.dias[3].entrantes, r.dias[3].salientes], [1, 1]);
  assert.equal(r.horas.reduce((a, b) => a + b, 0), 4);
  // Solo Ana: Caro escribió hace 5 min (todavía no cuenta) y a Beto ya le contestaron
  assert.deepEqual(r.sinResponder.map((c) => c.nombre), ['Ana']);
  assert.equal(r.contactosTotal, 3);
});

test('si Evolution no da mensajes, usa las charlas', async () => {
  const r = await M.calcular(falso({ paginas: [] }), 'x', AHORA);
  assert.equal(r.charlasHoy, 3);
  assert.deepEqual(r.mensajes, { entrantes: 0, salientes: 0 });
  assert.equal(r.picoHora, null);
});

test('días y horas en hora de Argentina', () => {
  assert.equal(M.dia(Date.UTC(2026, 11, 9, 2, 0) / 1000), '2026-12-08'); // 23 h del 8 en BA
  assert.equal(M.hora(Date.UTC(2026, 11, 9, 2, 0) / 1000), 23);
});
