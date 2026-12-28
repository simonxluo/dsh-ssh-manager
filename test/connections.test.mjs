import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';

test('current roster, password preservation and unsupported-file protection', async (t) => {
	const root = mkdtempSync(join(tmpdir(), 'ssh-panel-'));
	process.env.DSH_HOME = root;
	const file = join(root, 'integrations/dsh-ssh-manager/connections.json');
	t.after(() => rmSync(root, { recursive: true, force: true }));
	let handler;
	const tools = new Map();
	const ctx = {
		inject: (_, fn) => fn(ctx),
		effect: (fn) => { const close = fn(); if (typeof close === 'function') t.after(close); },
		webServer: { register: (route) => { handler = route.handler; } },
		tools: { register: (tool) => { tools.set(tool.name, tool); } },
	};
	apply(ctx, { hosts: {}, autoInclude: false });
	async function panel(body) {
		const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
		req.method = body ? 'POST' : 'GET';
		req.socket = { remoteAddress: '127.0.0.1' };
		req.headers = { host: 'localhost', 'content-type': 'application/json' };
		let status, data;
		await handler(req, { writeHead: (n) => { status = n; }, end: (s) => { data = JSON.parse(s); } });
		assert.ok(!JSON.stringify(data).includes('fixture-secret'));
		return { status, data };
	}
	assert.deepEqual((await panel()).data.value.connections, []);
	const save = { action: 'conn-save', alias: 'test', ip: 'example.invalid', user: 'test' };
	assert.equal((await panel({ ...save, password: 'fixture-secret' })).status, 200);
	assert.equal((await panel({ ...save, port: 2222 })).status, 200);
	assert.equal(statSync(file).mode & 0o777, 0o600);
	const read = () => readFileSync(file, 'utf8');
	const current = read();
	const { connections } = JSON.parse(current);
	assert.equal(connections.test.password, 'fixture-secret');
	assert.equal((await panel()).data.value.connections[0].port, 2222);
	assert.ok(!JSON.stringify(await tools.get('ssh_list').execute({})).includes('fixture-secret'));
	for (const raw of ['{fixture-secret', '{}', '{"version":1,"connections":[]}',
		JSON.stringify({ version: 2, connections }),
		JSON.stringify({ version: 1, connections: { test: { ...connections.test, port: '22' } } })]) {
		writeFileSync(file, raw);
		assert.equal((await panel()).status, 500);
		assert.equal((await panel({ ...save, password: 'fixture-secret' })).status, 500);
		assert.equal(read(), raw);
	}
	writeFileSync(file, current);
	assert.equal((await panel({ action: 'conn-delete', alias: 'test' })).status, 200);
	assert.deepEqual((await panel()).data.value.connections, []);
});
