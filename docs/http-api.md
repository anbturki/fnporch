# HTTP API

Bodies and answers are JSON. A refusal is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem. Its `code` is stable, `pointer` names the field at fault, and `reason` is what the runtime said about code that did not start. Every answer has an `x-request-id`, which the server's log has too.

## Call a function

Any method, at `/f/<name>` and every path under it. What to send depends on [its access](../README.md#who-may-call-a-function): `Authorization: Bearer <key or token>`, or nothing.

The answer is the function's own. When it is the server that refuses, the body is a problem, but for a request more than twice the size limit, which gets an empty `413`:

| Status | `code` | Why |
|---|---|---|
| 401 | `unauthorized` | The key or token is missing, wrong or expired |
| 403 | `origin_not_allowed` | A browser asked for a website that is not in `FUNCTIONS_CORS_ORIGINS` |
| 404 | `function_not_found`, `no_fetch_handler` | There is no such function, or it only runs on a schedule |
| 409 | `not_deployed` | It has values but no code yet |
| 413 | `body_too_large` | The request is too large |
| 429 | `too_many_calls` | It is answering as many calls as it may |
| 502 | `function_stopped` | Its process did not start, or ended first. The run's log says why it did not start |
| 503 | `server_busy`, `unavailable` | Every process is at work, or the database or the key set does not answer |
| 504 | `function_timeout` | It took too long |

`x-request-id` is the run's id: `GET /v1/runs/{id}` shows what it printed.

## Manage

All of these need the admin key: `Authorization: Bearer <admin key>`.

| Call | What it does |
|---|---|
| `GET /v1/functions` | Lists functions |
| `GET /v1/functions/{name}` | One, with its versions and the names of its values |
| `PUT /v1/functions/{name}` | Deploys code. It is started once first: code that does not start is refused, and the version before stays |
| `PATCH /v1/functions/{name}` | Changes `access` or `schedule` |
| `POST /v1/functions/{name}/rollback` | Goes back to a version: `{"version": 3}` |
| `DELETE /v1/functions/{name}` | Deletes it with its versions, values, runs and logs. What a run that is still going prints is deleted within two hours |
| `PUT /v1/functions/{name}/values/{value}` | Sets a value: `{"value": "...", "isSecret": true}`. A secret when `isSecret` is left out |
| `DELETE /v1/functions/{name}/values/{value}` | Deletes a value |
| `POST /v1/functions/{name}/runs` | Runs the scheduled handler now. The answer is `202` with the run's `id` |
| `GET /v1/runs?function=&outcome=&limit=&cursor=` | Runs, newest first. `limit` is up to 200. Only `"nextCursor": null` ends the list |
| `GET /v1/runs/{id}` | One run, with its log lines |

To deploy:

```json
{
  "code": "export default { fetch() { return new Response('Hello'); }, scheduled() {} }",
  "access": "public",
  "schedule": { "cron": "0 9 * * 1-5", "timeZone": "Asia/Dubai" }
}
```

`code` is one JavaScript module with everything it needs inside; it may import `node:` and `cloudflare:` modules. `access` and `schedule` stay as they are when left out. `"schedule": null` removes it.

A function's name has lower-case letters, digits and hyphens, up to 63. A value's name has letters, digits and `_`, does not start with a digit or `__`, and has up to 128.

## Runs

`trigger` is `http`, `schedule` or `manual`. `outcome` is one of:

| Outcome | What happened |
|---|---|
| `running` | A scheduled or manual run that has not ended |
| `ok` | It ended |
| `error` | It threw, or answered with a status of 500 or more |
| `timeout` | It took too long |
| `stopped` | Its process did not start, or ended first, or a scheduled run found no free place in time |
| `canceled` | The caller left, or the answer was cut off |
| `lost` | The server went away during it |

A run is there a moment after its answer, with its path but without its query, headers or bodies.

## Health

`GET /healthz` answers when the process is up, `GET /readyz` when Postgres answers.
