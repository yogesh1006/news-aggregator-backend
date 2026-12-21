import { createHash } from 'node:crypto';
import { z } from 'zod';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const headline = z.object({
  url: z.httpUrl(),
  title: z.string().min(1),
  source: z.object({ name: z.string() }).nullish(),
  publishedAt: z.iso.datetime({ offset: true }).nullish(),
  description: z.string().nullish(),
  urlToImage: z.httpUrl().nullish().catch(null),
});

export function createFeed(db, key, request = fetch, now = Date.now) {
  const cache = new Map();
  const save = db.prepare('INSERT INTO articles(id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data');
  async function download(category) {
    if (!key) throw new ApiError(503, 'Set NEWS_API_KEY in .env and restart the server');
    const url = new URL('https://newsapi.org/v2/top-headlines');
    url.search = new URLSearchParams({ country: 'us', category });
    let data;
    try {
      const response = await request(url, {
        headers: { 'X-Api-Key': key },
        signal: AbortSignal.timeout(8000),
      });
      if (response.status === 429) throw new ApiError(503, 'News provider quota exhausted');
      if (!response.ok) throw new Error();
      data = await response.json();
      if (data?.status !== 'ok' || !Array.isArray(data.articles)) throw new Error();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error.name === 'TimeoutError') throw new ApiError(504, 'News provider timed out');
      throw new ApiError(502, 'News request failed. Check the provider and API key');
    }

    const articles = [];
    for (const item of data.articles) {
      const parsed = headline.safeParse(item);
      if (!parsed.success || parsed.data.title === '[Removed]') continue;
      const id = createHash('sha256').update(parsed.data.url).digest('hex');
      const article = { id, ...parsed.data };
      save.run(id, JSON.stringify(article));
      articles.push(article);
    }
    return articles;
  }

  // Share the pending request too, so concurrent readers use one quota unit.
  function getCategory(category) {
    const entry = cache.get(category);
    if (entry && entry.expires > now()) return entry.articles;
    const articles = download(category).catch(error => {
      cache.delete(category);
      throw error;
    });
    cache.set(category, { articles, expires: now() + 15 * 60_000 });
    return articles;
  }

  return async (categories, query = '') => {
    const lists = await Promise.all(categories.map(getCategory));
    const unique = new Map(lists.flat().map(article => [article.id, article]));
    return [...unique.values()]
      .filter(a => `${a.title} ${a.description ?? ''}`.toLowerCase().includes(query.toLowerCase()))
      .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0));
  };
}
