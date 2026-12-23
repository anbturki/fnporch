# Settings

The server reads environment variables. An empty one counts as not set. It does not start with a value it cannot take, and names every one that is wrong.

`compose.yaml` takes the keys, the settings under "Who may call" but for `FUNCTIONS_JWKS_ALLOW_HTTP`, and the outbound ranges from `.env`. Add any other to its `environment` first: one that is only in `.env` does nothing.

## Required

| Variable | What it is |
|---|---|
| `FUNCTIONS_DATABASE_URL` | The server's own login: `postgres://user:password@host/database`. It takes `sslmode`, such as `?sslmode=verify-full` |
| `FUNCTIONS_ADMIN_KEY` | At least 32 characters. `openssl rand -hex 32` makes one. Whoever has it can run code on this server |
| `FUNCTIONS_ENCRYPTION_KEY` | 32 random bytes, as 64 hex characters or base64. It seals the secrets. **Keep a copy: without it they cannot be read again.** It cannot be changed yet: while a secret is stored, the server does not start with another key. To use a new one, delete the secrets first, restart with the new key, and set them again |

## Who may call

| Variable | Default | What it is |
|---|---|---|
| `FUNCTIONS_CALL_KEY` | none | At least 32 characters, not the admin key. Calls functions whose access is `key`, and does nothing else. Without it only the admin key does |
| `FUNCTIONS_JWT_SECRET` | none | At least 32 characters. Checks user tokens signed with HS256 |
| `FUNCTIONS_JWKS_URL` | none | The key set of your sign-in server. Checks user tokens signed with RS, PS, ES or EdDSA algorithms. This or the secret, not both |
| `FUNCTIONS_JWKS_ALLOW_HTTP` | `false` | `true` takes a key set over plain `http` from another machine |
| `FUNCTIONS_JWT_ISSUER` | none | The only `iss` a token may have |
| `FUNCTIONS_JWT_AUDIENCE` | none | An `aud` a token must have. Set it when your sign-in server serves other apps too |
| `FUNCTIONS_CORS_ORIGINS` | none | Websites whose pages may call `key` and `user` functions, split by commas, or `*`. A public function sets its own headers |

A user token needs `sub` and `exp`.

## Limits

| Variable | Default | Range | What it is |
|---|---|---|---|
| `FUNCTIONS_TIMEOUT_SECONDS` | `30` | 1 to 900 | For a whole answer, its last byte included, and for a scheduled run |
| `FUNCTIONS_MEMORY_MB` | `128` | 32 to 2048 | For each function's JavaScript. Its process takes about 50 MB more |
| `FUNCTIONS_MAX_CALLS` | `50` | 1 to 1000 | Calls one function answers at once |
| `FUNCTIONS_MAX_PROCESSES` | `10` | 1 to 200 | Functions that are running at once. Others start when they are called |
| `FUNCTIONS_SCHEDULE_WAIT_SECONDS` | `60` | 1 to 900 | How long a scheduled run waits when every process is at work, or its function answers `FUNCTIONS_MAX_CALLS` calls. Its own time starts after that. Give servers that share a database the same value |
| `FUNCTIONS_IDLE_SECONDS` | `300` | 1 to 86400 | After this long without a call, a function's process stops |
| `FUNCTIONS_REQUEST_MAX_MB` | `10` | 1 to 100 | A request's body |
| `FUNCTIONS_ANSWER_MAX_MB` | `50` | 1 to 1024 | An answer's body. A longer one is cut off |

Give the container enough memory: about (`FUNCTIONS_MAX_PROCESSES` + 1) × (`FUNCTIONS_MEMORY_MB` + 50 MB), and 150 MB for the server. The one more is the process that checks a deployment. The files in `FUNCTIONS_FOLDER` count too. `compose.yaml` allows 2.25 GB, which fits the defaults.

## Outbound calls

| Variable | Default | What it is |
|---|---|---|
| `FUNCTIONS_OUTBOUND_ALLOW` | none | Private address ranges that functions may reach, split by commas, such as `10.0.5.0/24`. Never loopback, and no wider than `/8`, or `/16` for IPv6 |
| `FUNCTIONS_OUTBOUND_DENY` | none | More ranges that no function may reach, such as your server's public address: `203.0.113.7/32` |

Cloud metadata addresses stay closed whatever you allow. A range that holds this server's own address, or the address of Postgres, opens their ports to every function. When an address is in both an allowed and a denied range, the narrower range decides.

## The rest

| Variable | Default | What it is |
|---|---|---|
| `FUNCTIONS_HTTP_PORT` | `3991` | The port the server listens on |
| `FUNCTIONS_RUN_DAYS` | `7` | Days that runs and their logs are kept, 1 to 365 |
| `FUNCTIONS_POOL_SIZE` | `10` | Database connections for each server |
| `FUNCTIONS_LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error`, `fatal` or `silent`. The server's own log never holds a key, a value, a path or what a function printed |
| `FUNCTIONS_WORKERD` | `workerd` | The workerd program. The image has it |
| `FUNCTIONS_FOLDER` | `/tmp` | Where a function's files are for the moment it takes to start. Keep it in memory (`tmpfs`), with 128 MB or more: they hold its secrets |

## Fixed

- 500 functions, 100 values for each, 5 MB of code, and 16 KB for a value.
- The last 10 versions of a function are kept.
- 1,000 log lines for a run, and 8 KB for a line.
