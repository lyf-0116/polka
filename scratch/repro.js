const http = require('http');
const polka = require('../packages/polka');

function makeServer(app) {
	return new Promise((resolve) => {
		const server = http.createServer((req, res) => app.handler(req, res));
		server.listen(0, '127.0.0.1', () => resolve(server));
	});
}

function rawRequest(server, rawUrl) {
	return new Promise((resolve) => {
		const req = http.request({
			host: '127.0.0.1',
			port: server.address().port,
			method: 'GET',
			path: rawUrl,
		}, (res) => {
			let body = '';
			res.on('data', d => (body += d));
			res.on('end', () => resolve({ status: res.statusCode, body }));
		});
		req.end();
	});
}

async function main() {
	// Scenario 1: depth-2 direct mount + co-located middleware
	const marks = [];
	const sub = polka().get('/', (req, res) => {
		res.end(JSON.stringify({
			where: 'sub-index',
			url: req.url,
			path: req.path,
			originalUrl: req.originalUrl,
			parsedPathname: req._parsedUrl && req._parsedUrl.pathname,
		}));
	}).get('/deep', (req, res) => {
		res.end(JSON.stringify({ where: 'sub-deep', url: req.url, path: req.path }));
	});

	const app = polka();
	app.use('/api/v1', (req, res, next) => { marks.push('auth:/api/v1'); req.auth = true; next(); });
	app.use('/api/v1', sub);

	const server = await makeServer(app);
	const cases = [
		'/api/v1',
		'/api/v1?',
		'/api/v1?x=1',
		'/api/v1/?x=1',
		'/api/v1/deep?y=2',
		'/api',
	];
	for (const u of cases) {
		const r = await rawRequest(server, u);
		console.log('REQ', u, '=>', r.status, r.body);
	}
	console.log('MARKS', marks);
	server.close();

	// Scenario 2: single-segment mount + query at point (legacy shape)
	const app2 = polka();
	const sub2 = polka().get('/', (req, res) => {
		// re-parse like a downstream middleware would
		const parser = require('../packages/url');
		const info2 = parser(req);
		res.end(JSON.stringify({ url: req.url, path: req.path, reparsed: info2.pathname, search: info2.search }));
	});
	app2.use('/sub', sub2);
	const s2 = await makeServer(app2);
	for (const u of ['/sub', '/sub?', '/sub?x=1', '/sub/?x=1', '/sub/hi?x=1']) {
		const r = await rawRequest(s2, u);
		console.log('SINGLE REQ', u, '=>', r.status, r.body);
	}
	s2.close();

	// Scenario 3: conflict detection
	const app3 = polka().use('/api/v1', polka());
	try {
		app3.get('/api/v1', () => {});
		console.log('CONFLICT depth2 route: NO THROW (bad)');
	} catch (e) {
		console.log('CONFLICT depth2 route threw:', e.message.slice(0, 160));
	}
	try {
		app3.use('/api/v1', polka());
		console.log('CONFLICT depth2 app-remount: no throw (overwrites)');
	} catch (e) {
		console.log('CONFLICT depth2 app-remount threw:', e.message.slice(0, 160));
	}
	try {
		app3.get('/sub', () => {});
		const app4 = polka().use('/sub', polka());
		app4.get('/sub', () => {});
	} catch (e) {
		console.log('LEGACY conflict message:', e.message);
	}
}
main().catch(e => { console.error(e); process.exit(1); });
