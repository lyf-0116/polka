const polka = require('../packages/polka');
const parseUrl = require('../packages/url');
const { test } = require('./util');

function mockRes() {
	return {
		statusCode: 200,
		finished: false,
		headers: {},
		setHeader() {},
		getHeader() { return undefined; },
		removeHeader() {},
		writeHead(code) { this.statusCode = code; },
		end(body) { this.finished = true; this.body = body == null ? '' : String(body); },
		write() { return true; },
		on() {}, once() {}, emit() {},
	};
}

function hit(app, rawUrl, method) {
	const req = { method: method || 'GET', url: rawUrl, headers: {}, socket: {} };
	const res = mockRes();
	app.handler(req, res);
	let json = null;
	try { json = JSON.parse(res.body); } catch (e) { /* non-JSON response */ }
	return { status: res.statusCode, body: res.body, json, req };
}

function reportingSub(seen) {
	const sub = polka();
	sub.use((req, res, next) => { req.marks = req.marks || []; req.marks.push('sub-global'); next(); });
	const report = (req, res) => {
		const reparsed = parseUrl(req);
		const payload = {
			url: req.url,
			path: req.path,
			search: req.search,
			query: req.query,
			originalUrl: req.originalUrl,
			reparsedPathname: reparsed.pathname,
			marks: req.marks,
		};
		seen.push(payload);
		res.end(JSON.stringify(payload));
	};
	sub.get('/', report);
	sub.get('/item', report);
	sub.get('/item/leaf', report);
	sub.get('*', report);
	return sub;
}

test('polka::mount-depth::multi-segment middleware enters chain', t => {
	t.plan(8);
	const order = [];
	const seen = [];
	const sub = reportingSub(seen);
	const app = polka();
	app.use((req, res, next) => { req.marks = ['main-global']; order.push('main'); next(); });
	app.use('/api/v1', (req, res, next) => { req.marks.push('auth'); order.push('auth'); next(); });
	app.use('/api/v1', sub);

	const r = hit(app, '/api/v1?token=abc');
	t.is(r.status, 200, 'depth-2 mount point with query returns 200');
	t.ok(r.json, 'sub-app reported its view');
	t.deepEqual(r.json.marks, ['main-global', 'auth', 'sub-global'], 'main global -> same-prefix auth -> sub global order');
	t.deepEqual(order, ['main', 'auth'], 'auth middleware ran once');
	t.is(r.json.path, '/', 'sub sees root path at mount point');
	t.is(r.json.url, '/?token=abc', 'sub url keeps leading slash with query');
	t.is(r.json.reparsedPathname, '/', 're-parsing the sub url yields root path');
	t.is(r.json.originalUrl, '/api/v1?token=abc', 'original url preserved');
	t.end();
});

test('polka::mount-depth::path shape matrix', t => {
	const queries = [
		{ raw: '', urlSuffix: '', expectSearch: null, expectUrlSuffix: '' },
		{ raw: '?', urlSuffix: '?', expectSearch: '?', expectUrlSuffix: '?' },
		{ raw: '?q=1', urlSuffix: '?q=1', expectSearch: '?q=1', expectUrlSuffix: '?q=1' },
		{ raw: '?a=1&b=two', urlSuffix: '?a=1&b=two', expectSearch: '?a=1&b=two', expectUrlSuffix: '?a=1&b=two' },
	];
	const targets = [
		{ rel: '', expectPath: '/' },
		{ rel: '/', expectPath: '/' },
		{ rel: '/item', expectPath: '/item' },
		{ rel: '/item/leaf', expectPath: '/item/leaf' },
	];
	const depths = [
		{ segs: ['seg1'], base: '/seg1' },
		{ segs: ['seg1', 'seg2'], base: '/seg1/seg2' },
		{ segs: ['seg1', 'seg2', 'seg3'], base: '/seg1/seg2/seg3' },
	];

	let groups = 0;
	for (const depth of depths) {
		for (const regTrail of [false, true]) {
			for (const wiring of ['separate', 'samecall']) {
				for (const target of targets) {
					for (const q of queries) {
						groups++;
						const seen = [];
						const sub = reportingSub(seen);
						const base = depth.base + (regTrail ? '/' : '');
						const app = polka();
						app.use((req, res, next) => { req.marks = []; next(); });
						const auth = (req, res, next) => { req.marks.push('auth'); next(); };
						if (wiring === 'separate') {
							app.use(base, auth);
							app.use(base, sub);
						} else {
							app.use(base, auth, sub);
						}
						const rawUrl = depth.base + target.rel + q.raw;
						const r = hit(app, rawUrl);
						const label = `d${depth.segs.length} trail=${regTrail} ${wiring} ${target.rel || 'point'} ${q.raw || 'no-query'}`;
						t.is(r.status, 200, `${label}: status 200 (got ${r.status} ${r.body})`);
						t.ok(r.json, `${label}: JSON report`);
						if (!r.json) continue;
						t.ok(r.json.marks.includes('auth'), `${label}: same-prefix middleware in chain`);
						t.is(r.json.path, target.expectPath, `${label}: sub path=${r.json.path}`);
						t.is(r.json.url, target.expectPath + q.expectUrlSuffix, `${label}: sub url=${r.json.url}`);
						t.is(r.json.reparsedPathname, target.expectPath, `${label}: reparse pathname`);
						t.is(r.json.search, q.expectSearch, `${label}: search preserved`);
						t.is(r.json.originalUrl, rawUrl, `${label}: original url`);
					}
				}
			}
		}
	}
	t.ok(groups >= 192, `swept ${groups} depth/trail/wiring/target/query groups`);
	t.end();
});

test('polka::mount-depth::nested extra mount layer', t => {
	t.plan(7);
	const seen = [];
	const inner = reportingSub(seen);
	const mid = polka();
	mid.use((req, res, next) => { req.marks = req.marks || []; req.marks.push('mid'); next(); });
	mid.use('/inner', (req, res, next) => { req.marks.push('inner-auth'); next(); }, inner);
	const outer = polka();
	outer.use((req, res, next) => { req.marks = []; next(); });
	outer.use('/outer1/outer2', mid);

	const r = hit(outer, '/outer1/outer2/inner?x=1');
	t.is(r.status, 200, 'nested depth-2 outer + inner layer at point+query');
	t.ok(r.json, 'inner app reported');
	t.deepEqual(r.json.marks, ['mid', 'inner-auth', 'sub-global'], 'layer middleware order');
	t.is(r.json.path, '/', 'innermost app sees root path');
	t.is(r.json.url, '/?x=1', 'innermost url canonical');
	t.is(r.json.reparsedPathname, '/', 'no ?-leading path after re-parse');
	t.is(r.json.originalUrl, '/outer1/outer2/inner?x=1', 'full original url preserved');
	t.end();
});

test('polka::mount-depth::conflicts report multi-segment collisions', t => {
	const cases = [
		{ mount: '/api/v1', route: '/api/v1' },
		{ mount: '/api/v1', route: '/api/v1/things' },
		{ mount: '/api/v1', route: '/api/v1/:id' },
		{ mount: '/a/b/c', route: '/a/b/c' },
	];
	t.plan(cases.length * 2 + 5);
	for (const c of cases) {
		const app = polka().use(c.mount, polka());
		let err = null;
		try { app.get(c.route, () => {}); } catch (e) { err = e; }
		t.ok(err instanceof Error, `throws for ${c.route} over ${c.mount}`);
		const pattern = new RegExp(`Cannot mount "\\.get\\('${c.route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:/g, '\\:')}'\\)" because a Polka application at "\\.use\\('${c.mount}'\\)" already exists!`);
		t.ok(err && pattern.test(err.message), `canonical message names full prefix for ${c.route}: ${err && err.message}`);
	}

	// The legacy single-segment message must remain byte-identical.
	const legacy = polka().use('/sub', polka());
	let legacyErr = null;
	try { legacy.get('/sub', () => {}); } catch (e) { legacyErr = e; }
	t.is(legacyErr.message, `Cannot mount ".get('/sub')" because a Polka application at ".use('/sub')" already exists! You should move this handler into your Polka application instead.`, 'legacy conflict copy unchanged');

	// Co-located middleware + app at a two-segment prefix is allowed.
	const coLocated = polka();
	t.doesNotThrow(() => {
		coLocated.use('/api/v1', (req, res, next) => next());
		coLocated.use('/api/v1', polka());
		coLocated.use('/api/v1', (req, res, next) => next());
	}, 'same-prefix middleware and application coexist');

	// Duplicate / overlapping application mounts are reported too.
	for (const pair of [['/api/v1', '/api/v1'], ['/api', '/api/v1'], ['/api/v1', '/api']]) {
		const app = polka().use(pair[0], polka());
		let err = null;
		try { app.use(pair[1], polka()); } catch (e) { err = e; }
		t.ok(err instanceof Error && /Cannot mount/.test(err.message), `app collision ${pair[0]} vs ${pair[1]} reported`);
	}
	t.end();
});

test('polka::mount-depth::single-segment legacy contract unchanged', t => {
	t.plan(6);
	const seen = [];
	const sub = reportingSub(seen);
	const app = polka().use('sub', sub);

	const r1 = hit(app, '/sub');
	t.is(r1.status, 200, 'GET /sub still mounts');
	t.is(r1.json.url, '/', 'mount point without query still sees /');
	t.is(r1.json.path, '/', 'mount point path is /');

	const r2 = hit(app, '/sub/hi?a=0');
	t.is(r2.status, 200, 'GET /sub/hi?a=0 still routes');
	t.is(r2.json.url, '/hi?a=0', 'sub url keeps stripped path plus query');
	t.is(r2.json.query && r2.json.query.a, '0', 'query parsed for sub-app');
	t.end();
});
