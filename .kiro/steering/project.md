# Cube-Link — Project Steering

## Overview

Cube-Link is a Python/Flask URL shortening web app. URLs are encrypted at rest using PBKDF2+Fernet, stored in a Turso (libSQL) database, and served via Gunicorn inside a minimal scratch-based Docker image. The live instance runs at [cubel.ink](https://cubel.ink).

## Stack

- **Runtime**: Python 3.15 (built from source in Docker)
- **Web framework**: Flask 3.x, served via Gunicorn
- **Database**: Turso (libSQL) via `pyturso` — remote-synced local replica at `/tmp/urls.db`
- **Encryption**: `cryptography` library — PBKDF2HMAC (SHA-256, 120,000 iterations) + Fernet
- **Captcha**: Cloudflare Turnstile
- **Static assets / CDN**: Cloudflare R2
- **Container**: Multi-stage Docker build (Alpine build → scratch runtime), non-root user `1001:1001`

## Key Files

| File | Purpose |
| ---- | ------- |
| `app/app.py` | Flask application, routes, CSP/security headers |
| `app/url_mgmt.py` | URL validation, encryption/decryption, Turnstile verification |
| `app/turso_mgmt.py` | All database operations (get, insert, increment, stats) |
| `app/gunicorn_cfg.py` | Gunicorn standalone launcher (`0.0.0.0:8080`, workers = CPU×2+1) |
| `app/healthcheck/healthcheck.py` | Docker HEALTHCHECK — GET `http://localhost:8080`, exit 0/1 |
| `app/templates/` | Jinja2 HTML templates (index, link, redirect, report, stats, 404, 500) |
| `app/static/` | JS and image assets (served via R2 CDN in production) |
| `scripts/git-hooks/pre-commit` | Local pre-commit hook: SRI check, Super Linter and Semgrep (installed at `.git/hooks/pre-commit`) |
| `requirements.txt` | Pinned Python dependencies |
| `Dockerfile` | Two-stage build: Alpine → scratch |
| `docker-compose.yaml` | Local dev compose (port 80→8080, tmpfs at /tmp) |

## Routes

| Route | Purpose |
| ----- | ------- |
| `/` | Index page; submit a URL to create a short link |
| `/<arg>` | Destination preview page (host only), auto-forwards after 5 seconds and counts the click |
| `/<arg>/stats` | Click count and last click time for a short link |
| `/<arg>/report` | Report page: the short link, its target link (plain text) and an optional contact email button |

## Environment Variables

Stored in `app/.env` (never commit real secrets). Required at runtime:

| Variable | Description |
| -------- | ----------- |
| `ENDPOINT` | Turso database URL (`libsql://...`) |
| `TOKEN` | Turso auth JWT |
| `CF_SECRET` | Cloudflare Turnstile secret key |
| `TLD` | App domain (e.g. `localhost` or `cubel.ink`) |
| `CDN` | Cloudflare R2 public bucket URL |
| `CONTACT_EMAIL` | Optional. Address for the report page's email button (hidden when unset) |

## Database Schema

```sql
CREATE TABLE urls (
  HASHSUM  NUMERIC PRIMARY KEY NOT NULL,
  URL      BLOB    NOT NULL,
  SALT     BLOB    NOT NULL,
  CLICKS   INTEGER NOT NULL DEFAULT 0,
  LASTCLICK TEXT   NOT NULL DEFAULT 'YYYY-MM-DDTHH:MM:SS.ffffff'
);
```

- `HASHSUM` is SHA-256 of the short path (the key used for all lookups)
- `URL` is Fernet-encrypted ciphertext; `SALT` is the 16-byte random salt used to derive the key

## Local Development

### Build and run

```bash
docker compose up -d --build
```

App available at <http://localhost>. Rebuild after any code change.

### Shut down

```bash
docker compose down
```

## Static Assets and SRI Hashes

There are no helper scripts. Run the commands below directly. Any change to a file in `app/static/` must be committed together with its regenerated SRI hash and updated `?v=` cache-buster in every referencing template. The `?v=` value is the first 10 base64 characters of the hash with `+` replaced by `-` and `/` by `_`.

The agent runs this whole sequence itself whenever it changes a file in `app/static/`, before handing back to the user. It never writes to the production bucket.

`R2_ENDPOINT`, `R2_BUCKET` (dev bucket `linkshort-dev-assets`) and `CDN` are read from `app/.env` (gitignored). Never print secrets.

### 1. Update templates

Set `F` to each changed file, then run:

```bash
F=style.css
H=$(openssl dgst -sha384 -binary app/static/$F | openssl base64 -A)
V=$(printf %s "${H:0:10}" | tr '+/' '-_')
F=$F H=$H V=$V perl -0pi -e 's|(/\Q$ENV{F}\E\?v=)[^"]*("[^>]*?integrity="sha384-)[^"]*|$1$ENV{V}$2$ENV{H}|g' app/templates/*.html
```

This rewrites the whole `?v=` and `integrity` values, so it is safe to re-run. A new file needs its `<link>` or `<script>` tag added to the templates first.

### 2. Check templates against app/static

```bash
declare -A H; for f in app/static/*; do H[$(basename "$f")]=$(openssl dgst -sha384 -binary "$f" | openssl base64 -A); done
for t in app/templates/*.html; do for n in "${!H[@]}"; do
  grep -q "/$n?v=" "$t" && ! grep -q "sha384-${H[$n]}" "$t" && echo "MISMATCH $t $n"
done; done; echo check-done
```

No `MISMATCH` lines means every template matches. Each `sha384-` value must be 71 characters.

### 3. Upload to the dev R2 bucket

The host `aws` CLI may be broken, so use Docker with `~/.aws` mounted (use `sync` instead of `cp` when several files changed):

```bash
set -a; . app/.env; set +a
docker run --rm -v ~/.aws:/root/.aws -v "$PWD/app/static:/data" amazon/aws-cli \
  s3 cp /data/$F s3://$R2_BUCKET/$F --endpoint-url $R2_ENDPOINT
```

### 4. Verify the CDN serves the new bytes

```bash
for f in app/static/*; do n=$(basename "$f")
  l=$(openssl dgst -sha384 -binary "$f" | openssl base64 -A)
  c=$(curl -fsSL "https://$CDN/$n?cb=$(date +%s)" | openssl dgst -sha384 -binary | openssl base64 -A)
  [ "$l" = "$c" ] || echo "STALE $n"
done; echo verify-done
```

No `STALE` lines means the CDN matches. If one appears, re-upload that file and re-check once.

### 5. Finish

Rebuild the container (`docker compose up -d --build`). For production releases, also purge the Cloudflare cache for the changed files; CI (`r2-upload.yml`) uploads to the production bucket on push.

## Security Conventions

- All user input is sanitised with before use
- URLs must start with `https://` and contain no whitespace
- Custom short extensions are alphanumeric only, 1–30 chars
- URL reputation is checked against two external blocklists on every submission
- Security headers follow the OWASP cheat sheet (CSP, HSTS, X-Frame-Options, etc.) — set in `add_security_headers()` in `app.py`
- The preview page shows the destination host only (`destination_host()`); the report page shows the full target as plain text, never as a clickable link
- Container runs as non-root (`USER 1001:1001`) on a scratch base image
- Dependencies are pinned to exact versions in `requirements.txt`

## Coding Conventions

- Module-level docstrings on every file
- All functions have docstrings
- Exceptions are caught and logged with `logging.error()`; functions return `False` or `None` on failure rather than raising
- Use `http.HTTPStatus` constants instead of raw integer status codes
- New database operations go in `turso_mgmt.py`; URL logic goes in `url_mgmt.py`; routing stays in `app.py`

## Linting

Before committing, run the Super Linter task to validate code style and formatting locally. Run the SRI template check above before committing so browsers never see an SRI mismatch.

The pre-commit hook (`scripts/git-hooks/pre-commit`, installed at `.git/hooks/pre-commit`) runs the SRI check, Super Linter and Semgrep on every commit, using the same configuration as the CI workflows. Escape hatch: `git commit --no-verify`.

In the IDE: open the Command Palette, select **Tasks: Run Task**, then choose **Super Linter**.

This runs the following validators inside Docker against the full codebase:

- Python: `black`, `isort`
- CSS, HTML, Markdown, YAML, JavaScript (Prettier)
- Dockerfile: `hadolint`
- GitHub Actions
- Secret scanning: `gitleaks`

The task requires Docker to be running. Output appears in a new terminal panel. Fix any reported issues before committing.

## Commit Format

All commits must follow the [Conventional Commits](https://www.conventionalcommits.org/) format. This is enforced by CI on every PR to `main`.

Format:

```text
<type>(<optional scope>): <description>
```

Allowed types: `feat`, `fix`, `chore`, `docs`, `refactor`, `build`, `ci`, `style`, `perf`, `test`

Examples:

```text
feat: add custom URL extension support
fix: handle null response from turso on get_link
chore: pin cryptography to 47.0.0
docs: update SRI hash regeneration instructions
refactor: extract turnstile validation into url_mgmt
ci: add super-linter workflow
```

## CI/CD

Pipeline runners via GitHub Actions:

- `lint.yml` — linting
- `security.yml` — security scans
- `semver.yml` — semantic versioning
- `r2-upload.yml` — static asset upload to R2
- `conventional-commits.yml` — commit message enforcement (conventional commits required on all PRs to `main`)
