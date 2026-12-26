import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import {
	assertInternalUrl,
	CircuitBreaker,
	CircuitOpenError,
	DEFAULT_TIMEOUT_MS,
	evaluateOutage,
	ExternalEndpointError,
	outageHeaders,
	parseForcedOutages,
	probeEndpoint,
	RETRY_AFTER_SECONDS,
} from '../src/lib/outage.ts';
import { getOutageState, resetHealthBreakers } from '../src/lib/health.ts';
import { renderUnavailableHtml } from '../src/lib/outage-page.ts';

test('healthy state serves 200 with no outage messages', () => {
	const state = evaluateOutage({});
	assert.equal(state.status, 200);
	assert.deepEqual(state.messages, []);
	assert.deepEqual(state.components, {
		api: 'ok',
		database: 'ok',
		ingestion: 'ok',
	});
	assert.deepEqual(outageHeaders(state), { 'Cache-Control': 'no-store' });
});

test('blocking API/DB failures produce 503 with granular messages and no-store', () => {
	const state = evaluateOutage({ api: 'unavailable', database: 'unavailable' });
	assert.equal(state.status, 503);
	assert.deepEqual(
		state.messages.map((m) => m.component),
		['api', 'database']
	);
	assert.equal(state.messages[0].blocking, true);
	assert.equal(state.messages[1].blocking, true);
	assert.deepEqual(outageHeaders(state), {
		'Cache-Control': 'no-store',
		'Retry-After': String(RETRY_AFTER_SECONDS),
	});
});

test('advisory degradation serves 200 with per-component messages and no-store', () => {
	const state = evaluateOutage({
		api: 'degraded',
		ingestion: 'unavailable',
	});
	assert.equal(state.status, 200);
	assert.deepEqual(
		state.messages.map((m) => m.component),
		['api', 'ingestion']
	);
	assert.equal(state.messages[0].blocking, false);
	assert.equal(outageHeaders(state)['Cache-Control'], 'no-store');
	assert.equal(outageHeaders(state)['Retry-After'], undefined);
});

test('parseForcedOutages accepts component names and statuses, ignores unknown', () => {
	assert.deepEqual(
		parseForcedOutages('api, ingestion:degraded, unknown, database:unavailable'),
		{ api: 'unavailable', ingestion: 'degraded', database: 'unavailable' }
	);
	assert.deepEqual(parseForcedOutages(undefined), {});
});

test('circuit breaker opens after threshold, fails fast, and probes after cooldown', async () => {
	const breaker = new CircuitBreaker('test', 2, 25);
	const failing = async () => {
		throw new Error('down');
	};
	await assert.rejects(breaker.run(failing), /down/);
	await assert.rejects(breaker.run(failing), /down/);
	assert.equal(breaker.currentState, 'open');
	await assert.rejects(breaker.run(async () => 'ok'), CircuitOpenError);

	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal(await breaker.run(async () => 'ok'), 'ok');
	assert.equal(breaker.currentState, 'closed');
});

test('circuit breaker enforces tight timeout on hung probes', async () => {
	const breaker = new CircuitBreaker('timeout-test');
	await assert.rejects(
		breaker.run(() => new Promise(() => {}), 15),
		/timeout|abort/i
	);
	assert.equal(breaker.currentState, 'closed');
});

test('synchronous fetch guard rejects external upstreams', async () => {
	assert.equal(assertInternalUrl('http://127.0.0.1:4321/health').hostname, '127.0.0.1');
	assert.equal(assertInternalUrl('http://postgres.internal:8080/health').hostname, 'postgres.internal');
	assert.equal(assertInternalUrl('http://10.0.0.10:8080/health').hostname, '10.0.0.10');
	assert.throws(() => assertInternalUrl('https://api.example.com/v1/data'), ExternalEndpointError);
	assert.throws(() => assertInternalUrl('file:///etc/passwd'), ExternalEndpointError);
	await assert.rejects(
		probeEndpoint(new CircuitBreaker('external'), 'https://api.example.com/v1/data'),
		ExternalEndpointError
	);
});

test('probeEndpoint uses circuit breaker against a local health stub', async () => {
	let status = 200;
	const server = createServer((_req, res) => {
		res.writeHead(status, { 'Content-Type': 'application/json' });
		res.end('{"ok":true}');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address();
	assert.ok(address && typeof address !== 'string');
	const url = `http://127.0.0.1:${address.port}/health`;
	const breaker = new CircuitBreaker('stub', 2, 25);

	try {
		await probeEndpoint(breaker, url, DEFAULT_TIMEOUT_MS);
		assert.equal(breaker.currentState, 'closed');
		status = 500;
		await assert.rejects(probeEndpoint(breaker, url), /HTTP 500/);
		await assert.rejects(probeEndpoint(breaker, url), /HTTP 500/);
		assert.equal(breaker.currentState, 'open');
		status = 200;
		await assert.rejects(probeEndpoint(breaker, url), CircuitOpenError);
	} finally {
		await new Promise<void>((resolve, reject) =>
			server.close((err) => (err ? reject(err) : resolve()))
		);
	}
});

test('getOutageState honors forced outage env vars and health URL failures', async () => {
	resetHealthBreakers();
	const forced = await getOutageState({
		PORTFOLIO_OUTAGE_COMPONENTS: 'database,ingestion:degraded',
	});
	assert.equal(forced.status, 503);
	assert.deepEqual(
		forced.messages.map((m) => m.component),
		['database', 'ingestion']
	);

	resetHealthBreakers();
	const probed = await getOutageState({
		PORTFOLIO_API_HEALTH_URL: 'http://127.0.0.1:1/health',
		PORTFOLIO_INGEST_HEALTH_URL: 'http://127.0.0.1:1/health',
		PORTFOLIO_HEALTH_TIMEOUT_MS: '50',
	});
	assert.equal(probed.status, 503);
	assert.equal(probed.components.api, 'unavailable');
	assert.equal(probed.components.ingestion, 'degraded');
	resetHealthBreakers();
});

test('branded 503 HTML is self-contained, escaped, and lists affected components', () => {
	const state = evaluateOutage({ api: 'unavailable' });
	const html = renderUnavailableHtml(state, '<script>alert(1)</script>');
	assert.match(html, /<!doctype html>/i);
	assert.match(html, /503 &middot; Service unavailable/);
	assert.match(html, /Site API is temporarily unavailable/);
	assert.match(html, /<style>/);
	assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
	assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});
