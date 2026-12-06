const DURATION_STATS = ["avg", "med", "p(90)", "p(95)", "p(99)", "max"];

function counterValue(data, name) {
    const metric = data.metrics[name];
    return metric && metric.values && typeof metric.values.count === "number" ? metric.values.count : 0;
}

function gaugeValue(data, name) {
    const metric = data.metrics[name];
    return metric && metric.values && typeof metric.values.value === "number" ? metric.values.value : null;
}

function trendMax(data, name) {
    const metric = data.metrics[name];
    return metric && metric.values && typeof metric.values.max === "number" ? metric.values.max : null;
}

function counterOf(data, name) {
    const metric = data.metrics[name];
    return metric && metric.values && typeof metric.values.count === "number" ? metric.values.count : null;
}

function trendStat(data, name, stat) {
    const metric = data.metrics[name];
    return metric && metric.values && typeof metric.values[stat] === "number" ? metric.values[stat] : null;
}

function rateValue(data, name) {
    const metric = data.metrics[name];
    return metric && metric.values && typeof metric.values.rate === "number" ? metric.values.rate : null;
}

function round(value) {
    return typeof value === "number" ? Math.round(value * 100) / 100 : null;
}

function thresholdResults(data) {
    const results = [];
    for (const [metricName, metric] of Object.entries(data.metrics)) {
        for (const [expression, outcome] of Object.entries(metric.thresholds || {})) {
            results.push({ metric: metricName, threshold: expression, passed: outcome.ok === true });
        }
    }
    return results;
}

// Lista blanca: solo se copian cifras agregadas; nunca `data` entero, que podria arrastrar tokens o identificadores.
// Solo hay seccion de pico si la corrida lo ejecuto: el reporte sostenido conserva su forma original.
function spikeSection(data) {
    if (!data.metrics.cache_hit_ratio && !data.metrics.pg_pool_max) return null;
    const memoryMode = rateValue(data, "cache_mode_memory") === 1;
    return {
        // Con Redis caido no hay ratio de Redis que medir: el gauge vale 0 solo para que el umbral no pase en vacio.
        cache_hit_ratio: memoryMode ? null : gaugeValue(data, "cache_hit_ratio"),
        cache_mode_memory_rate: rateValue(data, "cache_mode_memory"),
        pg_pool: {
            max: gaugeValue(data, "pg_pool_max"),
            total_peak: trendMax(data, "pg_pool_total"),
            idle_peak: trendMax(data, "pg_pool_idle"),
            waiting_peak: trendMax(data, "pg_pool_waiting"),
            waiting_after_spike: gaugeValue(data, "pg_pool_waiting_after_spike"),
            errors: gaugeValue(data, "pg_pool_errors"),
        },
        metrics_reads_ok_rate: rateValue(data, "metrics_ok"),
        pool_samples: counterOf(data, "pg_pool_samples"),
        metrics_endpoint_p95_ms: round(trendStat(data, "http_req_duration{name:metrics}", "p(95)")),
        http_5xx: counterValue(data, "http_5xx"),
    };
}

function spikeMarkdown(spike) {
    const missing = spike.cache_mode_memory_rate === 1 ? "no aplica (Redis caído, caché en memoria)" : "sin dato";
    const ratio = spike.cache_hit_ratio === null ? missing : `${round(spike.cache_hit_ratio * 100)} %`;
    const cell = (value) => (value === null ? "sin dato" : value);
    return `
## Pico: caché y pool de PostgreSQL

| Métrica | Valor |
| --- | --- |
| Cache Hit Ratio de Redis (acumulado, con calentamiento) | ${ratio} |
| Lecturas correctas del endpoint de métricas (tasa, 1 = todas) | ${cell(spike.metrics_reads_ok_rate)} |
| Muestras del pool durante el pico (una por segundo) | ${cell(spike.pool_samples)} |
| Latencia de la lectura de métricas, p(95) (ms) | ${cell(spike.metrics_endpoint_p95_ms)} |
| Respuestas 5xx | ${spike.http_5xx} |
| Pool: máximo configurado | ${cell(spike.pg_pool.max)} |
| Pool: conexiones totales (pico) | ${cell(spike.pg_pool.total_peak)} |
| Pool: ociosas (pico) | ${cell(spike.pg_pool.idle_peak)} |
| Pool: en espera (pico) | ${cell(spike.pg_pool.waiting_peak)} |
| Pool: en espera 5 s después del pico | ${cell(spike.pg_pool.waiting_after_spike)} |
| Pool: errores | ${cell(spike.pg_pool.errors)} |
`;
}

export function buildReport(data, meta) {
    const duration = (data.metrics.http_req_duration || {}).values || {};
    const failed = (data.metrics.http_req_failed || {}).values || {};
    const checks = (data.metrics.checks || {}).values || {};
    const httpReqs = (data.metrics.http_reqs || {}).values || {};
    const vusMax = (data.metrics.vus_max || {}).values || {};
    const iterations = counterValue(data, "iterations");

    const latency = {};
    for (const stat of DURATION_STATS) latency[stat] = round(duration[stat]);

    const json = {
        generatedAt: meta.generatedAt,
        label: meta.label,
        k6Version: meta.k6Version,
        profile: meta.profile,
        environment: meta.environment,
        dataset: meta.dataset,
        metrics: {
            http_reqs: { count: httpReqs.count ?? 0, rate: round(httpReqs.rate) },
            http_req_duration_ms: latency,
            http_req_failed: { rate: failed.rate ?? 0, fails: failed.passes ?? 0 },
            checks: { passes: checks.passes ?? 0, fails: checks.fails ?? 0, rate: checks.rate ?? 0 },
            iterations,
            vus_max: vusMax.max ?? vusMax.value ?? null,
            writes: counterValue(data, "k6_writes"),
            status_429: counterValue(data, "k6_status_429"),
            status_401: counterValue(data, "k6_status_401"),
        },
        thresholds: thresholdResults(data),
    };
    const spike = spikeSection(data);
    if (spike) json.spike = spike;

    const rows = DURATION_STATS.map((stat) => `| ${stat} | ${latency[stat]} |`).join("\n");
    const thresholdRows = json.thresholds
        .map((t) => `| ${t.metric} | \`${t.threshold}\` | ${t.passed ? "aprobado" : "fallido"} |`)
        .join("\n");
    const m = json.metrics;
    const markdown = `# ${meta.title || "Carga sostenida con k6"}: ${meta.label}

- Fecha: ${meta.generatedAt}
- Versión de k6: ${meta.k6Version}
- Perfil: ${meta.profile}

## Entorno

${meta.environment}

## Dataset

${meta.dataset}

## Resultados

| Métrica | Valor |
| --- | --- |
| Peticiones HTTP | ${m.http_reqs.count} (${m.http_reqs.rate}/s) |
| Iteraciones | ${m.iterations} |
| Iteraciones con escritura (\`POST /gastos\`) | ${m.writes} |
| VUs máximos | ${m.vus_max} |
| Peticiones fallidas | ${m.http_req_failed.fails} (tasa ${m.http_req_failed.rate}) |
| Checks | ${m.checks.passes} aprobados, ${m.checks.fails} fallidos |
| Respuestas 429 | ${m.status_429} |
| Respuestas 401 | ${m.status_401} |

## Latencia (\`http_req_duration\`, ms)

| Estadístico | Valor |
| --- | --- |
${rows}

## Umbrales

| Métrica | Umbral | Resultado |
| --- | --- | --- |
${thresholdRows}
${spike ? spikeMarkdown(spike) : ""}`;
    return { json, markdown };
}
