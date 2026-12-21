# Personalized News API

A local Node.js and Express API for personalized headlines from [NewsAPI](https://newsapi.org/docs/endpoints/top-headlines). Each reader chooses categories and keeps private read and favorite lists. SQLite stores accounts, preferences, article metadata and lists in `news.sqlite` across restarts.

## 1. Set up the project

Use Node.js 24 or newer with npm. Run these commands from the project folder. The second command creates a local configuration with a random JWT signing secret if one does not exist.

```sh
npm ci
node -e "const fs = require('node:fs'); if (!fs.existsSync('.env')) fs.writeFileSync('.env', fs.readFileSync('.env.example','utf8').replace('JWT_SECRET=', 'JWT_SECRET='+require('node:crypto').randomBytes(32).toString('hex')), {mode:0o600})"
npm run test
```

Tests use temporary localhost ports, in-memory SQLite and simulated NewsAPI responses. They work without a key.

## 2. Get a NewsAPI key

1. Open [NewsAPI registration](https://newsapi.org/register).
2. Enter your first name, an email you can verify and a password. Select the account type that applies to you.
3. Review the terms, agree if you accept them and submit. Complete email verification if prompted.
4. Sign in and copy your API key from the [account page](https://newsapi.org/account).
5. Open `.env` in the project folder. Paste the key after `NEWS_API_KEY=` and save. Leave the generated `JWT_SECRET` in place.
6. Run `npm start`. Restart it after editing the file. The default address is `http://127.0.0.1:3000`.

Keep both secrets private. Git ignores `.env` and the SQLite files. The server sends the provider key in the X-Api-Key header. Only the live feed requires this key. Set `HOST=0.0.0.0` to listen on all interfaces in a container.

## 3. Try a reader session

Keep the server running and open another terminal. Register once, then log in for a one-hour bearer token. Use a unique test password. The login command saves the token in a shell variable.

```sh
base=http://127.0.0.1:3000
credentials='{"email":"reader@example.com","password":"local-demo-8742"}'
curl -sS "$base/register" --json "$credentials"
token=$(curl -fsS "$base/login" --json "$credentials" | node -p "JSON.parse(require('node:fs').readFileSync(0,'utf8')).token")
auth="Authorization: Bearer $token"

curl -sS "$base/preferences" -H "$auth"
curl -sS -X PUT "$base/preferences" -H "$auth" --json '{"categories":["science","technology"]}'
curl -sS "$base/news" -H "$auth"
curl -sS "$base/news?q=space" -H "$auth"
```

Copy an article's `id` from the feed into the next command.

```sh
id='paste-article-id-here'
curl -i -X POST "$base/news/$id/favorite" -H "$auth"
curl -sS "$base/news/favorites" -H "$auth"
curl -i -X DELETE "$base/news/$id/favorite" -H "$auth"
```

## API reference

Send JSON bodies. All routes except registration and login require the bearer token.

| Method | Path | Result |
| --- | --- | --- |
| POST | `/register` | 201 with id and email. Passwords must have at least 8 characters and fit in 72 bytes. Stored with bcrypt. |
| POST | `/login` | 200 with a signed JWT in `token` |
| GET / PUT | `/preferences` | Read or replace the categories array, initially `["general"]` |
| GET | `/news` | Newest first, deduplicated by URL. Optional `q` searches feed titles and descriptions. |
| GET | `/news/search/:keyword` | Search your personalized feed by title or description. |
| GET | `/news/read`, `/news/favorites` | Articles marked by this reader |
| POST / DELETE | `/news/:id/read`, `/news/:id/favorite` | Add or remove a mark. Repeating the operation is safe. Success returns 204 with no body. |

Choose one to seven categories from business, entertainment, general, health, science, sports and technology. Preferences also accept optional `country` and `language` codes, which default to `us` and no language restriction. Use `null` to clear either filter. Omitted filters retain their saved values. A language or non-US country filter looks up matching [NewsAPI sources](https://newsapi.org/docs/endpoints/sources) before fetching their headlines. A filter combination with no matching sources returns an empty list. Readers share a 15-minute in-memory cache per category, country and language. Restarting clears the cache. Saved lists remain available offline. Article metadata is retained locally without automatic pruning.

Errors include an `error` message. Check input for 400, log in again for 401, check the route or article ID for 404, and use a different email for 409. Repeated failed authentication attempts return 429. For 502 check the key and provider, for 503 check configuration or quota, and for 504 retry after a timeout.
