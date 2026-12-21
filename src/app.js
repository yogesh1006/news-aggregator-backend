import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { ApiError, createFeed } from './news.js';

const preferences = z.strictObject({
  country: z.enum('ae ar at au be bg br ca ch cn co cu cz de eg fr gb gr hk hu id ie il in it jp kr lt lv ma mx my ng nl no nz ph pl pt ro rs ru sa se sg si sk th tr tw ua us ve za'.split(' ')).nullable().optional(),
  language: z.enum('ar de en es fr he it nl no pt ru sv ud zh'.split(' ')).nullable().optional(),
  categories: z.array(z.enum([
    'business', 'entertainment', 'general', 'health', 'science', 'sports', 'technology',
  ])).min(1).max(7).transform(values => [...new Set(values)]),
});
const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(8).refine(value => Buffer.byteLength(value) <= 72,
    'Passwords may contain up to 72 bytes'),
});
const keyword = z.string().trim().min(1).max(100);
const search = z.strictObject({ q: keyword.optional() });

export function createApp({ db, secret, apiKey, request, now }) {
  if (!secret || secret.trim().length < 32) throw new Error('Set JWT_SECRET to at least 32 characters');
  const feed = createFeed(db, apiKey, request, now);
  const app = express();
  app.use(helmet());
  app.use(express.json({ limit: '16kb' }));
  const limit = rateLimit({
    windowMs: 15 * 60_000, limit: 20, skipSuccessfulRequests: true,
    message: { error: 'Too many failed attempts. Try again later' },
  });

  app.post('/register', limit, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const hash = await bcrypt.hash(password, 12);
    const user = db.prepare(`
      INSERT INTO users(email, password_hash) VALUES (?, ?)
      ON CONFLICT(email) DO NOTHING RETURNING id, email
    `).get(email, hash);
    if (!user) throw new ApiError(409, 'Email already registered');
    res.status(201).json(user);
  });

  app.post('/login', limit, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(email);
    if (!user || !await bcrypt.compare(password, user.password_hash)) {
      throw new ApiError(401, 'Invalid email or password');
    }
    const token = jwt.sign({}, secret, { subject: String(user.id), expiresIn: '1h' });
    res.json({ token });
  });

  app.use(['/news', '/preferences'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const token = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    let payload;
    try {
      payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
    } catch {
      throw new ApiError(401, 'Missing, invalid or expired token');
    }
    req.user = db.prepare('SELECT id, categories, country, language FROM users WHERE id = ?').get(payload.sub);
    if (!req.user) throw new ApiError(401, 'Unknown user');
    next();
  });

  app.get('/preferences', (req, res) => {
    const { categories, country, language } = req.user;
    res.json({ categories: JSON.parse(categories), country, language });
  });
  app.put('/preferences', (req, res) => {
    const { categories, country = req.user.country, language = req.user.language } =
      preferences.parse(req.body);
    db.prepare('UPDATE users SET categories = ?, country = ?, language = ? WHERE id = ?')
      .run(JSON.stringify(categories), country, language, req.user.id);
    res.json({ categories, country, language });
  });

  async function sendFeed(req, res, query) {
    const { categories, country, language } = req.user;
    const articles = await feed(JSON.parse(categories), { country, language }, query);
    res.json({ articles });
  }

  app.get('/news', (req, res) => sendFeed(req, res, search.parse(req.query).q));
  app.get('/news/search/:keyword', (req, res) => sendFeed(req, res, keyword.parse(req.params.keyword)));

  for (const kind of ['read', 'favorite']) {
    const listPath = kind === 'favorite' ? '/news/favorites' : '/news/read';
    app.get(listPath, (req, res) => {
      const rows = db.prepare(`
        SELECT data FROM marks JOIN articles ON articles.id = marks.article_id
        WHERE user_id = ? AND kind = ? ORDER BY marks.rowid DESC
      `).all(req.user.id, kind);
      res.json({ articles: rows.map(row => JSON.parse(row.data)) });
    });

    app.post('/news/:id/' + kind, (req, res) => {
      const { id } = req.params;
      if (!db.prepare('SELECT 1 FROM articles WHERE id = ?').get(id)) {
        throw new ApiError(404, 'Unknown article');
      }
      db.prepare('INSERT OR IGNORE INTO marks VALUES (?, ?, ?)').run(req.user.id, id, kind);
      res.sendStatus(204);
    });
    app.delete('/news/:id/' + kind, (req, res) => {
      db.prepare('DELETE FROM marks WHERE user_id = ? AND article_id = ? AND kind = ?')
        .run(req.user.id, req.params.id, kind);
      res.sendStatus(204);
    });
  }

  app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
  app.use((err, req, res, next) => {
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input', details: err.issues });
    }
    if (err instanceof ApiError) return res.status(err.status).json({ error: err.message });
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: 'Invalid request body' });
    }
    console.error(err.name, err.code);
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}
