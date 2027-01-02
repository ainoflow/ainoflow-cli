import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { EVENTS_DIR, refusedBeside, waitEvents } from '../lib/listener.mjs';

async function server(reply) {
  let n = 0;
  const http = createServer((req, res) => reply(req, res, ++n));
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${http.address().port}`, count: () => n, close: () => http.close() };
}

test('waitEvents tries a 5xx again and returns the events, and returns null when the time runs out first', async () => {
  const s = await server((req, res, n) => (n === 1 ? res.writeHead(502).end() : res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ items: [{ sequence: 4 }] }))));
  try {
    assert.deepEqual(await waitEvents({ base: s.base, headers: {}, wait: 0 }), [{ sequence: 4 }]);
    assert.equal(s.count(), 2);
  } finally { s.close(); }
  const down = await server((req, res) => res.writeHead(503).end());
  try {
    assert.equal(await waitEvents({ base: down.base, headers: {}, wait: 0, until: Date.now() + 500 }), null);
  } finally { down.close(); }
});

test('a refusal is marked only beside an events file of on', () => {
  const dir = mkdtempSync(join(tmpdir(), EVENTS_DIR));
  const other = mkdtempSync(join(tmpdir(), 'elsewhere-'));
  try {
    const file = join(dir, 'events.json');
    writeFileSync(file, '{}');
    assert.equal(refusedBeside(file), `${file}.refused`);
    writeFileSync(join(other, 'events.json'), '{}');
    assert.equal(refusedBeside(join(other, 'events.json')), null, 'another folder');
    assert.equal(refusedBeside(join(dir, 'other.json')), null, 'another file');
    mkdirSync(join(dir, 'missing'));
    assert.equal(refusedBeside(join(dir, 'missing', 'events.json')), null, 'a file that is not there');
    assert.equal(refusedBeside(undefined), null);
    const nested = join(other, `${EVENTS_DIR}x`);
    mkdirSync(nested);
    writeFileSync(join(nested, 'events.json'), '{}');
    assert.equal(refusedBeside(join(nested, 'events.json')), null, 'a folder of that name outside the temporary folder');
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
});
