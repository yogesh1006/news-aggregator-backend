import { DatabaseSync } from 'node:sqlite';

export function openDatabase(path) {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      categories TEXT NOT NULL DEFAULT '["general"]',
      language TEXT,
      country TEXT DEFAULT 'us'
    );
    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS marks (
      user_id INTEGER NOT NULL REFERENCES users(id),
      article_id TEXT NOT NULL REFERENCES articles(id),
      kind TEXT NOT NULL CHECK(kind IN ('read', 'favorite')),
      PRIMARY KEY(user_id, article_id, kind)
    );
  `);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'language'").get()) {
      db.exec(`
        ALTER TABLE users ADD COLUMN language TEXT;
        ALTER TABLE users ADD COLUMN country TEXT DEFAULT 'us';
        ALTER TABLE marks RENAME TO legacy_marks;
        CREATE TABLE marks (
          user_id INTEGER NOT NULL REFERENCES users(id),
          article_id TEXT NOT NULL REFERENCES articles(id),
          kind TEXT NOT NULL CHECK(kind IN ('read', 'favorite')),
          PRIMARY KEY(user_id, article_id, kind)
        );
        INSERT INTO marks
          SELECT m.user_id, m.article_id, m.kind
          FROM legacy_marks m
          JOIN users u ON u.id = m.user_id
          JOIN articles a ON a.id = m.article_id
          WHERE m.kind IN ('read', 'favorite')
          ORDER BY m.rowid;
        DROP TABLE legacy_marks;
      `);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  return db;
}
