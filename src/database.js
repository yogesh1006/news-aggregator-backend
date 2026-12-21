import { DatabaseSync } from 'node:sqlite';

export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      categories TEXT NOT NULL DEFAULT '["general"]'
    );
    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS marks (
      user_id INTEGER REFERENCES users(id),
      article_id TEXT REFERENCES articles(id),
      kind TEXT CHECK(kind IN ('read', 'favorite')),
      PRIMARY KEY(user_id, article_id, kind)
    );
  `);
  return db;
}
