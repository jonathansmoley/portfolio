// Self-contained branded 503 page. Inline styles are deliberate: an outage
// page must stay legible even when static assets or the app CSS fail to load.
// No markdown fallback and no synchronous external requests.

import { escapeHtml, type OutageState } from './outage.ts';

export function renderUnavailableHtml(outage: OutageState, siteName: string): string {
	const safeName = escapeHtml(siteName);
	const cards = outage.messages
		.map(
			(message) => `
			<section class="card" aria-label="${escapeHtml(message.component)} status">
				<h2>${escapeHtml(message.title)}</h2>
				<p>${escapeHtml(message.detail)}</p>
			</section>`
		)
		.join('\n');

	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<meta name="color-scheme" content="light dark" />
	<meta name="robots" content="noindex" />
	<title>Temporarily unavailable | ${safeName}</title>
	<style>
		:root { color-scheme: light dark; }
		* { box-sizing: border-box; }
		body { margin: 0; min-height: 100vh; background: #f5f5f4; color: #44403c;
			font-family: ui-sans-serif, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
		@media (prefers-color-scheme: dark) {
			body { background: #1c1917; color: #d6d3d1; }
			.wrap a, .card { color: #e7e5e4; border-color: #44403c; }
			.status { color: #fca5a5; }
		}
		.wrap { max-width: 48rem; margin: 0 auto; padding: 0 1.5rem; display: flex;
			flex-direction: column; min-height: 100vh; }
		header { padding: 1.25rem 0; border-bottom: 1px solid #d6d3d1; }
		@media (prefers-color-scheme: dark) { header, footer { border-color: #44403c; } }
		header a { color: #1c1917; font-weight: 600; text-decoration: none; }
		main { flex: 1; padding: 3rem 0 4rem; }
		.status { font-size: 0.875rem; font-weight: 600; letter-spacing: 0.06em;
			text-transform: uppercase; color: #b91c1c; margin: 0 0 0.75rem; }
		h1 { font-family: Georgia, 'Times New Roman', serif; font-size: clamp(1.75rem, 4vw, 2.5rem);
			line-height: 1.2; margin: 0 0 1rem; color: #1c1917; }
		@media (prefers-color-scheme: dark) { h1 { color: #f5f5f4; } }
		.lead { font-size: 1.05rem; line-height: 1.7; max-width: 40rem; margin: 0 0 2rem; }
		.card { border: 1px solid #d6d3d1; border-radius: 0.5rem; padding: 1rem 1.25rem;
			margin: 0 0 0.75rem; color: #292524; }
		.card h2 { font-size: 1rem; margin: 0 0 0.35rem; }
		.card p { font-size: 0.95rem; line-height: 1.6; margin: 0; color: #57534e; }
		@media (prefers-color-scheme: dark) { .card p { color: #a8a29e; } }
		footer { padding: 1.25rem 0; border-top: 1px solid #d6d3d1; font-size: 0.875rem;
			color: #78716c; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem; }
	</style>
</head>
<body>
	<div class="wrap" id="top">
		<header><a href="/">${safeName}</a></header>
		<main>
			<p class="status">503 &middot; Service unavailable</p>
			<h1>Some parts of this site are temporarily unavailable.</h1>
			<p class="lead">We are working to restore service. Instead of showing stale content, this page reports exactly which components are affected. Please retry in a moment.</p>
			${cards}
		</main>
		<footer>
			<span>&copy; ${new Date().getFullYear()} | ${safeName}</span>
			<span>Retry-After: ${outage.retryAfterSeconds}s</span>
		</footer>
	</div>
</body>
</html>
`;
}
