const send = require('../packages/send');
const { Response } = require('./util/mock');
const { test, toStatusText } = require('./util');

test('polka/send', t => {
	t.is(typeof send, 'function', 'exports a function');
	t.end();
});

test('polka/send::usage::basic', t => {
	let res = new Response();
	let str = toStatusText(200);
	send(res);
	t.is(res.statusCode, 200, 'default statusCode: 200');
	t.is(res.getHeader('content-type'), 'text/plain', 'default content-type: text/plain');
	t.is(res.getHeader('content-length'), Buffer.byteLength(str), 'default content-length matches body');
	t.is(res.body, str, `fallback body: ${str}`);
	t.end();
});

test('polka/send::usage::custom::code', t => {
	let res = new Response();
	let str = toStatusText(404);
	send(res, 404);
	t.is(res.statusCode, 404, 'custom statusCode: 404');
	t.is(res.getHeader('content-type'), 'text/plain', 'default content-type: text/plain');
	t.is(res.getHeader('content-length'), str.length, 'content-length matches status text');
	t.is(res.body, str, `fallback body: ${str}`);
	t.end();
});

test('polka/send::usage::custom::body', t => {
	let res = new Response();
	send(res, 405, 'FOOBAR');
	t.is(res.statusCode, 405, 'custom statusCode: 405');
	t.is(res.getHeader('content-type'), 'text/plain', 'default content-type: text/plain');
	t.is(res.getHeader('content-length'), 6, 'content-length matches custom body');
	t.is(res.body, 'FOOBAR', 'custom body: FOOBAR');
	t.end();
});

test('polka/send::usage::custom::headers', t => {
	let res = new Response();
	send(res, 405, 'Hello', {
		'x-foo': 'hello',
		'x-bar': 'world'
	});
	t.is(res.statusCode, 405, 'custom statusCode: 405');
	t.is(res.getHeaderNames().length, 4, 'custom headers plus response framing added: 4');
	t.is(res.getHeader('x-foo'), 'hello', 'custom headers[x-foo]: hello');
	t.is(res.getHeader('x-bar'), 'world', 'custom headers[x-bar]: world');
	t.is(res.getHeader('content-type'), 'text/plain', 'content-type remains text/plain for string body');
	t.is(res.getHeader('content-length'), 5, 'content-length matches custom body');
	t.is(res.body, 'Hello', 'custom body: Hello');
	t.end();
});

test('polka/send::usage::parity with send-type for a string error', t => {
	const sendType = require('../packages/send-type');
	const left = new Response();
	const right = new Response();
	const body = '{"error":"boom"}';

	send(left, 500, body);
	sendType(right, 500, body);

	t.is(left.statusCode, right.statusCode, 'same status');
	t.is(left.getHeader('content-type'), right.getHeader('content-type'), 'same content-type');
	t.is(left.getHeader('content-length'), right.getHeader('content-length'), 'same content-length');
	t.is(left.body, right.body, 'same body');
	t.end();
});

test('polka/send::usage::object', t => {
	let res = new Response();
	let body = { error: 'boom' };
	send(res, 500, body);
	t.is(res.statusCode, 500, 'object statusCode: 500');
	t.is(res.getHeader('content-type'), 'application/json;charset=utf-8', 'object content-type: json');
	t.is(res.getHeader('content-length'), Buffer.byteLength(JSON.stringify(body)), 'object content-length');
	t.is(res.body, JSON.stringify(body), 'object serialized as JSON');
	t.end();
});
