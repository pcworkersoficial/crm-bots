// Plantillas por rubro para la fábrica de bots: llenan el formulario con lo típico de cada negocio.
// Todo lo que depende del negocio real (precios, horarios, dirección) va marcado con [completar: ...]:
// la fábrica no deja crear el bot mientras quede alguna marca, así el bot nunca inventa datos.
// menu_opciones y areas son para los bots que se arman desde la Plantilla de n8n (una opción o área por renglón).

const C = (que) => `[completar: ${que}]`;

const PLANTILLAS = [
  {
    id: 'ferreteria',
    nombre: 'Ferretería, corralón o pinturería',
    datos: {
      menu_opciones: 'Productos y precios\nPresupuestos para obra\nHorarios y ubicación\nEnvíos y formas de pago',
      areas: 'Ventas\nPresupuestos para obra',
      tono: 'cercano', tratamiento: 'vos',
      rubro: `Somos una ferretería ${C('barrio o ciudad')}. Vendemos ${C('rubros principales: herramientas, pinturas, electricidad, sanitarios...')}.`,
      horarios: C('días y horarios de atención'),
      direccion: C('dirección y zonas a las que llegan'),
      envios: C('si hacen envíos, a qué zonas, costo o desde cuánto es gratis'),
      pagos: C('efectivo, transferencia, tarjetas, cuotas'),
      productos: C('lista de productos y precios, o decí que los precios se consultan'),
      faq: '¿Tienen stock de X? → Si no está en la lista de productos, consultalo con el equipo y derivá.\n¿Hacen presupuestos para obras? → Sí, derivá con lo que necesita (materiales y cantidades).\n¿Me lo guardan? → Derivá para que lo confirme una persona.',
      derivar_cuando: 'Presupuestos por cantidad o para obra, consultas de stock que no estén en la lista, reclamos, o cuando pidan hablar con alguien.',
      extra: 'Si preguntan por un producto, pedí medida, marca o uso para poder orientar. Nunca confirmes stock ni reserves mercadería.',
    },
  },
  {
    id: 'servicio-tecnico',
    nombre: 'Servicio técnico (PC, celulares, electrodomésticos)',
    datos: {
      menu_opciones: 'Presupuesto de una reparación\nEstado de mi equipo\nPrecios de servicios\nHorarios y ubicación',
      areas: 'Reparaciones\nVentas',
      tono: 'cercano', tratamiento: 'vos',
      rubro: `Somos un servicio técnico de ${C('qué reparan')} en ${C('barrio o ciudad')}.`,
      horarios: C('días y horarios de atención y de retiro de equipos'),
      direccion: C('dirección, y si retiran a domicilio'),
      envios: C('si retiran y entregan a domicilio, zonas y costo'),
      pagos: C('medios de pago'),
      productos: C('servicios con precio fijo (ej: formateo, cambio de pantalla) y lo que se presupuesta'),
      faq: '¿Cuánto sale arreglar X? → Si no está en la lista, se presupuesta después de revisar el equipo: derivá.\n¿Cuánto tarda? → No prometas plazos: derivá.\n¿Cómo está mi equipo? → No tenés acceso al estado de las reparaciones: derivá.',
      derivar_cuando: 'Presupuestos de reparación, estado de un equipo que dejaron, garantías y reclamos, o cuando pidan hablar con alguien.',
      extra: 'Antes de derivar un presupuesto, pedí marca, modelo y qué le pasa al equipo, de a una pregunta por vez.',
    },
  },
  {
    id: 'comercio',
    nombre: 'Comercio o tienda (ropa, regalos, almacén)',
    datos: {
      menu_opciones: 'Productos y precios\nEnvíos y formas de pago\nHorarios y ubicación\nCambios y devoluciones',
      areas: 'Ventas\nCambios y reclamos',
      tono: 'cercano', tratamiento: 'vos',
      rubro: `Somos ${C('tipo de negocio')} en ${C('barrio o ciudad')}. Vendemos ${C('qué venden')}.`,
      horarios: C('días y horarios'),
      direccion: C('dirección del local'),
      envios: C('envíos, zonas, costo y plazos'),
      pagos: C('medios de pago'),
      productos: C('productos y precios, o dónde se ven (web, Instagram)'),
      faq: '¿Tienen talle/color X? → Si no está en la información, consultalo con el equipo y derivá.\n¿Hacen cambios? → ' + C('política de cambios'),
      derivar_cuando: 'Consultas de stock que no estén en la información, pedidos para confirmar, cambios y reclamos, o cuando pidan hablar con alguien.',
      extra: 'Si quieren comprar, pedí qué producto, cantidad y cómo lo reciben, y derivá para que una persona confirme el pedido.',
    },
  },
  {
    id: 'gastronomia',
    nombre: 'Gastronomía y delivery',
    datos: {
      menu_opciones: 'Ver el menú\nHacer un pedido\nReservas\nHorarios y zonas de delivery',
      areas: 'Pedidos\nReservas',
      tono: 'cercano', tratamiento: 'vos',
      rubro: `Somos ${C('restaurante, rotisería, pizzería...')} en ${C('barrio o ciudad')}.`,
      horarios: C('días y horarios de cocina y de delivery'),
      direccion: C('dirección y zonas de delivery'),
      envios: C('costo de envío por zona y tiempo aproximado'),
      pagos: C('medios de pago'),
      productos: C('menú con precios'),
      faq: '¿Tienen opciones sin TACC o veganas? → Solo si está en el menú; si no, consultalo con el equipo.\n¿Puedo reservar? → ' + C('cómo se reserva'),
      derivar_cuando: 'Pedidos para confirmar, reservas, reclamos por un pedido, eventos o pedidos grandes, o cuando pidan hablar con alguien.',
      extra: 'Para tomar un pedido pedí: qué quiere, cantidades, dirección y forma de pago, de a una pregunta por vez. Después derivá para que lo confirme una persona; nunca confirmes vos el pedido ni el horario de entrega.',
    },
  },
  {
    id: 'salud',
    nombre: 'Consultorio o centro de salud',
    datos: {
      menu_opciones: 'Pedir un turno\nObras sociales y prepagas\nPrestaciones\nHorarios y ubicación',
      areas: 'Turnos\nAdministración',
      tono: 'profesional', tratamiento: 'usted',
      rubro: `Somos ${C('consultorio, centro médico, odontología, kinesiología...')} en ${C('barrio o ciudad')}.`,
      horarios: C('días y horarios de atención'),
      direccion: C('dirección y cómo llegar'),
      envios: '',
      pagos: C('obras sociales y prepagas que atienden, y medios de pago para particulares'),
      productos: C('especialidades y prestaciones, con precio de consulta particular si lo informan'),
      faq: '¿Atienden con mi obra social? → Solo con la lista de arriba; si no está, derivá.\n¿Me da un turno? → Pedí nombre, obra social y preferencia de día y horario, y derivá para que lo confirme una persona.',
      derivar_cuando: 'Turnos, consultas sobre síntomas o tratamientos, resultados, reclamos, o cuando pidan hablar con alguien.',
      extra: 'Nunca des indicaciones médicas ni opines sobre síntomas, medicación o estudios: derivá siempre. Ante una urgencia, indicá llamar al 107 o ir a la guardia más cercana.',
    },
  },
  {
    id: 'servicios',
    nombre: 'Servicios profesionales (estudio, oficios, agencia)',
    datos: {
      menu_opciones: 'Servicios y precios\nPedir un presupuesto\nHorarios y contacto',
      areas: 'Presupuestos\nAdministración',
      tono: 'profesional', tratamiento: 'vos',
      rubro: `Somos ${C('qué servicio ofrecen')} en ${C('zona')}.`,
      horarios: C('días y horarios'),
      direccion: C('dirección o zona de trabajo'),
      envios: '',
      pagos: C('medios de pago y cómo se cobra (seña, por hora, por trabajo)'),
      productos: C('servicios y, si los informan, precios de referencia'),
      faq: '¿Cuánto sale? → Si no está en la información, se presupuesta: pedí los detalles y derivá.',
      derivar_cuando: 'Presupuestos, coordinar una visita o reunión, reclamos, o cuando pidan hablar con alguien.',
      extra: 'Antes de derivar un presupuesto, pedí qué necesita, para cuándo y dónde, de a una pregunta por vez.',
    },
  },
];

module.exports = { PLANTILLAS, lista: () => PLANTILLAS.map((p) => ({ id: p.id, nombre: p.nombre, datos: p.datos })) };
