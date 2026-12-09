const assert = require('assert');
const path = require('path');
const http = require('http');
const { execSync } = require('child_process');
const fs = require('fs');
const polka = require('../packages/polka');

function invoke(app, url) {
	let captured;
	const req = { method: 'GET', url, headers: {}, socket: {} };
	const res = {
		statusCode: 200, finished: false,
		setHeader() {}, getHeader() { return; }, writeHead(c) { this.statusCode = c; },
		end(b) { this.finished = true; captured = b; }, write() { return true; }, on() {}, once() {}, emit() {},
	};
	app.handler(req, res);
	return { status: res.statusCode, body: captured, req };
}

function main() {
	// 1) Pure depth-2 middleware group that terminates, with multiple fns.
	{
		const order = [];
		const app = polka();
		app.use('/aa/bb',
			(req, res, next) => { order.push('m1'); req.seen1 = req.url; next(); },
			(req, res, next) => { order.push('m2'); req.seen2 = req.path; next(); },
			(req, res) => { order.push('terminal'); res.end(JSON.stringify({ u: req.url, p: req.path })); });
		for (const u of ['/aa/bb?z=9', '/aa/bb', '/aa/bb/cc?z=1']) {
			const r = invoke(app, u);
			console.log('pure-bware', u, r.status, r.body);
			assert.strictEqual(r.status, 200);
		}
		assert.deepStrictEqual(order, ['m1', 'm2', 'terminal', 'm1', 'm2', 'terminal', 'm1', 'm2', 'terminal']);
	}

	// 2) Segment boundary: /aa/bbx must not hit the /aa/bb group.
	{
		const app = polka().use('/aa/bb', (req, res) => res.end('hit'));
		const r = invoke(app, '/aa/bbx');
		console.log('boundary /aa/bbx =>', r.status, r.body);
		assert.strictEqual(r.status, 404);
	}

	// 3) Deploy-script style conflict probe: grep stderr for the canonical copy.
	{
		const polkaPath = path.resolve(__dirname, '../packages/polka');
		const script = "const polka = require('" + polkaPath + "');\n" +
			"const app = polka().use('/deploy/api/v2', polka());\n" +
			"app.get('/deploy/api/v2', () => {});\n";
		fs.writeFileSync('/tmp/deploy-conflict-probe.js', script);
		try {
			execSync('node /tmp/deploy-conflict-probe.js', { stdio: 'pipe' });
			throw new Error('expected deploy probe to fail');
		} catch (e) {
			const stderr = e.stderr.toString();
			const line = stderr.split('\n').find(l => l.includes('Cannot mount'));
			console.log('deploy conflict line:', line);
			const ok = /Cannot mount "\.get\('\/deploy\/api\/v2'\)" because a Polka application at "\.use\('\/deploy\/api\/v2'\)" already exists!/.test(stderr);
			assert.ok(ok, 'deploy script conflict pattern must match');
		}
	}

	// 4) Real HTTP end-to-end for the headline auth+app depth-2 query case.
	return new Promise((resolve, reject) => {
		const marks = [];
		const sub = polka().get('/', (req, res) => res.end('SUB:' + req.url + ':' + req.path));
		const app = polka();
		app.use('/api/v1', (req, res, next) => { marks.push('auth'); next(); });
		app.use('/api/v1', sub);
		const server = http.createServer((q, s) => app.handler(q, s));
		server.listen(0, '127.0.0.1', () => {
			const port = server.address().port;
			const get = p => new Promise((res2, rej) => {
				http.get({ host: '127.0.0.1', port, path: p }, resp => {
					let b = ''; resp.on('data', d => { b += d; }); resp.on('end', () => res2({ status: resp.statusCode, b }));
				}).on('error', rej);
			});
			(async () => {
				const r1 = await get('/api/v1?token=abc');
				console.log('http point+query:', r1.status, r1.b);
				assert.strictEqual(r1.status, 200);
				assert.strictEqual(r1.b, 'SUB:/?token=abc:/');
				const r2 = await get('/api/v1');
				console.log('http point no-query:', r2.status, r2.b);
				assert.strictEqual(r2.b, 'SUB:/:/');
				assert.deepStrictEqual(marks, ['auth', 'auth']);
				server.close(() => { console.log('EDGE ALL OK'); resolve(); });
			})().catch(reject);
		});
	});
}

main().catch(e => { console.error(e); process.exit(1); });
