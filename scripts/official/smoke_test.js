/**
 * ============================================================================
 * SUITE DE PRUEBAS DE HUMO ESCALONADA POR ENTREGABLE (SMOKE TEST)
 * ============================================================================
 * Proyecto: Finanzas Compartidas para Familias y Roomies
 * Repositorio: DesarrolloBackend-2026-402/23122722
 * Evaluación Bimodal Institucional · Universidad Autónoma de Sinaloa
 * Profesor Titular: Dr. Herman Geovany Ayala Zúñiga
 * ============================================================================
 * 
 * MODO DE USO:
 *   node scripts/smoke_test.js [--deliverable=<e1.1|e1.2|e2.1|e2.2|e3.1|e3.2|e4.1|e4.2|e5.1|e5.2|all>]
 * 
 * EJEMPLOS:
 *   node scripts/smoke_test.js --deliverable=e1.1   # Evalúa solo el hito e1.1 (Arquitectura, Docker, JWT)
 *   node scripts/smoke_test.js --deliverable=e1.2   # Evalúa hitos acumulados hasta e1.2 (Entidades y Catálogos)
 *   node scripts/smoke_test.js --deliverable=e5.1   # Evalúa seguridad ofensiva y BOLA
 *   node scripts/smoke_test.js --deliverable=e5.2   # Evalúa la suite completa final
 *   node scripts/smoke_test.js                      # Detecta automáticamente el entregable o evalúa e1.1
 */

const http = require('http');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || 'localhost';

// Orden cronológico acumulativo de entregables (10 entregables)
const ENTREGABLES_ORDEN = ['e1.1', 'e1.2', 'e2.1', 'e2.2', 'e3.1', 'e3.2', 'e4.1', 'e4.2', 'e5.1', 'e5.2'];

const METADATA_ENTREGABLES = {
  'e1.1': { nombre: 'Arquitectura Limpia, Docker y Autenticación JWT', tag: 'v0.1.0-e1.1' },
  'e1.2': { nombre: 'Entidades de Negocio, Catálogos e Índices B-Tree', tag: 'v0.1.0-e1.2' },
  'e2.1': { nombre: 'Búsqueda Avanzada, Paginación y Caché con Redis', tag: 'v0.2.0-e2.1' },
  'e2.2': { nombre: 'Transacciones Atómicas ACID y Pruebas Automatizadas', tag: 'v0.2.0-e2.2' },
  'e3.1': { nombre: 'Máquina de Estados y Procesamiento Asíncrono BullMQ', tag: 'v0.3.0-e3.1' },
  'e3.2': { nombre: 'Flujo de Eventos, Auditoría Inmutable y CQRS', tag: 'v0.3.0-e3.2' },
  'e4.1': { nombre: 'Módulo de Reportes Analíticos y Worker Threads', tag: 'v0.4.0-e4.1' },
  'e4.2': { nombre: 'Documentación OpenAPI/Swagger y Pruebas E2E', tag: 'v0.4.0-e4.2' },
  'e5.1': { nombre: 'Auditoría Ofensiva, BOLA/IDOR y Rate Limiting', tag: 'v0.5.0-e5.1' },
  'e5.2': { nombre: 'Evaluación de Carga k6 y Versión Final 1.0.0', tag: 'v1.0.0-final' }
};

const TODOS_LOS_ENDPOINTS = [
  {
    "path": "/api/v1/health",
    "method": "GET",
    "name": "Salud del Servidor y Conectividad DB/Redis",
    "expected": [
      200
    ],
    "entregable": "e1.1",
    "modulo": "Infraestructura",
    "body": null
  },
  {
    "path": "/",
    "method": "GET",
    "name": "Ruta Raíz del API",
    "expected": [
      200,
      404
    ],
    "entregable": "e1.1",
    "modulo": "Infraestructura",
    "body": null
  },
  {
    "path": "/api/v1/auth/register",
    "method": "POST",
    "name": "Registro de Usuarios (Validación DTO)",
    "expected": [
      201,
      400,
      409,
      422
    ],
    "entregable": "e1.1",
    "modulo": "Seguridad",
    "body": {
      "email": "smoke_test@uas.edu.mx"
    }
  },
  {
    "path": "/api/v1/auth/login",
    "method": "POST",
    "name": "Inicio de Sesión y Emisión JWT",
    "expected": [
      200,
      400,
      401,
      422
    ],
    "entregable": "e1.1",
    "modulo": "Seguridad",
    "body": {
      "email": "smoke_test@uas.edu.mx",
      "password": "bad_password"
    }
  },
  {
    "path": "/api/v1/auth/me",
    "method": "GET",
    "name": "Perfil Protegido por Token Bearer JWT",
    "expected": [
      200,
      401,
      403
    ],
    "entregable": "e1.1",
    "modulo": "Seguridad",
    "body": null
  },
  {
    "path": "/api/v1/auth/refresh-token",
    "method": "POST",
    "name": "Renovación de Credenciales (Refresh Token)",
    "expected": [
      200,
      400,
      401,
      404
    ],
    "entregable": "e1.1",
    "modulo": "Seguridad",
    "body": {
      "refreshToken": "smoke_test_token"
    }
  },
  {
    "path": "/api/v1/grupohogares",
    "method": "GET",
    "name": "Catálogo de GrupoHogar (Listado y Paginación)",
    "expected": [
      200,
      401,
      403
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: GrupoHogar",
    "body": null
  },
  {
    "path": "/api/v1/grupohogares",
    "method": "POST",
    "name": "Creación de GrupoHogar (Validación de Payload)",
    "expected": [
      201,
      400,
      401,
      403,
      409,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: GrupoHogar",
    "body": {}
  },
  {
    "path": "/api/v1/grupohogares/1",
    "method": "GET",
    "name": "Detalle Individual de GrupoHogar por ID",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: GrupoHogar",
    "body": null
  },
  {
    "path": "/api/v1/grupohogares/1",
    "method": "PATCH",
    "name": "Actualización de Atributos de GrupoHogar",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: GrupoHogar",
    "body": {}
  },
  {
    "path": "/api/v1/grupohogares/1",
    "method": "DELETE",
    "name": "Baja Lógica de GrupoHogar",
    "expected": [
      200,
      204,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: GrupoHogar",
    "body": null
  },
  {
    "path": "/api/v1/usuarios",
    "method": "GET",
    "name": "Catálogo de Usuario (Listado y Paginación)",
    "expected": [
      200,
      401,
      403
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: Usuario",
    "body": null
  },
  {
    "path": "/api/v1/usuarios",
    "method": "POST",
    "name": "Creación de Usuario (Validación de Payload)",
    "expected": [
      201,
      400,
      401,
      403,
      409,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: Usuario",
    "body": {}
  },
  {
    "path": "/api/v1/usuarios/1",
    "method": "GET",
    "name": "Detalle Individual de Usuario por ID",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: Usuario",
    "body": null
  },
  {
    "path": "/api/v1/usuarios/1",
    "method": "PATCH",
    "name": "Actualización de Atributos de Usuario",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: Usuario",
    "body": {}
  },
  {
    "path": "/api/v1/usuarios/1",
    "method": "DELETE",
    "name": "Baja Lógica de Usuario",
    "expected": [
      200,
      204,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: Usuario",
    "body": null
  },
  {
    "path": "/api/v1/categoriagastos",
    "method": "GET",
    "name": "Catálogo de CategoriaGasto (Listado y Paginación)",
    "expected": [
      200,
      401,
      403
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: CategoriaGasto",
    "body": null
  },
  {
    "path": "/api/v1/categoriagastos",
    "method": "POST",
    "name": "Creación de CategoriaGasto (Validación de Payload)",
    "expected": [
      201,
      400,
      401,
      403,
      409,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: CategoriaGasto",
    "body": {}
  },
  {
    "path": "/api/v1/categoriagastos/1",
    "method": "GET",
    "name": "Detalle Individual de CategoriaGasto por ID",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: CategoriaGasto",
    "body": null
  },
  {
    "path": "/api/v1/categoriagastos/1",
    "method": "PATCH",
    "name": "Actualización de Atributos de CategoriaGasto",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: CategoriaGasto",
    "body": {}
  },
  {
    "path": "/api/v1/categoriagastos/1",
    "method": "DELETE",
    "name": "Baja Lógica de CategoriaGasto",
    "expected": [
      200,
      204,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: CategoriaGasto",
    "body": null
  },
  {
    "path": "/api/v1/gastos",
    "method": "GET",
    "name": "Catálogo de Gasto (Listado y Paginación)",
    "expected": [
      200,
      401,
      403
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: Gasto",
    "body": null
  },
  {
    "path": "/api/v1/gastos",
    "method": "POST",
    "name": "Creación de Gasto (Validación de Payload)",
    "expected": [
      201,
      400,
      401,
      403,
      409,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: Gasto",
    "body": {}
  },
  {
    "path": "/api/v1/gastos/1",
    "method": "GET",
    "name": "Detalle Individual de Gasto por ID",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: Gasto",
    "body": null
  },
  {
    "path": "/api/v1/gastos/1",
    "method": "PATCH",
    "name": "Actualización de Atributos de Gasto",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: Gasto",
    "body": {}
  },
  {
    "path": "/api/v1/gastos/1",
    "method": "DELETE",
    "name": "Baja Lógica de Gasto",
    "expected": [
      200,
      204,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: Gasto",
    "body": null
  },
  {
    "path": "/api/v1/participaciongastos",
    "method": "GET",
    "name": "Catálogo de ParticipacionGasto (Listado y Paginación)",
    "expected": [
      200,
      401,
      403
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: ParticipacionGasto",
    "body": null
  },
  {
    "path": "/api/v1/participaciongastos",
    "method": "POST",
    "name": "Creación de ParticipacionGasto (Validación de Payload)",
    "expected": [
      201,
      400,
      401,
      403,
      409,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: ParticipacionGasto",
    "body": {}
  },
  {
    "path": "/api/v1/participaciongastos/1",
    "method": "GET",
    "name": "Detalle Individual de ParticipacionGasto por ID",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: ParticipacionGasto",
    "body": null
  },
  {
    "path": "/api/v1/participaciongastos/1",
    "method": "PATCH",
    "name": "Actualización de Atributos de ParticipacionGasto",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: ParticipacionGasto",
    "body": {}
  },
  {
    "path": "/api/v1/participaciongastos/1",
    "method": "DELETE",
    "name": "Baja Lógica de ParticipacionGasto",
    "expected": [
      200,
      204,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: ParticipacionGasto",
    "body": null
  },
  {
    "path": "/api/v1/liquidacionpagos",
    "method": "GET",
    "name": "Catálogo de LiquidacionPago (Listado y Paginación)",
    "expected": [
      200,
      401,
      403
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: LiquidacionPago",
    "body": null
  },
  {
    "path": "/api/v1/liquidacionpagos",
    "method": "POST",
    "name": "Creación de LiquidacionPago (Validación de Payload)",
    "expected": [
      201,
      400,
      401,
      403,
      409,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: LiquidacionPago",
    "body": {}
  },
  {
    "path": "/api/v1/liquidacionpagos/1",
    "method": "GET",
    "name": "Detalle Individual de LiquidacionPago por ID",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: LiquidacionPago",
    "body": null
  },
  {
    "path": "/api/v1/liquidacionpagos/1",
    "method": "PATCH",
    "name": "Actualización de Atributos de LiquidacionPago",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: LiquidacionPago",
    "body": {}
  },
  {
    "path": "/api/v1/liquidacionpagos/1",
    "method": "DELETE",
    "name": "Baja Lógica de LiquidacionPago",
    "expected": [
      200,
      204,
      401,
      403,
      404
    ],
    "entregable": "e1.2",
    "modulo": "Entidades: LiquidacionPago",
    "body": null
  },
  {
    "path": "/api/v1/gastos?grupo=1&categoria=1&mes=1",
    "method": "GET",
    "name": "Búsqueda con Filtros (/api/v1/gastos)",
    "expected": [
      200,
      400,
      401,
      403
    ],
    "entregable": "e2.1",
    "modulo": "Búsqueda y Filtros",
    "body": null
  },
  {
    "path": "/api/v1/gastos?page=1&limit=10&sortBy=id&order=DESC",
    "method": "GET",
    "name": "Paginación Estructurada (/api/v1/gastos)",
    "expected": [
      200,
      400,
      401,
      403
    ],
    "entregable": "e2.1",
    "modulo": "Búsqueda y Filtros",
    "body": null
  },
  {
    "path": "/api/v1/liquidaciones?pendiente=true",
    "method": "GET",
    "name": "Búsqueda con Filtros (/api/v1/liquidaciones)",
    "expected": [
      200,
      400,
      401,
      403
    ],
    "entregable": "e2.1",
    "modulo": "Búsqueda y Filtros",
    "body": null
  },
  {
    "path": "/api/v1/liquidaciones?page=1&limit=10&sortBy=id&order=DESC",
    "method": "GET",
    "name": "Paginación Estructurada (/api/v1/liquidaciones)",
    "expected": [
      200,
      400,
      401,
      403
    ],
    "entregable": "e2.1",
    "modulo": "Búsqueda y Filtros",
    "body": null
  },
  {
    "path": "/api/v1/liquidaciones/saldar",
    "method": "POST",
    "name": "Operación Transaccional ACID: POST /api/v1/liquidaciones/saldar",
    "expected": [
      201,
      409,
      401,
      403
    ],
    "entregable": "e2.2",
    "modulo": "Transacciones ACID",
    "body": {}
  },
  {
    "path": "/api/v1/liquidacionpagos/1/estado",
    "method": "PATCH",
    "name": "Transición General en LiquidacionPago",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e3.1",
    "modulo": "Máquina de Estados",
    "body": {
      "estado": "CONFIRMADO"
    }
  },
  {
    "path": "/api/v1/liquidacionpagos/1/calculada_pendiente",
    "method": "PATCH",
    "name": "Transición a 'Calculada_Pendiente' en LiquidacionPago",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e3.1",
    "modulo": "Máquina de Estados",
    "body": {}
  },
  {
    "path": "/api/v1/liquidacionpagos/1/notificada",
    "method": "PATCH",
    "name": "Transición a 'Notificada' en LiquidacionPago",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e3.1",
    "modulo": "Máquina de Estados",
    "body": {}
  },
  {
    "path": "/api/v1/liquidacionpagos/1/pagada_en_revision",
    "method": "PATCH",
    "name": "Transición a 'Pagada_En_Revision' en LiquidacionPago",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e3.1",
    "modulo": "Máquina de Estados",
    "body": {}
  },
  {
    "path": "/api/v1/liquidacionpagos/1/verificada_liquidada",
    "method": "PATCH",
    "name": "Transición a 'Verificada_Liquidada' en LiquidacionPago",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e3.1",
    "modulo": "Máquina de Estados",
    "body": {}
  },
  {
    "path": "/api/v1/liquidacionpagos/1/anulada",
    "method": "PATCH",
    "name": "Transición a 'Anulada' en LiquidacionPago",
    "expected": [
      200,
      400,
      401,
      403,
      404,
      422
    ],
    "entregable": "e3.1",
    "modulo": "Máquina de Estados",
    "body": {}
  },
  {
    "path": "/api/v1/notificaciones",
    "method": "GET",
    "name": "Bandeja de Notificaciones Asíncronas (BullMQ)",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e3.1",
    "modulo": "Notificaciones",
    "body": null
  },
  {
    "path": "/api/v1/notificaciones/unread-count",
    "method": "GET",
    "name": "Conteo de Notificaciones No Leídas",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e3.1",
    "modulo": "Notificaciones",
    "body": null
  },
  {
    "path": "/api/v1/audit-logs",
    "method": "GET",
    "name": "Bitácora Histórica Inmutable (Audit Log)",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e3.2",
    "modulo": "Auditoría y Trazabilidad",
    "body": null
  },
  {
    "path": "/api/v1/eventos",
    "method": "GET",
    "name": "Registro de Eventos de Dominio (CDC)",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e3.2",
    "modulo": "Auditoría y Trazabilidad",
    "body": null
  },
  {
    "path": "/api/v1/reportes/analitica",
    "method": "GET",
    "name": "Módulo de Reportes Analíticos (Worker Threads)",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e4.1",
    "modulo": "Módulo de Reportes",
    "body": null
  },
  {
    "path": "/api/v1/reportes/balance",
    "method": "GET",
    "name": "Reporte de Balance y Rendimiento Agregado",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e4.1",
    "modulo": "Módulo de Reportes",
    "body": null
  },
  {
    "path": "/api/v1/reportes/exportar/excel",
    "method": "GET",
    "name": "Exportación de Reporte a Excel (.xlsx)",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e4.1",
    "modulo": "Módulo de Reportes",
    "body": null
  },
  {
    "path": "/api/v1/reportes/exportar/pdf",
    "method": "GET",
    "name": "Exportación de Reporte a PDF",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e4.1",
    "modulo": "Módulo de Reportes",
    "body": null
  },
  {
    "path": "/api/v1/reportes/distribucion-gastos",
    "method": "GET",
    "name": "Reporte Específico: /api/v1/reportes/distribucion-gastos",
    "expected": [
      200,
      401,
      403,
      404
    ],
    "entregable": "e4.1",
    "modulo": "Módulo de Reportes",
    "body": null
  },
  {
    "path": "/api/docs",
    "method": "GET",
    "name": "Documentación Interactiva Swagger UI / OpenAPI 3.0",
    "expected": [
      200,
      301,
      302
    ],
    "entregable": "e4.2",
    "modulo": "Documentación Final",
    "body": null
  },
  {
    "path": "/api/docs-json",
    "method": "GET",
    "name": "Esquema OpenAPI en Formato JSON",
    "expected": [
      200,
      301,
      302,
      404
    ],
    "entregable": "e4.2",
    "modulo": "Documentación Final",
    "body": null
  },
  {
    "path": "/api/v1/grupohogares/00000000-0000-0000-0000-000000000000",
    "method": "GET",
    "name": "Verificación BOLA / IDOR en GrupoHogar",
    "expected": [
      401,
      403,
      404
    ],
    "entregable": "e5.1",
    "modulo": "Seguridad Ofensiva",
    "body": null
  }
];

// Parse CLI args
const rawArgs = process.argv.slice(2);
let deliverableArg = null;

for (let i = 0; i < rawArgs.length; i++) {
  const a = rawArgs[i];
  if (a.startsWith('--deliverable=')) deliverableArg = a.split('=')[1];
  else if (a === '--deliverable' && rawArgs[i + 1]) deliverableArg = rawArgs[i + 1];
  else if (a === '--all' || a === '-a') deliverableArg = 'all';
  else if (ENTREGABLES_ORDEN.includes(a.toLowerCase())) deliverableArg = a.toLowerCase();
}

if (!deliverableArg) {
  deliverableArg = process.env.DELIVERABLE || 'e1.1';
}

deliverableArg = deliverableArg.toLowerCase();
if (deliverableArg !== 'all' && !ENTREGABLES_ORDEN.includes(deliverableArg)) {
  console.error(`Entregable no válido: '${deliverableArg}'. Opciones válidas: ${ENTREGABLES_ORDEN.join(', ')}, all`);
  process.exit(1);
}

// Filtrar endpoints acumulativos hasta el entregable seleccionado
function filterEndpoints(target) {
  if (target === 'all' || target === 'e4.2') {
    return TODOS_LOS_ENDPOINTS;
  }
  const maxIdx = ENTREGABLES_ORDEN.indexOf(target);
  const permitidos = ENTREGABLES_ORDEN.slice(0, maxIdx + 1);
  return TODOS_LOS_ENDPOINTS.filter(ep => permitidos.includes(ep.entregable));
}

const endpointsAEvaluar = filterEndpoints(deliverableArg);

function executeRequest(endpoint) {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const payload = endpoint.body ? JSON.stringify(endpoint.body) : null;

    const options = {
      hostname: HOST,
      port: PORT,
      path: endpoint.path,
      method: endpoint.method,
      timeout: 3500,
      headers: {
        'User-Agent': 'SmokeTest-UAS-Bimodal/Staged',
        'Accept': 'application/json, text/html, */*'
      }
    };

    if (payload) {
      options.headers['Content-Type'] = 'application/json';
      options.headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        const durationMs = Date.now() - startTime;
        const passed = endpoint.expected.includes(res.statusCode);
        resolve({
          path: endpoint.path,
          method: endpoint.method,
          name: endpoint.name,
          modulo: endpoint.modulo,
          entregable: endpoint.entregable,
          status: res.statusCode,
          expected: endpoint.expected,
          durationMs,
          passed
        });
      });
    });

    req.on('error', (err) => {
      resolve({
        path: endpoint.path,
        method: endpoint.method,
        name: endpoint.name,
        modulo: endpoint.modulo,
        entregable: endpoint.entregable,
        error: err.code || err.message,
        expected: endpoint.expected,
        passed: false
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({
        path: endpoint.path,
        method: endpoint.method,
        name: endpoint.name,
        modulo: endpoint.modulo,
        entregable: endpoint.entregable,
        error: 'TIMEOUT (excedió 3500ms)',
        expected: endpoint.expected,
        passed: false
      });
    });

    if (payload) req.write(payload);
    req.end();
  });
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function runSuite() {
  const meta = METADATA_ENTREGABLES[deliverableArg] || { nombre: 'Evaluación Integral Acumulada', tag: 'v1.0.0-final' };

  console.log('\n' + '='.repeat(82));
  console.log('   SUITE DE PRUEBAS DE HUMO ESCALONADA POR ENTREGABLE · DESARROLLO BACKEND');
  console.log('='.repeat(82));
  console.log('  * Proyecto Asignado:   Finanzas Compartidas para Familias y Roomies');
  console.log('  * Repositorio Oficial: DesarrolloBackend-2026-402/23122722');
  console.log('  * Host Evaluado:       http://' + HOST + ':' + PORT);
  console.log('  * Entregable Objetivo: [' + deliverableArg.toUpperCase() + '] ' + meta.nombre);
  console.log('  * Tag Reglamentario:   ' + meta.tag);
  console.log('  * Endpoints en Fase:   ' + endpointsAEvaluar.length + ' de ' + TODOS_LOS_ENDPOINTS.length + ' totales del proyecto');
  console.log('='.repeat(82) + '\n');

  let passedTotal = 0;
  let currentFase = '';

  for (let i = 0; i < endpointsAEvaluar.length; i++) {
    const ep = endpointsAEvaluar[i];
    if (ep.entregable !== currentFase) {
      currentFase = ep.entregable;
      const faseMeta = METADATA_ENTREGABLES[currentFase];
      console.log(`\n--- [FASE ${currentFase.toUpperCase()}: ${faseMeta ? faseMeta.nombre.toUpperCase() : ''}] ---`);
    }

    const res = await executeRequest(ep);
    const num = (i + 1).toString().padStart(2, '0');

    if (res.passed) {
      passedTotal++;
      console.log(`  [✓ APROBADO] #${num} [${res.entregable}] ${res.method.padEnd(6)} ${res.path.padEnd(38)} -> HTTP ${res.status} (${res.durationMs}ms)`);
    } else {
      const motivo = res.error ? res.error : `HTTP ${res.status} (Esperaba: ${res.expected.join(', ')})`;
      console.log(`  [✗ FALLO]    #${num} [${res.entregable}] ${res.method.padEnd(6)} ${res.path.padEnd(38)} -> ${motivo}`);
      console.log(`                 Detalle: ${res.name}`);
    }

    await sleep(10);
  }

  const score = Math.round((passedTotal / endpointsAEvaluar.length) * 100);

  console.log('\n' + '='.repeat(82));
  console.log('                    RESUMEN DE EVALUACIÓN: ENTREGABLE ' + deliverableArg.toUpperCase());
  console.log('='.repeat(82));
  console.log(`  * Endpoints superados:   ${passedTotal} de ${endpointsAEvaluar.length} aplicables a este hito (${score}%)`);
  console.log(`  * Calificación Obtenida: ${score} / 100 puntos`);
  console.log('-'.repeat(82));

  if (score >= 80) {
    console.log(`  [ESTADO: APROBADO] ✅ El backend cumple satisfactoriamente los requerimientos de ${deliverableArg.toUpperCase()}.`);
    console.log('  Listo para publicar el tag y release reglamentario en GitHub:');
    console.log('    git add .');
    console.log(`    git commit -m "feat: completar requerimientos de entregable ${deliverableArg}"`);
    console.log(`    git tag -a ${meta.tag} -m "Release Entregable ${deliverableArg} (${meta.nombre})"`);
    console.log('    git push origin main --tags\n');
    process.exit(0);
  } else {
    console.log('  [ESTADO: REVISIÓN REQUERIDA] ⚠️  Calificación inferior al umbral mínimo reglamentario (80 pts).');
    console.log('  Acciones recomendadas:');
    console.log('    1. Asegúrese de que los servicios de Docker estén corriendo: docker compose ps');
    console.log('    2. Revise los endpoints con fallo arriba marcados con [✗ FALLO].');
    console.log('    3. Corrija las rutas o códigos HTTP devueltos y vuelva a ejecutar.');
    console.log('='.repeat(82) + '\n');
    process.exit(1);
  }
}

runSuite();
