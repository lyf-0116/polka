/*
 * Full combinatorial sweep for multi-segment mount fixes.
 * Dimensions: prefix depth (1/2/3) x registered trailing slash (yes/no)
 * x request target (point / point+slash / child / child+deep)
 * x query (none / bare '?' / one param / two params)
 * x wiring (middleware+app in separate use() calls / one use() call).
 * Every group checks chain entry (auth marker), sub-app path shape and
 * a fresh @polka/url re-parse, plus status 200.
 *
 * Usage: node scratch/matrix.js [path-to-polka-index]
 */
const assert = require('assert');
const path = require('path');
const parser = require(path.resolve(__dirname, '../packages/url'));

const polkaPath = process.argv[2] || path.resolve(__dirname, '../packages/polka');
const polka = require(polkaPath);

let total = 0;
let failed = 0;
const failures = [];

function makeRes() {
	return {
		statusCode: 200,
		headers: {},
		finished: false,
		setHeader() {},
		getHeader() { return undefined; },
		removeHeader() {},
		writeHead(code) { this.statusCode = code; },
		end(body) {
			this.finished = true;
			this.body = body == null ? '' : String(body);
		},
		write() { return true; },
		on() {}, once() {}, emit() {},
	};
}

function invoke(app, rawUrl) {
	const req = { method: 'GET', url: rawUrl, headers: {}, socket: {} };
	const res = makeRes();
	app.handler(req, res);
	return { req, res };
}

function reporterFactory(seen, label) {
	return function reporter(req, res) {
		const reparsed = parser(req);
		const payload = {
			label,
			url: req.url,
			path: req.path,
			search: req.search,
			query: req.query,
			originalUrl: req.originalUrl,
			reparsedPathname: reparsed.pathname,
			reparsedSearch: reparsed.search,
			marks: req.marks || [],
		};
		seen.push(payload);
		res.setHeader && res.setHeader('content-type', 'application/json');
		res.end(JSON.stringify(payload));
	};
}

const QUERIES = [
	{ name: 'none', suffix: null, qs: '' },
	{ name: 'bare', suffix: '?', qs: '' },
	{ name: 'one', suffix: '?q=1', qs: 'q=1' },
	{ name: 'multi', suffix: '?a=1&b=two', qs: 'a=1&b=two' },
];

const TARGETS = [
	{ name: 'point', rel: '', expectPath: '/' },
	{ name: 'pointTrail', rel: '/', expectPath: '/' },
	{ name: 'child', rel: '/item', expectPath: '/item' },
	{ name: 'childDeep', rel: '/item/leaf', expectPath: '/item/leaf' },
];

function buildSub(seen) {
	const sub = polka();
	sub.use((req, res, next) => { req.marks.push('sub-global'); next(); });
	const report = reporterFactory(seen, 'sub');
	sub.get('/', report);
	sub.get('/item', report);
	sub.get('/item/leaf', report);
	sub.get('*', report);
	return sub;
}

function buildApp({ segs, regTrail, wiring, marks }) {
	const canonical = '/' + segs.join('/');
	const base = canonical + (regTrail ? '/' : '');
	const seen = [];
	const sub = buildSub(seen);
	const auth = (req, res, next) => { marks.push('auth'); req.marks = req.marks || []; req.marks.push('auth'); req.auth = true; next(); };
	const app = polka();
	app.use((req, res, next) => { req.marks = req.marks || []; req.marks.push('main-global'); next(); });
	if (wiring === 'separate') {
		app.use(base, auth);
		app.use(base, sub);
	} else if (wiring === 'samecall') {
		app.use(base, auth, sub);
	} else {
		throw new Error('unknown wiring ' + wiring);
	}
	return { app, base, canonical, seen };
}

function check(group, cond, detail) {
	total++;
	if (!cond) {
		failed++;
		failures.push({ group, detail });
		console.log('FAIL', group, '::', detail);
	}
}

const DEPTHS = [1, 2, 3];
const WIRINGS = ['separate', 'samecall'];

for (const depth of DEPTHS) {
	const segs = [];
	for (let i = 0; i < depth; i++) segs.push('seg' + (i + 1));
	for (const regTrail of [false, true]) {
		for (const wiring of WIRINGS) {
			const marks = [];
			const { app, canonical } = buildApp({ segs, regTrail, wiring, marks });
			for (const target of TARGETS) {
				for (const q of QUERIES) {
					const pathPart = canonical + target.rel;
					const rawUrl = pathPart + (q.suffix === null ? '' : q.suffix);
					const group = `d${depth} regTrail=${regTrail} wiring=${wiring} target=${target.name} q=${q.name} url=${rawUrl}`;
					const marksBefore = marks.length;
					const { res } = invoke(app, rawUrl);
					let payload = null;
					try { payload = JSON.parse(res.body); } catch (e) { /* not json */ }

					check(group, res.statusCode === 200, `status=${res.statusCode} body=${String(res.body).slice(0, 120)}`);
					check(group, !!payload, 'response is JSON report');
					if (!payload) continue;

					check(group, payload.marks.includes('main-global'), 'main global ran');
					check(group, payload.marks.includes('auth'), 'same-prefix auth middleware entered chain');
					check(group, payload.marks.includes('sub-global'), 'sub-app global middleware ran');
					check(group, marks.length - marksBefore === 1, `auth ran exactly once per request (delta=${marks.length - marksBefore})`);

					const expectUrl = target.expectPath + (q.suffix === null ? '' : q.suffix);
					check(group, payload.path === target.expectPath, `sub req.path=${JSON.stringify(payload.path)} expected ${JSON.stringify(target.expectPath)}`);
					check(group, payload.url === expectUrl, `sub req.url=${JSON.stringify(payload.url)} expected ${JSON.stringify(expectUrl)}`);
					check(group, payload.url.charAt(0) === '/', 'req.url keeps leading slash');
					check(group, payload.url.indexOf('?') === -1 || payload.url.charAt(0) === '/', 'no ?-leading path');
					check(group, payload.reparsedPathname === target.expectPath, `reparse pathname=${JSON.stringify(payload.reparsedPathname)} expected ${JSON.stringify(target.expectPath)}`);
					const expectSearch = q.suffix === null ? null : (q.suffix === '?' ? '?' : q.suffix);
					check(group, payload.search === expectSearch, `req.search=${JSON.stringify(payload.search)} expected ${JSON.stringify(expectSearch)}`);
					check(group, payload.originalUrl === rawUrl, `originalUrl preserved=${JSON.stringify(payload.originalUrl)}`);
				}
			}
		}
	}
}

// ---------------------------------------------------------------------------
// Focused nested-layer topology: outer depth-D prefix -> sub app -> another
// mount layer at `/inner`, request lands on the inner mount point + query.
// ---------------------------------------------------------------------------
for (const depth of [1, 2]) {
	const segs = [];
	for (let i = 0; i < depth; i++) segs.push('outer' + (i + 1));
	const outerBase = '/' + segs.join('/');
	for (const q of QUERIES) {
		for (const innerTarget of ['point', 'pointTrail', 'child']) {
			const marks = [];
			const seen = [];
			const inner = polka();
			inner.use((req, res, next) => { req.marks.push('inner-global'); next(); });
			const report = reporterFactory(seen, 'inner');
			inner.get('/', report);
			inner.get('/x', report);
			inner.get('*', report);

			const mid = polka();
			mid.use((req, res, next) => { req.marks.push('mid-global'); next(); });
			mid.use('/inner', (req, res, next) => { marks.push('inner-auth'); req.marks.push('inner-auth'); next(); }, inner);

			const outer = polka();
			outer.use((req, res, next) => { req.marks = req.marks || []; req.marks.push('outer-global'); next(); });
			outer.use(outerBase, mid);

			const innerRel = innerTarget === 'point' ? '/inner' : innerTarget === 'pointTrail' ? '/inner/' : '/inner/x';
			const expectPath = innerTarget === 'child' ? '/x' : '/';
			const rawUrl = outerBase + innerRel + (q.suffix === null ? '' : q.suffix);
			const group = `nested d${depth} inner=${innerTarget} q=${q.name} url=${rawUrl}`;
			const { res } = invoke(outer, rawUrl);
			let payload = null;
			try { payload = JSON.parse(res.body); } catch (e) {}

			check(group, res.statusCode === 200, `status=${res.statusCode} body=${String(res.body).slice(0, 160)}`);
			check(group, !!payload, 'inner JSON report');
			if (payload) {
				check(group, payload.marks.includes('inner-auth'), 'inner-layer auth ran');
				check(group, payload.marks.includes('inner-global'), 'inner app global ran');
				check(group, payload.path === expectPath, `inner req.path=${JSON.stringify(payload.path)} expected ${JSON.stringify(expectPath)}`);
				const expectUrl = expectPath + (q.suffix === null ? '' : q.suffix);
				check(group, payload.url === expectUrl, `inner req.url=${JSON.stringify(payload.url)} expected ${JSON.stringify(expectUrl)}`);
				check(group, payload.reparsedPathname === expectPath, `inner reparse=${JSON.stringify(payload.reparsedPathname)}`);
				check(group, payload.originalUrl === rawUrl, 'original url preserved through layers');
			}
		}
	}
}

// ---------------------------------------------------------------------------
// Conflict detection: multi-segment app mounts must make route registration
// throw the unchanged canonical message; same-prefix middleware is fine.
// ---------------------------------------------------------------------------
const CONFLICT_CASES = [
	{ mount: '/api/v1', route: '/api/v1', label: 'exact depth2 route' },
	{ mount: '/api/v1', route: '/api/v1/things', label: 'depth2 subpath route' },
	{ mount: '/api/v1', route: '/api/v1/:id', label: 'depth2 param route' },
	{ mount: '/a/b/c', route: '/a/b/c', label: 'depth3 exact route' },
	{ mount: '/sub', route: '/sub', label: 'legacy depth1 exact' },
	{ mount: '/sub', route: '/sub/hi', label: 'legacy depth1 subpath' },
];
for (const c of CONFLICT_CASES) {
	const app = polka().use(c.mount, polka());
	let threw = null;
	try { app.get(c.route, () => {}); } catch (e) { threw = e; }
	const group = `conflict ${c.label}`;
	check(group, threw instanceof Error, 'expected throw');
	if (threw) {
		const re = new RegExp(`Cannot mount "\\.get\\('${c.route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:id/, ':id')}'\\)" because a Polka application at "\\.use\\('${c.mount}'\\)" already exists!`);
		check(group, re.test(threw.message), `message mismatch: ${threw.message}`);
		check(group, threw.message.includes('You should move this handler into your Polka application instead.'), 'keeps guidance suffix');
	}
}

// Same-prefix middleware + app must NOT throw (the headline auth setup).
for (const base of ['/api/v1', '/sub']) {
	const app = polka();
	let ok = true;
	try {
		app.use(base, (req, res, next) => next());
		app.use(base, polka());
		app.use(base, (req, res, next) => next());
	} catch (e) { ok = false; }
	check(`co-located mw+app ${base}`, ok, 'co-located middleware and app allowed');
}

// Duplicate / overlapping app mounts must throw.
for (const pair of [['/api/v1', '/api/v1'], ['/api', '/api/v1'], ['/api/v1', '/api']]) {
	const app = polka().use(pair[0], polka());
	let threw = null;
	try { app.use(pair[1], polka()); } catch (e) { threw = e; }
	check(`app collision ${pair[0]} vs ${pair[1]}`, threw instanceof Error && /Cannot mount/.test(threw.message || ''), 'expected canonical-style conflict throw');
}

console.log(`\nMATRIX groups/assertions: ${total} checks, ${failed} failures`);
if (failed) {
	console.log('FAILURES:', JSON.stringify(failures.slice(0, 20), null, 2));
	process.exit(1);
}
console.log('ALL MATRIX CHECKS PASSED');
