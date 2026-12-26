// Component health evaluation for the portfolio outage contract.
// Env overrides (PORTFOLIO_OUTAGE_COMPONENTS) make every failure mode
// rehearsable locally without real databases or upstream services.

import {
	CircuitBreaker,
	DEFAULT_TIMEOUT_MS,
	evaluateOutage,
	parseForcedOutages,
	probeEndpoint,
	type Component,
	type OutageState,
} from './outage.ts';

const breakers: Record<Component, CircuitBreaker> = {
	api: new CircuitBreaker('api'),
	database: new CircuitBreaker('database'),
	ingestion: new CircuitBreaker('ingestion', 2, 60_000),
};

export function resetHealthBreakers(): void {
	for (const breaker of Object.values(breakers)) breaker.reset();
}

const CHECKS: Array<[Component, string]> = [
	['api', 'PORTFOLIO_API_HEALTH_URL'],
	['database', 'PORTFOLIO_DB_HEALTH_URL'],
	['ingestion', 'PORTFOLIO_INGEST_HEALTH_URL'],
];

export async function getOutageState(
	env: NodeJS.ProcessEnv = process.env
): Promise<OutageState> {
	const statuses = parseForcedOutages(env.PORTFOLIO_OUTAGE_COMPONENTS);
	const timeoutMs = Number(env.PORTFOLIO_HEALTH_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;

	await Promise.all(
		CHECKS.map(async ([component, key]) => {
			const url = env[key];
			if (statuses[component] || !url) return;
			try {
				await probeEndpoint(breakers[component], url, timeoutMs);
				statuses[component] = 'ok';
			} catch {
				statuses[component] =
					component === 'ingestion' ? 'degraded' : 'unavailable';
			}
		})
	);

	return evaluateOutage(statuses);
}
