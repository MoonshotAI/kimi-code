import { describe, expect, it } from 'bun:test';

import { VStack } from '../src/components/v-stack.ts';
import type { Component } from '../src/tui.ts';

function stub(name: string, lines: string[], hits: string[]): Component {
	return {
		render: () => [...lines],
		handleMouse: () => {
			hits.push(name);
			return { handled: true };
		},
	} as Component;
}

describe('VStack mouse dispatch', () => {
	it('maps clicks against the current render, not the previous frame', () => {
		const hits: string[] = [];
		const head = stub('head', ['head'], hits);
		const bodyLines = ['body'];
		const body = stub('body', bodyLines, hits);
		const stack = new VStack([head, body]);

		stack.render(10);
		bodyLines.push('body-2');
		stack.render(10);

		stack.handleMouse({
			type: 'press',
			button: 'left',
			x: 0,
			y: 2,
			screenX: 0,
			screenY: 2,
			width: 10,
			height: 10,
			shift: false,
			alt: false,
			ctrl: false,
		});

		expect(hits).toEqual(['body']);
	});
});
