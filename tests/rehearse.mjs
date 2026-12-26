// Local failure-mode rehearsal against the built Node SSR server (portfolio #40).
// Run after `npm run build`: npm run rehearse
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const ENTRY = 'dist/server/entry.mjs';

async function freePort() {
	const server = createServer();
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address();
	await new Promise((resolve) => server.close(resolve));
	return port;
}

async function startServer(port, forcedOutages) {
	const child = spawn(process.execPath, [ENTRY], {
		env: {
			...process.env,
			HOST: '127.0.0.1',
			PORT: String(port),
			PORTFOLIO_OUTAGE_COMPONENTS: forcedOutages,
			PORTFOLIO_API_HEALTH_URL: '',
			PORTFOLIO_DB_HEALTH_URL: '',
			PORTFOLIO_INGEST_HEALTH_URL: '',
		},
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	let logs = '';
	child.stdout.on('data', (chunk) => (logs += chunk));
	child.stderr.on('data', (chunk) => (logs += chunk));

	for (let attempt = 0; attempt < 40; attempt += 1) {
		if (child.exitCode !== null) {
			throw new Error(`server exited early (${child.exitCode}):\n${logs}`);
		}
		try {
			await fetch(`http://127.0.0.1:${port}/api/health`, {
				signal: AbortSignal.timeout(300),
			});
			return child;
		} catch {
			await delay(100);
		}
	}
	child.kill('SIGTERM');
	throw new Error(`server did not become ready:\n${logs}`);
}

async function stopServer(child) {
	if (child.exitCode !== null) return;
	const exited = new Promise((resolve) => child.once('exit', resolve));
	child.kill('SIGTERM');
	await Promise.race([exited, delay(3000)]);
	if (child.exitCode === null) child.kill('SIGKILL');
}

const scenarios = [
	{
		name: 'healthy',
		forced: '',
		pageStatus: 200,
		healthStatus: 200,
		expectText: [],
		absentText: ['Partial service degradation'],
	},
	{
		name: 'api unavailable',
		forced: 'api',
		pageStatus: 503,
		healthStatus: 503,
		expectText: ['503 &middot; Service unavailable', 'Site API is temporarily unavailable'],
		absentText: ['I build reliable infrastructure and systems.'],
	},
	{
		name: 'database unavailable',
		forced: 'database',
		pageStatus: 503,
		healthStatus: 503,
		expectText: ['503 &middot; Service unavailable', 'Database is temporarily unavailable'],
		absentText: ['I build reliable infrastructure and systems.'],
	},
	{
		name: 'api + database unavailable',
		forced: 'api,database',
		pageStatus: 503,
		healthStatus: 503,
		expectText: ['Site API is temporarily unavailable', 'Database is temporarily unavailable'],
		absentText: [],
	},
	{
		name: 'ingestion delayed (advisory)',
		forced: 'ingestion:degraded',
		pageStatus: 200,
		healthStatus: 200,
		expectText: ['Partial service degradation', 'External data ingestion is delayed'],
		absentText: [],
	},
];

for (const scenario of scenarios) {
	const port = await freePort();
	const child = await startServer(port, scenario.forced);
	try {
		const base = `http://127.0.0.1:${port}`;
		const page = await fetch(`${base}/`);
		const html = await page.text();
		assert.equal(page.status, scenario.pageStatus, `${scenario.name}: / status`);
		for (const text of scenario.expectText) {
			assert.ok(html.includes(text), `${scenario.name}: expected "${text}"`);
		}
		for (const text of scenario.absentText) {
			assert.ok(!html.includes(text), `${scenario.name}: unexpected "${text}"`);
		}
		if (scenario.pageStatus === 503) {
			assert.equal(page.headers.get('cache-control'), 'no-store');
			assert.equal(page.headers.get('retry-after'), '30');
			assert.match(html, /<style>/);
			assert.doesNotMatch(html, /```|markdown/i);
		}

		const health = await fetch(`${base}/api/health`);
		const body = await health.json();
		assert.equal(health.status, scenario.healthStatus, `${scenario.name}: /api/health status`);
		assert.equal(health.headers.get('cache-control'), 'no-store');
		assert.equal(body.status, scenario.healthStatus);
		console.log(`ok: ${scenario.name} -> page ${page.status}, health ${health.status}`);
	} finally {
		await stopServer(child);
	}
}

console.log('All portfolio outage failure modes passed.');
