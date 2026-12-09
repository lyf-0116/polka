const http = require('http');
const polka = require(process.argv[2]);
const DURATION_MS = Number(process.argv[3] || 5000);
const CONCURRENCY = Number(process.argv[4] || 16);

const app = polka();
app.use((req, res, next) => { req.a = 1; next(); }, (req, res, next) => { req.b = 2; next(); });
app.get('/favicon.ico', (req, res) => res.end('x'));
app.get('/', (req, res) => res.end('Hello World'));
app.get('/user/:id', (req, res) => res.end('User: ' + req.params.id));

const urls = ['/', '/favicon.ico', '/user/BOB', '/user/ALICE'];
const server = http.createServer((req, res) => app.handler(req, res));
server.listen(0, '127.0.0.1', () => {
	const port = server.address().port;
	const agent = new http.Agent({ keepAlive: true, maxSockets: CONCURRENCY });
	let count = 0, errors = 0;
	const lat = [];
	const deadline = Date.now() + DURATION_MS;

	function worker() {
		if (Date.now() >= deadline) return maybeFinish();
		const u = urls[count % urls.length];
		const start = process.hrtime.bigint();
		const req = http.request({ host: '127.0.0.1', port, path: u, method: 'GET', agent }, (res) => {
			res.resume();
			res.on('end', () => {
				count++;
				lat.push(Number(process.hrtime.bigint() - start) / 1e6);
				worker();
			});
		});
		req.on('error', () => { errors++; worker(); });
		req.end();
	}
	let finished = false;
	function maybeFinish() {
		if (finished) return;
		if (Date.now() < deadline + 1500) return setTimeout(maybeFinish, 200);
		finished = true;
		const s = lat.sort((a, b) => a - b);
		const p = q => s.length ? Number(s[Math.min(s.length - 1, Math.floor(s.length * q))].toFixed(3)) : null;
		console.log(JSON.stringify({
			module: process.argv[2].includes('baseline') ? 'baseline' : 'patched',
			durationMs: DURATION_MS, concurrency: CONCURRENCY,
			qps: Math.round(count / (DURATION_MS / 1000)),
			requests: count, errors,
			p50ms: p(0.5), p90ms: p(0.9), p99ms: p(0.99), p999ms: p(0.999),
		}));
		agent.destroy();
		server.close(() => process.exit(0));
	}
	for (let i = 0; i < CONCURRENCY; i++) worker();
	setTimeout(maybeFinish, DURATION_MS + 2000);
});
