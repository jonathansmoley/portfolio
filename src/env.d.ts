/// <reference types="astro/client" />

declare namespace App {
	interface Locals {
		outage?: import('./lib/outage.ts').OutageState;
	}
}
