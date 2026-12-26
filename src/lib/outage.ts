// Client-facing outage contract (ADR 0003 #23, portfolio #40).
// Pure TypeScript with no Astro dependency so the Node test runner can exercise
// every failure mode directly. No markdown fallback: degraded states are either
// a branded 503 page (blocking components) or a branded advisory banner.

export const COMPONENTS = ['api', 'database', 'ingestion'] as const;
export type Component = (typeof COMPONENTS)[number];
export type BlockingComponent = 'api' | 'database';
export type ComponentStatus = 'ok' | 'degraded' | 'unavailable';

export interface ComponentMessage {
	component: Component;
	title: string;
	detail: string;
	// True only when this component's current status causes a 503 page.
	blocking: boolean;
}

export interface OutageState {
	status: 200 | 503;
	components: Record<Component, ComponentStatus>;
	messages: ComponentMessage[];
	retryAfterSeconds: number;
}

export const COMPONENT_INFO: Record<
	Component,
	Pick<ComponentMessage, 'title' | 'detail'>
> = {
	api: {
		title: 'Site API is temporarily unavailable',
		detail:
			'Live requests to the application API are paused while the service recovers. Please try again shortly.',
	},
	database: {
		title: 'Database is temporarily unavailable',
		detail:
			'Stored content cannot be loaded right now. No stale or fallback copy is served in place of live data.',
	},
	ingestion: {
		title: 'External data ingestion is delayed',
		detail:
			'Background ingestion of external updates is behind schedule. Published content remains available and new items will appear once sync catches up.',
	},
};

export const DEFAULT_TIMEOUT_MS = 1500;
export const DEFAULT_FAILURE_THRESHOLD = 3;
export const DEFAULT_COOLDOWN_MS = 30_000;
export const RETRY_AFTER_SECONDS = 30;

export class CircuitOpenError extends Error {
	readonly component: string;

	constructor(component: string) {
		super(`circuit open for ${component}`);
		this.name = 'CircuitOpenError';
		this.component = component;
	}
}

export class ExternalEndpointError extends Error {
	readonly url: string;

	constructor(url: string) {
		super(`refusing synchronous external fetch: ${url}`);
		this.name = 'ExternalEndpointError';
		this.url = url;
	}
}

// Per-component circuit breaker with tight timeout. No background timers; the
// cooldown is evaluated on the next request, so a quiet service adds no load.
export class CircuitBreaker {
	readonly name: string;
	private readonly failureThreshold: number;
	private readonly cooldownMs: number;
	private state: 'closed' | 'open' | 'half-open' = 'closed';
	private failures = 0;
	private openedAt = 0;

	constructor(
		name: string,
		failureThreshold = DEFAULT_FAILURE_THRESHOLD,
		cooldownMs = DEFAULT_COOLDOWN_MS
	) {
		this.name = name;
		this.failureThreshold = failureThreshold;
		this.cooldownMs = cooldownMs;
	}

	get currentState(): 'closed' | 'open' | 'half-open' {
		return this.state;
	}

	async run<T>(
		work: (signal: AbortSignal) => Promise<T>,
		timeoutMs = DEFAULT_TIMEOUT_MS
	): Promise<T> {
		if (this.state === 'open') {
			if (Date.now() - this.openedAt < this.cooldownMs) {
				throw new CircuitOpenError(this.name);
			}
			this.state = 'half-open';
		}

		const signal = AbortSignal.timeout(timeoutMs);
		try {
			const timeout = new Promise<never>((_resolve, reject) => {
				if (signal.aborted) {
					reject(signal.reason);
					return;
				}
				signal.addEventListener('abort', () => reject(signal.reason), {
					once: true,
				});
			});
			const result = await Promise.race([work(signal), timeout]);
			this.state = 'closed';
			this.failures = 0;
			return result;
		} catch (error) {
			this.failures += 1;
			if (this.state === 'half-open' || this.failures >= this.failureThreshold) {
				this.state = 'open';
				this.openedAt = Date.now();
			}
			throw error;
		}
	}

	reset(): void {
		this.state = 'closed';
		this.failures = 0;
		this.openedAt = 0;
	}
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

// External upstream data is ingested asynchronously into Postgres, never
// fetched synchronously on a user request. Health probes may only target
// loopback or private-network endpoints.
export function assertInternalUrl(raw: string): URL {
	const url = new URL(raw);
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new ExternalEndpointError(raw);
	}
	const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
	const internal =
		LOOPBACK_HOSTS.has(host) ||
		host.endsWith('.internal') ||
		host.startsWith('10.') ||
		host.startsWith('192.168.') ||
		/^172\.(1[6-9]|2\d|3[01])\./.test(host);
	if (!internal) {
		throw new ExternalEndpointError(raw);
	}
	return url;
}

export async function probeEndpoint(
	breaker: CircuitBreaker,
	url: string,
	timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<void> {
	assertInternalUrl(url);
	await breaker.run(async (signal) => {
		const response = await fetch(url, {
			signal,
			cache: 'no-store',
			headers: { Accept: 'application/json' },
		});
		if (!response.ok) {
			throw new Error(`health check failed: HTTP ${response.status}`);
		}
		await response.body?.cancel();
	}, timeoutMs);
}

// Parse PORTFOLIO_OUTAGE_COMPONENTS for local failure-mode rehearsals and
// operator-declared degradation, e.g. "api,ingestion:degraded".
export function parseForcedOutages(
	raw: string | undefined
): Partial<Record<Component, ComponentStatus>> {
	const result: Partial<Record<Component, ComponentStatus>> = {};
	if (!raw) return result;
	for (const entry of raw.split(',')) {
		const [name, rawStatus] = entry.trim().toLowerCase().split(':');
		if (!COMPONENTS.includes(name as Component)) continue;
		const status: ComponentStatus =
			rawStatus === 'degraded' || rawStatus === 'unavailable'
				? rawStatus
				: 'unavailable';
		result[name as Component] = status;
	}
	return result;
}

export function evaluateOutage(
	statuses: Partial<Record<Component, ComponentStatus>>
): OutageState {
	const components: Record<Component, ComponentStatus> = {
		api: 'ok',
		database: 'ok',
		ingestion: 'ok',
	};
	for (const component of COMPONENTS) {
		components[component] = statuses[component] ?? 'ok';
	}
	const messages: ComponentMessage[] = COMPONENTS.filter(
		(component) => components[component] !== 'ok'
	).map((component) => ({
		component,
		...COMPONENT_INFO[component],
		blocking:
			(component === 'api' || component === 'database') &&
			components[component] === 'unavailable',
	}));
	const status: 200 | 503 = (['api', 'database'] as const).some(
		(component) => components[component] === 'unavailable'
	)
		? 503
		: 200;
	return {
		status,
		components,
		messages,
		retryAfterSeconds: RETRY_AFTER_SECONDS,
	};
}

export function outageHeaders(state: OutageState): Record<string, string> {
	const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
	if (state.status === 503) {
		headers['Retry-After'] = String(state.retryAfterSeconds);
	}
	return headers;
}

export function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}
