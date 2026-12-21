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
  async function fetchNews(path, filters, collection) {
    if (!key) throw new ApiError(503, 'Set NEWS_API_KEY in .env and restart the server');
    const url = new URL(path, 'https://newsapi.org');
    url.search = new URLSearchParams(filters);
    let data;
    try {
      const response = await request(url, {
        headers: { 'X-Api-Key': key },
        signal: AbortSignal.timeout(8000),
      });
      if (response.status === 429) throw new ApiError(503, 'News provider quota exhausted');
      if (!response.ok) throw new Error();
      data = await response.json();
      if (data?.status !== 'ok' || !Array.isArray(data[collection])) throw new Error();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error.name === 'TimeoutError') throw new ApiError(504, 'News provider timed out');
      throw new ApiError(502, 'News request failed. Check the provider and API key');
    }

    return data[collection];
  }

  async function download(category, { country, language }) {
    const filters = { category };
    if (country) filters.country = country;
    let headlineFilters = filters;
    if (language || (country && country !== 'us')) {
      if (language) filters.language = language;
      const sources = await fetchNews('/v2/top-headlines/sources', filters, 'sources');
      const ids = sources.map(source => source?.id).filter(id => typeof id === 'string' && id);
      if (!ids.length) return [];
      headlineFilters = { sources: ids.join(',') };
    }

    const items = await fetchNews('/v2/top-headlines', headlineFilters, 'articles');
    const articles = [];
    for (const item of items) {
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
  function getCategory(category, filters) {
    const cacheKey = JSON.stringify([category, filters.country, filters.language]);
    const entry = cache.get(cacheKey);
    if (entry && entry.expires > now()) return entry.articles;
    const articles = download(category, filters).catch(error => {
      cache.delete(cacheKey);
      throw error;
    });
    cache.set(cacheKey, { articles, expires: now() + 15 * 60_000 });
    return articles;
  }

  return async (categories, filters, query = '') => {
    const lists = await Promise.all(categories.map(category => getCategory(category, filters)));
    const unique = new Map(lists.flat().map(article => [article.id, article]));
    return [...unique.values()]
      .filter(a => `${a.title} ${a.description ?? ''}`.toLowerCase().includes(query.toLowerCase()))
      .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0));
  };
}
