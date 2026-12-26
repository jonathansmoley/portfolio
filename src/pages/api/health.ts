import type { APIRoute } from 'astro';
import { getOutageState } from '../../lib/health.ts';
import { outageHeaders } from '../../lib/outage.ts';

export const GET: APIRoute = async () => {
	const outage = await getOutageState();
	return new Response(
		JSON.stringify({
			status: outage.status,
			components: outage.components,
			messages: outage.messages.map(({ component, title }) => ({ component, title })),
		}),
		{
			status: outage.status,
			headers: {
				'Content-Type': 'application/json; charset=utf-8',
				...outageHeaders(outage),
			},
		}
	);
};
