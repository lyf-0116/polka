/*
 * Clean throughput/latency bench for one scenario in a fresh process.
 * Usage: node scratch/bench2.js <route|mount> <polka-index-path> [rounds]
 */
const http = require('http');
const polka = require(process.argv[3] || require('path').resolve(__dirname, '../packages/polka'));
const scenario = process.argv[2] || 'route';
const ROUNDS = Number(process.argv[4] || 5);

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
	const one = (req, res, next) => { req.one = true; next(); };
	const two = (req, res, next) => { req.two = true; next(); };
	app.use(one, two);
	app.get('/favicon.ico', (req, res) => res.end('x'));
	app.get('/', (req, res) => res.end('Hello'));
	app.get('/user/:id', (req, res) => res.end('User: ' + req.params.id));
	return { app, urls: ['/', '/favicon.ico', '/user/BOB', '/user/ALICE'] };
}

function buildMountApp() {
	const app = polka();
	app.use((req, res, next) => next());
	const urls = [];
	for (let i = 0; i < 40; i++) {
		const base = `/svc${i}/v1`;
		const sub = polka().get('/', (req, res) => res.end('ok')).get('*', (req, res) => res.end('ok'));
		app.use(base, (req, res, next) => next());
		app.use(base, sub);
		urls.push(`/svc${i}/v1?x=1`, `/svc${i}/v1/items?y=2`);
	}
	return { app, urls };
}

const { app, urls } = scenario === 'mount' ? buildMountApp() : buildRouteApp();

function once(N, measureLatency) {
	for (let i = 0; i < 50000; i++) {
		app.handler({ method: 'GET', url: urls[i % urls.length], headers: {}, socket: {} }, makeRes());
	}
	const lats = measureLatency ? new Array(N) : null;
	const t0 = process.hrtime.bigint();
	for (let i = 0; i < N; i++) {
		const req = { method: 'GET', url: urls[i % urls.length], headers: {}, socket: {} };
		const res = makeRes();
		if (measureLatency) {
			const s = process.hrtime.bigint();
			app.handler(req, res);
			lats[i] = Number(process.hrtime.bigint() - s) / 1e6;
		} else {
			app.handler(req, res);
		}
	}
	const ms = Number(process.hrtime.bigint() - t0) / 1e6;
	const out = { qps: Math.round(N / (ms / 1000)), avgMs: Number((ms / N).toFixed(4)) };
	if (measureLatency) {
		const s = lats.sort((a, b) => a - b);
		out.p50 = Number(s[Math.floor(N * 0.5)].toFixed(4));
		out.p99 = Number(s[Math.floor(N * 0.99)].toFixed(4));
		out.p999 = Number(s[Math.floor(N * 0.999)].toFixed(4));
	}
	return out;
}

const N = 300000;
for (let r = 1; r <= ROUNDS; r++) {
	console.log(`round ${r} throughput-only:`, JSON.stringify(once(N, false)));
}
console.log('latency sample:', JSON.stringify(once(100000, true)));

// Real HTTP keep-alive throughput against a live server.
const server = http.createServer((req, res) => app.handler(req, res));
server.listen(0, '127.0.0.1', () => {
	const port = server.address().port;
	const agents = [new http.Agent({ keepAlive: true, maxSockets: 8 })];
	const DURATION_MS = 6000;
	let count = 0;
	let errors = 0;
	const lat = [];
	const deadline = Date.now() + DURATION_MS;

	function request() {
		if (Date.now() > deadline) {
			if (count === 0 || (Date.now() - deadline) > 2000) return finish();
			return;
		}
		const u = urls[count % urls.length];
		const start = process.hrtime.bigint();
		const req = http.request({ host: '127.0.0.1', port, path: u, method: 'GET', agent: agents[0] }, (res) => {
			res.resume();
			res.on('end', () => {
				count++;
				lat.push(Number(process.hrtime.bigint() - start) / 1e6);
				request();
			});
		});
		req.on('error', () => { errors++; request(); });
		req.end();
	}
	for (let c = 0; c < 8; c++) request();

	function finish() {
		const secs = DURATION_MS / 1000;
		const s = lat.sort((a, b) => a - b);
		const p = q => s.length ? Number(s[Math.min(s.length - 1, Math.floor(s.length * q))].toFixed(3)) : null;
		console.log('HTTP keep-alive:', JSON.stringify({
			qps: Math.round(count / secs),
			requests: count, errors,
			p50ms: p(0.5), p99ms: p(0.99), p999ms: p(0.999),
		}));
		agents[0].destroy();
		server.close(() => process.exit(0));
	}
	setTimeout(() => finish(), DURATION_MS + 3000);
});
