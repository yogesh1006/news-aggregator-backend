import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/database.js';

const secret = 'a'.repeat(32);
const account = { email: 'Reader@example.com', password: 'newsreader123' };
const article = { title: 'Space launch', url: 'https://example.org/space' };

async function setup(t, options = {}) {
  const db = openDatabase(':memory:');
  const app = createApp({ db, secret, apiKey: 'fake', ...options });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); db.close(); });

  async function call(path, status, { method = 'GET', body, token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch('http://127.0.0.1:' + server.address().port + path, {
      headers, method, body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    assert.equal(res.status, status, method + ' ' + path);
    if (status !== 204) return res.json();
  }
  function seed(id = 1) {
    db.prepare("INSERT INTO users(id,email,password_hash) VALUES (?,?,'unused')")
      .run(id, id + '@example.com');
    return jwt.sign({}, secret, { subject: String(id), expiresIn: '1h' });
  }
  return { call, db, seed };
}

test('registration hashes passwords, normalizes emails and rejects duplicates', async t => {
  const { call, db } = await setup(t);
  const post = { method: 'POST', body: account };
  assert.deepEqual(await call('/register', 201, post), { id: 1, email: 'reader@example.com' });
  const hash = db.prepare('SELECT password_hash FROM users').get().password_hash;
  assert.ok(await bcrypt.compare(account.password, hash));
  await call('/register', 409, { ...post, body: { ...account, email: 'reader@example.com' } });
  await call('/login', 401, { ...post, body: { ...account, password: 'incorrect' } });
  const { token } = await call('/login', 200, post);
  assert.deepEqual(await call('/preferences', 200, { token }), { categories: ['general'], country: 'us', language: null });
});

test('invalid credentials and malformed JSON return client errors', async t => {
  const { call } = await setup(t);
  for (const body of ['{', {}, { ...account, email: 'bad' }, { ...account, password: 'short' },
    { ...account, password: 'é'.repeat(37) }]) {
    await call('/register', 400, { method: 'POST', body });
  }
  await call('/unknown', 404);
});

test('protected routes reject missing, forged, expired and orphaned tokens', async t => {
  const { call, seed } = await setup(t);
  seed();
  for (const token of [undefined, 'bad', jwt.sign({ sub: '1' }, 'wrong'),
    jwt.sign({ sub: '1', exp: 1 }, secret), jwt.sign({ sub: '2' }, secret)]) {
    await call('/news', 401, { token });
    await call('/preferences', 401, { token });
  }
});

test('preferences validate categories and remain private', async t => {
  const { call, seed } = await setup(t);
  const token = seed();
  for (const categories of [[], ['invalid'], 'sports']) {
    await call('/preferences', 400, { token, method: 'PUT', body: { categories } });
  }
  await call('/preferences', 200, { token, method: 'PUT', body: { categories: ['sports', 'sports'] } });
  assert.deepEqual((await call('/preferences', 200, { token })).categories, ['sports']);
  assert.deepEqual((await call('/preferences', 200, { token: seed(2) })).categories, ['general']);
});

test('feed merges categories, filters bad links, searches and refreshes after 15 minutes', async t => {
  let time = 0;
  const calls = [];
  const { call, seed } = await setup(t, {
    now: () => time,
    request: async (url, options) => {
      assert.equal(options.headers['X-Api-Key'], 'fake');
      const category = url.searchParams.get('category');
      calls.push(category);
      return Response.json({ status: 'ok', articles: [article, { ...article, url: 'javascript:x' },
        { title: category, url: 'https://example.org/' + category }] });
    },
  });
  const token = seed();
  await call('/preferences', 200, { token, method: 'PUT', body: { categories: ['science', 'sports'] } });
  assert.equal((await call('/news', 200, { token })).articles.length, 3);
  assert.equal((await call('/news?q=SPACE', 200, { token })).articles.length, 1);
  assert.equal((await call('/news/search/SPACE', 200, { token })).articles.length, 1);
  await call('/news/search/%20', 400, { token });
  await call('/news/search/space', 401);
  await call('/news?q=', 400, { token });
  assert.deepEqual(calls, ['science', 'sports']);
  time += 900000;
  await call('/news', 200, { token });
  assert.equal(calls.length, 4);
});

test('read and favorite lists are private and idempotent across shared feeds', async t => {
  let count = 0;
  const { call, seed } = await setup(t, { request: async () => {
    count++;
    return Response.json({ status: 'ok', articles: [article] });
  } });
  const token = seed(), other = seed(2);
  const [first] = await Promise.all([token, other].map(token => call('/news', 200, { token })));
  assert.equal(count, 1);
  const id = first.articles[0].id;
  await call('/news/missing/read', 404, { token, method: 'POST' });
  for (const [kind, listPath] of [['read', '/news/read'], ['favorite', '/news/favorites']]) {
    const path = '/news/' + id + '/' + kind;
    for (let i = 0; i < 2; i++) await call(path, 204, { token, method: 'POST' });
    assert.deepEqual(await call(listPath, 200, { token }), first);
    assert.deepEqual(await call(listPath, 200, { token: other }), { articles: [] });
    await call(path, 204, { token, method: 'DELETE' });
    assert.deepEqual(await call(listPath, 200, { token }), { articles: [] });
  }
});

test('missing key allows account use and returns 503 for news', async t => {
  const { call, seed } = await setup(t, { apiKey: '' });
  const token = seed();
  await call('/preferences', 200, { token });
  await call('/news', 503, { token });
});

test('provider failures are sanitized and never cached', async t => {
  const responses = [
    new Response('private', { status: 429 }), new Response('private', { status: 401 }),
    Response.json({}), new DOMException('private', 'TimeoutError'),
    Response.json({ status: 'ok', articles: [] }),
  ];
  const { call, seed } = await setup(t, { request: async () => {
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  } });
  const token = seed();
  for (const status of [503, 502, 502, 504, 200]) {
    assert.ok(!JSON.stringify(await call('/news', status, { token })).includes('private'));
  }
});

test('country and language preferences select sources and isolate cached headlines', async t => {
  const calls = [];
  const { call, seed } = await setup(t, { request: async url => {
    calls.push(url);
    if (url.pathname.endsWith('/sources')) {
      return Response.json({ status: 'ok', sources: [{ id: 'french-news' }] });
    }
    return Response.json({ status: 'ok', articles: [article] });
  } });
  const token = seed();
  const other = seed(2);
  const filters = { categories: ['general'], country: 'fr', language: 'fr' };
  await call('/preferences', 400, { token, method: 'PUT', body: { ...filters, language: 'invalid' } });
  await call('/preferences', 200, { token, method: 'PUT', body: filters });
  assert.deepEqual(await call('/preferences', 200, { token }), filters);
  await call('/news', 200, { token: other });
  await call('/news', 200, { token });
  await call('/news/search/space', 200, { token });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].searchParams.get('country'), 'us');
  assert.deepEqual(Object.fromEntries(calls[1].searchParams), { category: 'general', country: 'fr', language: 'fr' });
  assert.deepEqual(Object.fromEntries(calls[2].searchParams), { sources: 'french-news' });
});

test('SQLite rejects orphaned and incomplete article marks', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO users(id, email, password_hash) VALUES (1, 'reader@example.com', 'unused')");
  db.exec("INSERT INTO articles VALUES ('article', '{}')");
  const insert = db.prepare('INSERT INTO marks VALUES (?, ?, ?)');
  assert.throws(() => insert.run(2, 'article', 'read'), /FOREIGN KEY/);
  assert.throws(() => insert.run(1, 'unknown', 'read'), /FOREIGN KEY/);
  assert.throws(() => insert.run(1, 'article', null), /NOT NULL/);
  assert.throws(() => insert.run(null, 'article', 'read'), /NOT NULL/);
  assert.throws(() => insert.run(1, null, 'read'), /NOT NULL/);
});
