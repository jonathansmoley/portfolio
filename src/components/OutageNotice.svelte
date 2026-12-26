<script lang="ts">
	import type { ComponentMessage } from '../lib/outage.ts';

	interface Props {
		messages: ComponentMessage[];
	}

	let { messages }: Props = $props();
</script>

{#if messages.length}
	<aside
		role="status"
		aria-label="Service status"
		class="mb-10 rounded-lg border border-amber-300 bg-amber-50/80 p-4 dark:border-amber-800 dark:bg-amber-950/30"
	>
		<p class="mb-2 text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
			Partial service degradation
		</p>
		<ul class="space-y-2 text-sm">
			{#each messages as message (message.component)}
				<li>
					<span class="font-semibold text-stone-900 dark:text-stone-100">{message.title}:</span>
					<span class="text-stone-700 dark:text-stone-300">{message.detail}</span>
				</li>
			{/each}
		</ul>
	</aside>
{/if}
