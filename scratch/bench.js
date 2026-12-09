/*
 * Micro benchmark for the routing/handler hot path.
 * Usage: node scratch/bench.js [polka-index-path] [iterations]
 * Prints per-call latency percentiles (ms) and throughput.
 */
const path = require('path');
const polkaPath = process.argv[2] || path.resolve(__dirname, '../packages/polka');
const N = Number(process.argv[3] || 200000);
const polka = require(polkaPath);

function makeRes() {
	return {
		statusCode: 200, finished: false, headers: {},
		setHeader() {}, getHeader() { return undefined; }, removeHeader() {},
		writeHead(c) { this.statusCode = c; },
		end() { this.finished = true; },
		write() { return true; }, on() {}, once() {}, emit() {},
	};
}

function buildRouteApp() {
	const app = polka();
	function one(req, res, next) { req.one = true; next(); }
	function two(req, res, next) { req.two = true; next(); }
	app.use(one, two);
	app.get('/favicon.ico', (req, res) => res.end('x'));
	app.get('/', (req, res) => res.end('Hello'));
	app.get('/user/:id', (req, res) => res.end('User: ' + req.params.id));
	return app;
}

function buildMountApp(prefixCount) {
	const app = polka();
	app.use((req, res, next) => next());
	for (let i = 0; i < prefixCount; i++) {
		const base = `/svc${i}/v1`; // two-segment prefixes, siblings
		const sub = polka().get('/', (req, res) => res.end('ok')).get('*', (req, res) => res.end('ok'));
		app.use(base, (req, res, next) => next());
		app.use(base, sub);
	}
	return app;
}

function timeHandler(app, urls) {
	// warmup
	for (let i = 0; i < 20000; i++) {
		const u = urls[i % urls.length];
		app.handler({ method: 'GET', url: u, headers: {}, socket: {} }, makeRes());
	}
	const lat = new Float64Array(N);
	const t0 = process.hrtime.bigint();
	for (let i = 0; i < N; i++) {
		const u = urls[i % urls.length];
		const req = { method: 'GET', url: u, headers: {}, socket: {} };
		const res = makeRes();
		const s = process.hrtime.bigint();
		app.handler(req, res);
		lat[i] = Number(process.hrtime.bigint() - s) / 1e6; // ms
	}
	const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
	const sorted = Array.from(lat).sort((a, b) => a - b);
	const p = q => sorted[Math.min(N - 1, Math.floor(N * q))];
	return {
		qps: Math.round(N / (elapsedMs / 1000)),
		p50: p(0.5), p90: p(0.9), p99: p(0.99), p999: p(0.999), max: sorted[N - 1],
	};
}

function timeFind(app, urls) {
	for (let i = 0; i < 20000; i++) app.find('GET', urls[i % urls.length].split('?')[0]);
	const lat = new Float64Array(N);
	const t0 = process.hrtime.bigint();
	for (let i = 0; i < N; i++) {
		const u = urls[i % urls.length].split('?')[0];
		const s = process.hrtime.bigint();
		app.find('GET', u);
		lat[i] = Number(process.hrtime.bigint() - s) / 1e6;
	}
	const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
	const sorted = Array.from(lat).sort((a, b) => a - b);
	const p = q => sorted[Math.min(N - 1, Math.floor(N * q))];
	return { qps: Math.round(N / (elapsedMs / 1000)), p99: p(0.99), p999: p(0.999) };
}

const routeApp = buildRouteApp();
const routeUrls = ['/', '/favicon.ico', '/user/BOB', '/user/ALICE'];
console.log('module:', polkaPath);
console.log('route-app handler:', JSON.stringify(timeHandler(routeApp, routeUrls)));
console.log('route-app find   :', JSON.stringify(timeFind(routeApp, routeUrls)));

const mountApp = buildMountApp(40);
const mountUrls = [];
for (let i = 0; i < 40; i++) mountUrls.push(`/svc${i}/v1?x=1`, `/svc${i}/v1/items?y=2`);
console.log('mount-app handler (40 depth-2 prefixes):', JSON.stringify(timeHandler(mountApp, mountUrls)));
console.log('mount-app find   :', JSON.stringify(timeFind(mountApp, mountUrls)));
