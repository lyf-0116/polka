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

function mutate(str, req) {
	req.url = req.url.substring(str.length) || '/';
	req.path = req.path.substring(str.length) || '/';
}

const METHOD_ORDER = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE'];

function payloadFor(data, code) {
	if (Buffer.isBuffer(data)) return data;
	return Buffer.from(data == null ? http.STATUS_CODES[code] : String(data));
}

function writePlain(res, code, data, headers) {
	const payload = payloadFor(data, code);
	if (res.headersSent || res.finished) return res.end(payload);

	res.statusCode = code;
	if (headers) {
		for (const key in headers) res.setHeader(key, headers[key]);
	}
	if (typeof res.getHeader === 'function' && res.getHeader('content-type') == null) {
		res.setHeader('Content-Type', 'text/plain');
	}
	res.setHeader('Content-Length', payload.length);
	return res.end(payload);
}

function onError(err, req, res, next) {
	let code = err.code || err.status || 500;
	let data;
	if (typeof err === 'string' || Buffer.isBuffer(err)) data = err;
	else data = err.message || http.STATUS_CODES[code];
	return writePlain(res, code, data);
}

function onNoMatch(req, res) {
	const allowed = req.allowedMethods;
	if (Array.isArray(allowed) && allowed.length) {
		return writePlain(res, 405, http.STATUS_CODES[405], {
			Allow: allowed.join(', ')
		});
	}
	return writePlain(res, 404, http.STATUS_CODES[404]);
}

class Polka extends Router {
	constructor(opts={}) {
		super(opts);
		this.apps = {};
		this.wares = [];
		this.bwares = {};
		this.parse = parser;
		this.server = opts.server;
		this.handler = this.handler.bind(this);
		this.onError = opts.onError || onError; // catch-all handler
		this.onNoMatch = opts.onNoMatch || onNoMatch;
	}

	allowedMethods(pathname, currentMethod) {
		const allowed = [];
		const methods = Object.keys(this.routes);

		for (let i = 0; i < methods.length; i++) {
			const method = methods[i];
			if (method === currentMethod) continue;
			if (!this.find(method, pathname)) continue;

			if (method === '*') return METHOD_ORDER.slice();
			const name = method.toUpperCase();
			if (allowed.indexOf(name) === -1) allowed.push(name);
		}

		if (allowed.indexOf('GET') !== -1 && allowed.indexOf('HEAD') === -1) {
			allowed.splice(allowed.indexOf('GET') + 1, 0, 'HEAD');
		}
		return allowed.sort((a, b) => {
			let ai = METHOD_ORDER.indexOf(a);
			let bi = METHOD_ORDER.indexOf(b);
			if (ai === -1) ai = METHOD_ORDER.length;
			if (bi === -1) bi = METHOD_ORDER.length;
			return ai - bi || (a < b ? -1 : a > b ? 1 : 0);
		});
	}

	add(method, pattern, ...fns) {
		let base = lead(value(pattern));
		if (this.apps[base] !== void 0) throw new Error(`Cannot mount ".${method.toLowerCase()}('${lead(pattern)}')" because a Polka application at ".use('${base}')" already exists! You should move this handler into your Polka application instead.`);
		return super.add(method, pattern, ...fns);
	}

	use(base, ...fns) {
		if (typeof base === 'function') {
			this.wares = this.wares.concat(base, fns);
		} else if (base === '/') {
			this.wares = this.wares.concat(fns);
		} else {
			base = lead(base);
			fns.forEach(fn => {
				if (fn instanceof Polka) {
					this.apps[base] = fn;
				} else {
					let arr = this.bwares[base] || [];
					arr.length > 0 || arr.push((r, _, nxt) => (mutate(base, r),nxt()));
					this.bwares[base] = arr.concat(fn);
				}
			});
		}
		return this; // chainable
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
		if (this.bwares[base] !== void 0) {
			arr = arr.concat(this.bwares[base]);
		}
		if (obj) {
			fns = obj.handlers;
			req.params = obj.params;
		} else if (this.apps[base] !== void 0) {
			mutate(base, req); info.pathname=req.path; //=> updates
			fns.push(this.apps[base].handler.bind(null, req, res, info));
		} else {
			if (req.method === 'HEAD') {
				const getRoute = this.find('GET', info.pathname);
				if (getRoute) {
					obj = getRoute;
					fns = obj.handlers;
					req.params = obj.params;
				}
			}
			if (!obj) req.allowedMethods = this.allowedMethods(info.pathname, req.method);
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
