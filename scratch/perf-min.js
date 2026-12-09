const polka = require(process.argv[2]);
const N = Number(process.argv[3] || 100000);

function res() {
	return { statusCode: 200, finished: false, setHeader() {}, getHeader() { return; }, writeHead() {}, end() { this.finished = true; }, write() { return true; }, on() {}, once() {}, emit() {} };
}

function build(kind) {
	const app = polka();
	if (kind === 'route') {
		app.use((q, s, n) => { q.a = 1; n(); }, (q, s, n) => { q.b = 2; n(); });
		app.get('/favicon.ico', (q, s) => s.end('x'));
		app.get('/', (q, s) => s.end('Hello'));
		app.get('/user/:id', (q, s) => s.end(q.params.id));
		return { app, urls: ['/', '/favicon.ico', '/user/BOB', '/user/ALICE'] };
	}
	app.use((q, s, n) => n());
	const urls = [];
	for (let i = 0; i < 40; i++) {
		const base = `/svc${i}/v1`;
		const sub = polka().get('/', (q, s) => s.end('ok')).get('*', (q, s) => s.end('ok'));
		app.use(base, (q, s, n) => n());
		app.use(base, sub);
		urls.push(`/svc${i}/v1?x=1`, `/svc${i}/v1/items?y=2`);
	}
	return { app, urls };
}

const kind = process.argv[4] || 'route';
const { app, urls } = build(kind);

for (let i = 0; i < 20000; i++) app.handler({ method: 'GET', url: urls[i % urls.length], headers: {} }, res());

const samples = [];
const t0 = process.hrtime.bigint();
for (let i = 0; i < N; i++) {
	const req = { method: 'GET', url: urls[i % urls.length], headers: {} };
	const r = res();
	const s = process.hrtime.bigint();
	app.handler(req, r);
	samples.push(Number(process.hrtime.bigint() - s) / 1000); // microseconds
}
const ms = Number(process.hrtime.bigint() - t0) / 1e6;
samples.sort((a, b) => a - b);
const p = q => samples[Math.floor(N * q)];
console.log(JSON.stringify({
	kind,
	module: process.argv[2].includes('baseline') ? 'baseline' : 'patched',
	qps: Math.round(N / (ms / 1000)),
	avgUs: Number((ms * 1000 / N).toFixed(2)),
	p50us: Number(p(0.5).toFixed(2)),
	p99us: Number(p(0.99).toFixed(2)),
	p999us: Number(p(0.999).toFixed(2)),
}));
