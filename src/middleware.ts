import { defineMiddleware } from 'astro:middleware';
import { site } from './data/site';
import { getOutageState } from './lib/health.ts';
import { renderUnavailableHtml } from './lib/outage-page.ts';
import { outageHeaders } from './lib/outage.ts';

export const onRequest = defineMiddleware(async (context, next) => {
	const outage = await getOutageState();
	context.locals.outage = outage;

	if (outage.status === 503 && context.url.pathname !== '/api/health') {
		return new Response(renderUnavailableHtml(outage, site.name), {
			status: 503,
			headers: {
				...outageHeaders(outage),
				'Content-Type': 'text/html; charset=utf-8',
			},
		});
	}

	const response = await next();
	if (outage.messages.length > 0 && !response.headers.has('Cache-Control')) {
		response.headers.set('Cache-Control', 'no-store');
	}
	return response;
});
