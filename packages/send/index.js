const { STATUS_CODES } = require('http');

module.exports = function (res, code=200, data='', headers={}) {
	let key;
	const obj = {};
	for (key in headers) {
		obj[key.toLowerCase()] = headers[key];
	}

	let type = obj['content-type'] || (typeof res.getHeader === 'function' ? res.getHeader('content-type') : undefined);

	if (Buffer.isBuffer(data)) {
		type = type || 'application/octet-stream';
	} else if (typeof data === 'object' && data !== null) {
		data = JSON.stringify(data);
		type = type || 'application/json;charset=utf-8';
	} else {
		data = data || STATUS_CODES[code];
		type = type || 'text/plain';
	}

	obj['content-type'] = type;
	obj['content-length'] = Buffer.byteLength(data);

	res.writeHead(code, obj);
	res.end(data);
}
