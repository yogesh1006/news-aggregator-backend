import { createApp } from './app.js';
import { openDatabase } from './database.js';

const port = Number(process.env.PORT || 3000);
const app = createApp({
  db: openDatabase('news.sqlite'),
  secret: process.env.JWT_SECRET,
  apiKey: process.env.NEWS_API_KEY?.trim(),
});
app.listen(port, '127.0.0.1', error => {
  if (error) throw error;
  console.log(`Listening at http://127.0.0.1:${port}`);
});
