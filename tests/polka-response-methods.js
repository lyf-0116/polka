const http = require('http');
const polka = require('../packages/polka');
const send = require('../packages/send');
const sendType = require('../packages/send-type');
const { test } = require('./util');

function request(port, method, path) {
	return new Promise((resolve, reject) => {
		const req = http.request({ host: '127.0.0.1', port, method, path }, res => {
			const chunks = [];
			res.on('data', chunk => chunks.push(chunk));
			res.on('end', () => resolve({
				status: res.statusCode,
				headers: res.headers,
				body: Buffer.concat(chunks)
			}));
		});
		req.on('error', reject);
		req.end();
	});
}

function createProxy(targetPort) {
	const proxy = http.createServer((clientReq, clientRes) => {
		const upstream = http.request({
			host: '127.0.0.1',
			port: targetPort,
			method: clientReq.method,
			path: clientReq.url,
			headers: clientReq.headers
		}, upstreamRes => {
			clientRes.writeHead(upstreamRes.statusCode, upstreamRes.headers);
			upstreamRes.pipe(clientRes);
		});
		clientReq.on('error', () => upstream.destroy());
		clientRes.on('error', () => upstream.destroy());
		clientReq.pipe(upstream);
	});
	return new Promise(resolve => proxy.listen(0, '127.0.0.1', () => resolve(proxy)));
}

async function startApp(app) {
	app.listen(0, '127.0.0.1');
	const server = app.server;
	await new Promise(resolve => server.once('listening', resolve));
	const port = server.address().port;
	const proxy = await createProxy(port);
	const proxyPort = proxy.address().port;
	return {
		port,
		proxyPort,
		close: async () => {
			await new Promise(resolve => proxy.close(resolve));
			await new Promise(resolve => server.close(resolve));
		}
	};
}

test('polka::response::same error through helper and fallback has same framing', async t => {
	const errorBody = '{"code":"E_HALF_RESPONSE","message":"request failed"}';
	const expectedLength = Buffer.byteLength(errorBody);

	const app = polka();
	app.use((req, res, next) => {
		if (req.path === '/error-fallback') return next(new Error(errorBody));
		next();
	});
	app.get('/error-helper', (req, res) => send(res, 500, errorBody));

	const runtime = await startApp(app);
	try {
		for (const basePort of [runtime.port, runtime.proxyPort]) {
			const helper = await request(basePort, 'GET', '/error-helper');
			const fallback = await request(basePort, 'GET', '/error-fallback');

			t.is(helper.status, 500, `helper error status via ${basePort === runtime.proxyPort ? 'proxy' : 'direct'}`);
			t.is(fallback.status, 500, `fallback error status via ${basePort === runtime.proxyPort ? 'proxy' : 'direct'}`);
			t.is(helper.headers['content-type'], 'text/plain', 'helper content-type');
			t.is(fallback.headers['content-type'], 'text/plain', 'fallback content-type');
			t.is(Number(helper.headers['content-length']), expectedLength, 'helper content-length');
			t.is(Number(fallback.headers['content-length']), expectedLength, 'fallback content-length');
			t.is(helper.body.toString('utf8'), errorBody, 'helper body');
			t.is(fallback.body.toString('utf8'), errorBody, 'fallback body');

			const typed = await request(basePort, 'GET', '/error-helper');
			t.is(Number(typed.headers['content-length']), expectedLength, 'repeated request keeps length');
		}
	} finally {
		await runtime.close();
	}
	t.end();
});

test('polka::methods::wrong method is 405 and unknown path stays 404', async t => {
	const order = [];
	const app = polka();

	app.use((req, res, next) => {
		order.push('global');
		next();
	});
	app.use('/api', (req, res, next) => {
		order.push('prefix');
		next();
	});
	app.post('/api/orders', (req, res) => res.end('created'));
	app.get('/api/health', (req, res) => sendType(res, 200, { status: 'ok' }));
	app.head('/api/ping', (req, res) => res.setHeader('x-ping', 'pong').end());

	const sub = polka();
	sub.get('/health', (req, res) => res.end('sub health'));
	sub.post('/things', (req, res) => res.end('thing created'));
	app.use('/v1', sub);

	const runtime = await startApp(app);
	try {
		const getPostRoute = await request(runtime.proxyPort, 'GET', '/api/orders');
		t.is(getPostRoute.status, 405, 'GET on POST-only route returns 405 through proxy');
		t.is(getPostRoute.headers.allow, 'POST', '405 Allow lists POST');
		t.is(getPostRoute.headers['content-length'], String(Buffer.byteLength('Method Not Allowed')), '405 has explicit length');
		t.is(getPostRoute.body.toString('utf8'), 'Method Not Allowed', '405 body');

		const postGetRoute = await request(runtime.port, 'POST', '/api/health');
		t.is(postGetRoute.status, 405, 'POST on GET route returns 405');
		t.is(postGetRoute.headers.allow, 'GET, HEAD', 'Allow includes implicit HEAD for GET');

		const headHealth = await request(runtime.proxyPort, 'HEAD', '/api/health');
		t.is(headHealth.status, 200, 'HEAD on GET health route passes through proxy');
		t.is(headHealth.headers['content-type'], 'application/json;charset=utf-8', 'HEAD keeps JSON content type');
		t.is(Number(headHealth.headers['content-length']), Buffer.byteLength(JSON.stringify({ status: 'ok' })), 'HEAD keeps GET entity length');
		t.is(headHealth.body.length, 0, 'HEAD has no response body');

		const headExplicit = await request(runtime.port, 'HEAD', '/api/ping');
		t.is(headExplicit.status, 200, 'explicit HEAD route passes');
		t.is(headExplicit.headers['x-ping'], 'pong', 'explicit HEAD handler headers remain');

		const headSubHealth = await request(runtime.proxyPort, 'HEAD', '/v1/health');
		t.is(headSubHealth.status, 200, 'HEAD reaches GET route inside mounted application');

		const getSubPost = await request(runtime.port, 'GET', '/v1/things');
		t.is(getSubPost.status, 405, 'method mismatch inside mounted application returns 405');
		t.is(getSubPost.headers.allow, 'POST', 'mounted 405 Allow lists POST');

		const unknownPrefix = await request(runtime.proxyPort, 'GET', '/api/missing');
		t.is(unknownPrefix.status, 404, 'unknown path under prefix remains 404');
		t.ok(unknownPrefix.headers.allow === undefined, '404 does not carry Allow');
		t.is(unknownPrefix.body.toString('utf8'), 'Not Found', 'unknown path body');

		const unknownRoot = await request(runtime.port, 'GET', '/totally-missing');
		t.is(unknownRoot.status, 404, 'unregistered root path remains 404');
		t.ok(unknownRoot.headers.allow === undefined, 'root 404 does not carry Allow');

		const postUnknown = await request(runtime.port, 'POST', '/totally-missing');
		t.is(postUnknown.status, 404, 'unknown method/path combination remains 404 instead of 405');
		t.ok(postUnknown.headers.allow === undefined, 'unknown path POST does not get Allow');

		const orderBefore = order.length;
		await request(runtime.port, 'GET', '/api/orders');
		t.deepEqual(order.slice(orderBefore), ['global', 'prefix'], 'global middleware then prefix middleware keep order for a method-mismatch request');
	} finally {
		await runtime.close();
	}
	t.end();
});

test('polka::methods::custom onNoMatch still receives method context', async t => {
	let seen;
	const app = polka({
		onNoMatch: (req, res) => {
			seen = { method: req.method, allowed: req.allowedMethods };
			res.statusCode = 405;
			res.end('custom method response');
		}
	});
	app.get('/only-get', (req, res) => res.end('get'));

	const runtime = await startApp(app);
	try {
		const response = await request(runtime.port, 'POST', '/only-get');
		t.is(response.status, 405, 'custom onNoMatch remains in control');
		t.is(response.body.toString('utf8'), 'custom method response', 'custom body preserved');
		t.deepEqual(seen.allowed, ['GET', 'HEAD'], 'method context is available to custom fallback');
	} finally {
		await runtime.close();
	}
	t.end();
});
