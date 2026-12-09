/* Same-process A/B: patched vs pristine baseline handler hot path. */
const patched = require('/home/feedback/feedback/uidreczz28iXJkl5Wk0/packages/polka');
const baseline = require('/tmp/polka-baseline/packages/polka');

function mockRes() {
	return { statusCode: 200, finished: false, setHeader() {}, getHeader() { return; }, writeHead() {}, end() { this.finished = true; }, write() { return true; }, on() {}, once() {}, emit() {} };
}

function build(lib) {
	const app = lib();
	app.use((q, s, n) => { q.a = 1; n(); }, (q, s, n) => { q.b = 2; n(); });
	app.get('/favicon.ico', (q, s) => s.end('x'));
	app.get('/', (q, s) => s.end('Hello'));
	app.get('/user/:id', (q, s) => s.end(q.params.id));
	return { app, urls: ['/', '/favicon.ico', '/user/BOB', '/user/ALICE'] };
}

const P = build(patched);
const B = build(baseline);

function round(ctx, n) {
	const { app, urls } = ctx;
	const lat = new Array(n);
	const t0 = process.hrtime.bigint();
	for (let i = 0; i < n; i++) {
		const req = { method: 'GET', url: urls[i % urls.length], headers: {} };
		const s = process.hrtime.bigint();
		app.handler(req, mockRes());
		lat[i] = Number(process.hrtime.bigint() - s) / 1000; // us
	}
	const ms = Number(process.hrtime.bigint() - t0) / 1e6;
	lat.sort((a, b) => a - b);
	return { qps: Math.round(n / (ms / 1000)), p50us: +lat[n >> 1].toFixed(2), p99us: +lat[Math.floor(n * 0.99)].toFixed(2) };
}

for (let i = 0; i < 20000; i++) {
	P.app.handler({ method: 'GET', url: P.urls[i % 4], headers: {} }, mockRes());
	B.app.handler({ method: 'GET', url: B.urls[i % 4], headers: {} }, mockRes());
}
const N = 100000;
for (let r = 1; r <= 4; r++) {
	const a = round(P, N);
	const b = round(B, N);
	console.log(JSON.stringify({ round: r, patched: a, baseline: b, p99Ratio: +(a.p99us / b.p99us).toFixed(3), qpsRatio: +(a.qps / b.qps).toFixed(3) }));
}
