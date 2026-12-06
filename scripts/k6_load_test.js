import http from "k6/http";
import { check, fail, sleep } from "k6";
import { Counter, Gauge, Rate, Trend } from "k6/metrics";
import { buildReport } from "./k6/report.js";

const writes = new Counter("k6_writes");
const status429 = new Counter("k6_status_429");
const status401 = new Counter("k6_status_401");
const status5xx = new Counter("http_5xx");

const cacheHitRatio = new Gauge("cache_hit_ratio");
const cacheModeMemory = new Rate("cache_mode_memory");
const poolMax = new Gauge("pg_pool_max");
const poolTotal = new Trend("pg_pool_total");
const poolSamples = new Counter("pg_pool_samples");
const poolIdle = new Trend("pg_pool_idle");
const poolWaiting = new Trend("pg_pool_waiting");
const poolWithinMax = new Rate("pg_pool_within_max");
const poolErrors = new Gauge("pg_pool_errors");
const poolWaitingAfterSpike = new Gauge("pg_pool_waiting_after_spike");
const metricsOk = new Rate("metrics_ok");

const SUSTAINED_DURATION = __ENV.K6_SUSTAINED_DURATION || "3m";
const SCENARIO = __ENV.K6_SCENARIO || "all";
if (!["all", "sustained", "spike"].includes(SCENARIO)) {
    throw new Error("K6_SCENARIO debe ser all, sustained o spike");
}
const RUN_SUSTAINED = SCENARIO !== "spike";
const RUN_SPIKE = SCENARIO !== "sustained";
const EXPECT_REDIS = __ENV.K6_EXPECT_REDIS !== "false";
const METRICS_TOKEN = __ENV.K6_METRICS_TOKEN || "";
const REPORT_LABEL = __ENV.K6_REPORT_LABEL || (SCENARIO === "all" ? "all" : SCENARIO);

const SPIKE_RAMP = __ENV.K6_SPIKE_RAMP || "5s";
const SPIKE_HOLD = __ENV.K6_SPIKE_HOLD || "10s";
const SPIKE_VUS = Number(__ENV.K6_SPIKE_VUS || 250);
const POOL_DRAIN_WAIT_SECONDS = Number(__ENV.K6_POOL_DRAIN_WAIT || 5);

function toSeconds(duration) {
    const match = /^(\d+)(s|m|h)$/.exec(duration);
    if (!match) throw new Error(`duracion invalida: ${duration}`);
    return Number(match[1]) * { s: 1, m: 60, h: 3600 }[match[2]];
}

// El pico arranca despues de que la carga sostenida termine por completo (rampa, meseta, bajada y gracia de 10s).
const spikeStart = RUN_SUSTAINED ? `${30 + toSeconds(SUSTAINED_DURATION) + 15 + 10 + 5}s` : "0s";
const spikeSeconds = toSeconds(SPIKE_RAMP) * 2 + toSeconds(SPIKE_HOLD);

const scenarios = {};
if (RUN_SUSTAINED) {
    scenarios.sustained = {
        executor: "ramping-vus",
        startVUs: 0,
        stages: [
            { duration: "30s", target: 100 },
            { duration: SUSTAINED_DURATION, target: 100 },
            { duration: "15s", target: 0 },
        ],
        gracefulRampDown: "10s",
    };
}
if (RUN_SPIKE) {
    scenarios.spike = {
        executor: "ramping-vus",
        exec: "spike",
        startTime: spikeStart,
        startVUs: 0,
        stages: [
            { duration: SPIKE_RAMP, target: SPIKE_VUS },
            { duration: SPIKE_HOLD, target: SPIKE_VUS },
            { duration: SPIKE_RAMP, target: 0 },
        ],
        gracefulRampDown: "5s",
    };
    // Una sola lectura por segundo del contador interno mientras dura el pico, sin cargar el endpoint.
    scenarios.probe = {
        executor: "constant-vus",
        exec: "probe",
        startTime: spikeStart,
        vus: 1,
        duration: `${spikeSeconds}s`,
    };
}

const spikeThresholds = RUN_SPIKE
    ? {
          "http_req_failed{scenario:spike}": ["rate<0.01"],
          "http_5xx{scenario:spike}": ["count==0"],
          pg_pool_errors: ["value==0"],
          pg_pool_waiting_after_spike: ["value==0"],
          pg_pool_within_max: ["rate==1"],
          metrics_ok: ["rate==1"],
          // El probe dura ~20 s a una lectura por segundo: menos de 10 muestras significa que no muestreo el pool.
          pg_pool_samples: ["count>=10"],
          // La lectura de metricas solo toca contadores en memoria: debe seguir rapida aun con 250 VUs en la API.
          "http_req_duration{name:metrics}": ["p(95)<50"],
          ...(EXPECT_REDIS ? { cache_hit_ratio: ["value>=0.8"] } : { cache_mode_memory: ["rate==1"] }),
      }
    : {};

// k6 no calcula p(99) por defecto y el reporte lo exige.
export const options = {
    scenarios,
    summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
    thresholds: {
        http_req_duration: ["p(95)<200"],
        http_req_failed: ["rate<0.01"],
        ...spikeThresholds,
    },
};

const BASE_URL = __ENV.TARGET_URL || "http://localhost:3000";
const EMAIL = __ENV.K6_EMAIL || "k6-load@zephyrus.test";
// Valor solo de desarrollo: cumple la politica de register (8+ bytes, letra y digito).
const PASSWORD = __ENV.K6_PASSWORD || "K6load2026";

const METRICS_PATH = "/api/v1/metricas/rendimiento";

const JSON_HEADERS = { "Content-Type": "application/json" };

function postJson(path, payload, headers = JSON_HEADERS) {
    return http.post(`${BASE_URL}${path}`, JSON.stringify(payload), { headers });
}

function login() {
    return postJson("/api/v1/auth/login", { email: EMAIL, password: PASSWORD });
}

function bearer(token) {
    return { Authorization: `Bearer ${token}` };
}

function assertMetricsEndpoint() {
    if (!METRICS_TOKEN) {
        fail("falta K6_METRICS_TOKEN: es el METRICS_TOKEN con el que arranco la API");
    }
    const res = readMetrics();
    if (res.status !== 200) {
        fail(
            `el endpoint de metricas devolvio ${res.status}; revisa K6_METRICS_TOKEN y que la API tenga METRICS_TOKEN`,
        );
    }
    if (!metricsBody(res)) {
        fail("el spike debe correr con PERSISTENCE_DRIVER=postgres: la API no reporta estadisticas del pool");
    }
}

// El login ocurre una sola vez: repetirlo por VU activaria el freno de fuerza bruta del servidor.
export function setup() {
    let res = login();
    if (res.status === 401) {
        const registered = postJson("/api/v1/auth/register", { email: EMAIL, password: PASSWORD, name: "k6 load" });
        if (registered.status !== 201) {
            fail(`register devolvio ${registered.status}; revisa K6_EMAIL y K6_PASSWORD`);
        }
        res = login();
    }
    if (res.status === 429) {
        fail("login devolvio 429: el freno de login esta activo; espera su ventana o usa otro correo");
    }
    if (res.status !== 200) {
        fail(`login devolvio ${res.status}; revisa K6_EMAIL y K6_PASSWORD`);
    }
    const token = res.json("accessToken");
    if (!token) {
        fail("la respuesta de login no trae accessToken");
    }

    // /gastos exige el hogar como filtro obligatorio, asi que el usuario necesita uno.
    const headers = { ...JSON_HEADERS, ...bearer(token) };
    const groups = http.get(`${BASE_URL}/api/v1/grupohogares?page=1&limit=1`, { headers });
    let groupId = groups.status === 200 ? groups.json("data.0.id") : null;
    if (!groupId) {
        const created = postJson("/api/v1/grupohogares", { name: "k6 load" }, headers);
        if (created.status !== 201) {
            fail(`crear el hogar de prueba devolvio ${created.status}`);
        }
        groupId = created.json("id");
    }

    const me = http.get(`${BASE_URL}/api/v1/auth/me`, { headers });
    const userId = me.status === 200 ? me.json("id") : null;
    if (!userId) {
        fail(`/auth/me devolvio ${me.status} sin id de usuario`);
    }
    const categories = http.get(`${BASE_URL}/api/v1/categoriagastos?page=1&limit=1`, { headers });
    const categoryId = categories.status === 200 ? categories.json("data.0.id") : null;
    if (!categoryId) {
        fail(`/categoriagastos devolvio ${categories.status} sin categorias`);
    }

    if (RUN_SPIKE) {
        assertMetricsEndpoint();
        // Calentamiento: la primera lectura de cada clave es un fallo inevitable que no representa el estado estable.
        readCycle({ token, groupId, userId, categoryId });
    }
    return { token, groupId, userId, categoryId };
}

function countStatus(res) {
    if (res.status === 429) status429.add(1);
    if (res.status === 401) status401.add(1);
    if (res.status >= 500) status5xx.add(1);
}

function isPage(r) {
    const body = r.json();
    return Array.isArray(body.data) && typeof body.total === "number";
}

function readCycle(data) {
    const headers = { ...JSON_HEADERS, ...bearer(data.token) };

    const resHealth = http.get(`${BASE_URL}/api/v1/health`, { headers: JSON_HEADERS });
    countStatus(resHealth);
    check(resHealth, {
        "Health Check responde 200": (r) => r.status === 200,
        "Health Check latencia < 50ms": (r) => r.timings.duration < 50,
    });

    const resMe = http.get(`${BASE_URL}/api/v1/auth/me`, { headers });
    countStatus(resMe);
    check(resMe, {
        "Perfil responde 200": (r) => r.status === 200,
        "Perfil devuelve el correo del usuario": (r) => r.json("email") === EMAIL,
    });

    const resCategorias = http.get(`${BASE_URL}/api/v1/categoriagastos?page=1&limit=20`, { headers });
    countStatus(resCategorias);
    check(resCategorias, {
        "Categorias responde 200": (r) => r.status === 200,
        "Categorias devuelve una pagina": isPage,
        "Categorias latencia < 150ms": (r) => r.timings.duration < 150,
    });

    const resGrupos = http.get(`${BASE_URL}/api/v1/grupohogares?page=1&limit=20`, { headers });
    countStatus(resGrupos);
    check(resGrupos, {
        "GrupoHogar responde 200": (r) => r.status === 200,
        "GrupoHogar devuelve una pagina": isPage,
        "GrupoHogar latencia < 150ms": (r) => r.timings.duration < 150,
    });

    const resGastos = http.get(`${BASE_URL}/api/v1/gastos?grupo=${data.groupId}&page=1&limit=20`, { headers });
    countStatus(resGastos);
    check(resGastos, {
        "Gastos responde 200": (r) => r.status === 200,
        "Gastos devuelve una pagina": isPage,
    });
}

export default function (data) {
    readCycle(data);
    const headers = { ...JSON_HEADERS, ...bearer(data.token) };

    // Una de cada cinco iteraciones escribe: mezcla representativa sin dominar la carga con escrituras.
    if (__ITER % 5 === 0) {
        const expense = {
            groupId: data.groupId,
            categoryId: data.categoryId,
            description: "k6 carga",
            amountInCents: 1000,
            split: [{ userId: data.userId, amountInCents: 1000 }],
        };
        const resWrite = postJson("/api/v1/gastos", expense, headers);
        countStatus(resWrite);
        writes.add(1);
        check(resWrite, { "Crear gasto responde 201": (r) => r.status === 201 });
    }

    sleep(1);
}

// El pico solo lee: mide cache y pool sin que las invalidaciones por escritura enmascaren el Cache Hit Ratio.
export function spike(data) {
    readCycle(data);
    sleep(1);
}

function readMetrics() {
    return http.get(BASE_URL + METRICS_PATH, { headers: bearer(METRICS_TOKEN), tags: { name: "metrics" } });
}

function metricsBody(res) {
    if (res.status !== 200) return null;
    const body = res.json();
    return body && body.cache && body.pool ? body : null;
}

export function probe() {
    const body = metricsBody(readMetrics());
    metricsOk.add(body !== null);
    if (body) {
        const { pool } = body;
        poolMax.add(pool.max);
        poolSamples.add(1);
        poolTotal.add(pool.total);
        poolIdle.add(pool.idle);
        poolWaiting.add(pool.waiting);
        poolErrors.add(pool.errors);
        poolWithinMax.add(pool.total <= pool.max && pool.idle <= pool.total);
    }
    sleep(1);
}

export function teardown() {
    if (!RUN_SPIKE) return;
    sleep(POOL_DRAIN_WAIT_SECONDS);
    const body = metricsBody(readMetrics());
    metricsOk.add(body !== null);
    if (!body) return;
    poolWaitingAfterSpike.add(body.pool.waiting);
    poolErrors.add(body.pool.errors);
    // Un ratio nulo (sin lecturas cacheadas) cuenta como 0 para que el umbral falle en vez de pasar en vacio.
    cacheHitRatio.add(body.cache.redis.hitRatio === null ? 0 : body.cache.redis.hitRatio);
    cacheModeMemory.add(body.cache.mode === "memory");
}

function stamp() {
    return new Date().toISOString();
}

function describeProfile() {
    const sustained = `sostenida (ramping-vus: 30s a 100 VUs, meseta ${SUSTAINED_DURATION}, bajada 15s; sleep(1); 1 de 5 iteraciones escribe)`;
    const spikeProfile = `pico (ramping-vus: ${SPIKE_RAMP} a ${SPIKE_VUS} VUs, meseta ${SPIKE_HOLD}, bajada ${SPIKE_RAMP}; sleep(1); solo lecturas; calentamiento en setup; lectura del pool cada 1s y 5s despues del pico; ${EXPECT_REDIS ? "Redis disponible" : "Redis caido"})`;
    if (SCENARIO === "spike") return spikeProfile;
    return SCENARIO === "sustained" ? sustained : `${sustained}; luego ${spikeProfile}`;
}

// k6 no crea directorios: perf/reports/k6/ debe existir y la corrida parte de la raiz del proyecto.
export function handleSummary(data) {
    const { json, markdown } = buildReport(data, {
        generatedAt: stamp(),
        label: REPORT_LABEL,
        k6Version: __ENV.K6_VERSION_NOTE || "k6",
        title: SCENARIO === "spike" ? "Prueba de pico con k6" : "Carga sostenida con k6",
        profile: describeProfile(),
        environment: __ENV.K6_ENV_NOTE || "no declarado",
        dataset: __ENV.K6_DATASET_NOTE || "no declarado",
    });
    return {
        stdout: markdown,
        [`perf/reports/k6/${REPORT_LABEL}.json`]: JSON.stringify(json, null, 2),
        [`perf/reports/k6/${REPORT_LABEL}.md`]: markdown,
    };
}
