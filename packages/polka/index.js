const http = require('http');
const Router = require('trouter');
const { parse } = require('querystring');
const parser = require('@polka/url');

function lead(x) {
	return x.charCodeAt(0) === 47 ? x : ('/' + x);
}

function value(x) {
  let y = x.indexOf('/', 1);
  return y > 1 ? x.substring(0, y) : x;
}

// Segment-aware prefix match: a stored mount `base` (always leading-slash
// prefixed) matches `pathname` at the mount point itself or anywhere below
// it, but never across a segment boundary (`/api` must not match `/apiv2`).
function matchesBase(base, pathname) {
	if (pathname === base) return true;
	if (base.charAt(base.length - 1) === '/') {
		return pathname.startsWith(base) || pathname === base.slice(0, -1);
	}
	return pathname.startsWith(base + '/');
}

// Longest registered prefix matching the request path. The legacy first
// segment lookup in `handler` already covers single-segment bases; this scan
// is the fallback for full multi-segment bases such as `/api/v1`.
function findBase(app, pathname) {
	let best;
	let keys = app._bases;
	for (let i = 0; i < keys.length; i++) {
		let base = keys[i];
		if (matchesBase(base, pathname) && (best === void 0 || base.length > best.length)) {
			best = base;
		}
	}
	return best;
}

// Strip a mount prefix from the path portion of `req.url` while preserving
// the query string. The result always keeps a leading slash so a downstream
// parser (or another mount layer) never sees a `?`-prefixed path. The strip
// is idempotent: when the current path no longer carries `str` (for example
// the co-located base shim runs after app dispatch already stripped it), the
// request is left untouched.
function mutate(str, req) {
	let url = req.url || '';
	let qi = url.indexOf('?');
	let path = qi === -1 ? url : url.substring(0, qi);
	let search = qi === -1 ? '' : url.substring(qi);

	let rest;
	if (path === str) {
		rest = '/';
	} else if (str.charAt(str.length - 1) === '/' && path === str.slice(0, -1)) {
		// Registered as `/api/v1/` but requested at the mount point `/api/v1`.
		rest = '/';
	} else if (path.startsWith(str)) {
		rest = path.substring(str.length);
		if (str.charAt(str.length - 1) !== '/' && rest.charAt(0) !== '/') {
			rest = '/' + rest;
		}
	}

	if (rest !== void 0) {
		if (rest === '') rest = '/';
		if (rest.charAt(0) !== '/') rest = '/' + rest;
		path = rest;
	}
	if (path === '') path = '/';
	if (path.charAt(0) !== '/') path = '/' + path;

	req.path = path;
	req.url = path + search;
}

function onError(err, req, res, next) {
	let code = (res.statusCode = err.code || err.status || 500);
	if (typeof err === 'string' || Buffer.isBuffer(err)) res.end(err);
	else res.end(err.message || http.STATUS_CODES[code]);
}

class Polka extends Router {
	constructor(opts={}) {
		super(opts);
		this.apps = {};
		this.wares = [];
		this.bwares = {};
		this._bases = [];
		this.parse = parser;
		this.server = opts.server;
		this.handler = this.handler.bind(this);
		this.onError = opts.onError || onError; // catch-all handler
		this.onNoMatch = opts.onNoMatch || this.onError.bind(null, { code:404 });
	}

	add(method, pattern, ...fns) {
		let route = lead(pattern);
		let base = this.conflictBase(route);
		if (base !== void 0) throw new Error(`Cannot mount ".${method.toLowerCase()}('${route}')" because a Polka application at ".use('${base}')" already exists! You should move this handler into your Polka application instead.`);
		return super.add(method, pattern, ...fns);
	}

	// The Polka application prefix that conflicts with a route pattern,
	// matched with the same segment boundaries as request resolution. The
	// longest prefix wins so a multi-segment mount such as `/api/v1` is
	// reported in full instead of being truncated to its first segment.
	conflictBase(route) {
		let best;
		for (let base in this.apps) {
			if (matchesBase(base, route) && (best === void 0 || base.length > best.length)) {
				best = base;
			}
		}
		return best;
	}

	use(base, ...fns) {
		if (typeof base === 'function') {
			this.wares = this.wares.concat(base, fns);
		} else if (base === '/') {
			this.wares = this.wares.concat(fns);
		} else {
			base = lead(base);
			if (this._bases.indexOf(base) === -1) this._bases.push(base);
			fns.forEach(fn => {
				if (fn instanceof Polka) {
					this.mountApp(base, fn);
				} else {
					let arr = this.bwares[base] || [];
					arr.length > 0 || arr.push((r, _, nxt) => (mutate(base, r),nxt()));
					this.bwares[base] = arr.concat(fn);
				}
			});
		}
		return this; // chainable
	}

	// Two Polka applications must not be mounted on the same or overlapping
	// segment prefixes. Middleware groups may share a prefix with an app (the
	// "auth mounted at the same prefix" setup), so only application mounts are
	// checked here.
	mountApp(base, app) {
		for (let existing in this.apps) {
			if (base === existing || matchesBase(base, existing) || matchesBase(existing, base)) {
				throw new Error(`Cannot mount ".use('${base}')" because a Polka application at ".use('${existing}')" already exists! You should move this application into the existing Polka application instead.`);
			}
		}
		this.apps[base] = app;
	}

	listen() {
		(this.server = this.server || http.createServer()).on('request', this.handler);
		this.server.listen.apply(this.server, arguments);
		return this;
	}

	handler(req, res, info) {
		info = info || this.parse(req);
		let fns=[], arr=this.wares, obj=this.find(req.method, info.pathname);
		req.originalUrl = req.originalUrl || req.url;
		let base = value(req.path = info.pathname);
		// Single-segment bases resolve through the legacy first-segment key
		// lookup above. Only when that misses do we scan the registered
		// prefixes for a full multi-segment base (`/api/v1`).
		if (this.bwares[base] === void 0 && this.apps[base] === void 0) {
			let deep = findBase(this, info.pathname);
			if (deep !== void 0) base = deep;
		}
		if (this.bwares[base] !== void 0) {
			arr = arr.concat(this.bwares[base]);
		}
		if (obj) {
			fns = obj.handlers;
			req.params = obj.params;
		} else if (this.apps[base] !== void 0) {
			mutate(base, req); info.pathname=req.path; //=> updates
			fns.push(this.apps[base].handler.bind(null, req, res, info));
		}
		fns.push(this.onNoMatch);
		// Grab addl values from `info`
		req.search = info.search;
		req.query = parse(info.query);
		// Exit if only a single function
		let i=0, len=arr.length, num=fns.length;
		if (len === i && num === 1) return fns[0](req, res);
		// Otherwise loop thru all middleware
		let next = err => err ? this.onError(err, req, res, next) : loop();
		let loop = _ => res.finished || (i < len) && arr[i++](req, res, next);
		arr = arr.concat(fns);
		len += num;
		loop(); // init
	}
}

module.exports = opts => new Polka(opts);
