// Teléfonos que la gente escribe a mano en el chat de la web → número para WhatsApp (solo dígitos, con país).
// Pensado para Argentina: "11 5555-1234", "011 15 5555-1234", "+54 9 11 5555 1234", "0221 15 444-5555" → 549 + 10 dígitos.
// Si no se puede deducir con seguridad devuelve '' y el panel deja escribirlo a mano.

function telefonoWhatsApp(texto) {
  let d = String(texto || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  let resto;
  if (d.startsWith('54') && d.length >= 12) {
    resto = d.slice(2);
    if (resto.startsWith('9')) resto = resto.slice(1);
  } else if (d.length >= 11 && !d.startsWith('0') && !d.startsWith('15') && d.length !== 12) {
    // Otro país (ya trae su código): se deja como está.
    return d.length <= 15 ? d : '';
  } else {
    resto = d;
  }
  resto = resto.replace(/^0/, '');
  // Celular escrito con el 15 después del código de área (2, 3 o 4 dígitos): 11 15 5555 1234 → 11 5555 1234.
  if (resto.length === 12) {
    const largos = resto.startsWith('11') ? [2] : [3, 4, 2];
    for (const a of largos) {
      if (resto.slice(a, a + 2) === '15') { resto = resto.slice(0, a) + resto.slice(a + 2); break; }
    }
  }
  // "15 5555 1234" sin código de área: no se puede saber la zona.
  if (resto.startsWith('15')) return '';
  return resto.length === 10 ? '549' + resto : '';
}

module.exports = { telefonoWhatsApp };
