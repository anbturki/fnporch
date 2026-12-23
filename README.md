# fnporch

Deploy small HTTP functions and scheduled functions to your own server, with one command.

- **One command**: `fnporch deploy hello.ts` bundles a TypeScript or JavaScript file with what it imports, checks that it starts, and puts it in place
- **HTTP and schedules**: call a function at `/f/<name>`, or let a cron expression run it. Schedules need nothing but this server
- **Three kinds of access**: your own key, a signed-in user's token, or anyone
- **Secrets and plain values** per function, secrets sealed at rest and removed from logs
- **Logs of recent runs**, and going back to an earlier version
- **Limits**: time, memory, calls at once, sizes, and no way to private or cloud metadata addresses unless you allow it
- **One container** beside your Postgres. Functions run on [workerd](https://github.com/cloudflare/workerd), with web standard APIs and much of Node.js

**Status: alpha.** Anything may change between versions.

> **Functions are for code you trust.** The limits here stop mistakes, not attackers. Do not run code from people you do not know. See [Isolation](#isolation).

This project is provided as is. There is no promised support, response time or roadmap.

## Quickstart

You need Docker with Compose, `curl` and Node.js 20.19 or later.

1. Get the code, make the local keys, and start Postgres and the server.

   ```sh
   git clone https://github.com/anbturki/fnporch.git && cd fnporch
   (umask 077; docker run --rm postgres:18-alpine sh -c 'for name in POSTGRES_PASSWORD FUNCTIONS_DB_PASSWORD FUNCTIONS_ADMIN_KEY FUNCTIONS_CALL_KEY FUNCTIONS_ENCRYPTION_KEY; do echo "$name=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d " \n")"; done' > .env)
   docker compose up -d --build --wait
   set -a; . ./.env; FUNCTIONS_URL=http://127.0.0.1:3991; set +a
   ```

2. Deploy the example, and call it.

   ```sh
   npx fnporch@next deploy examples/hello.ts
   curl "$FUNCTIONS_URL/f/hello?name=Sam" -H "authorization: Bearer $FUNCTIONS_CALL_KEY"
   ```

   ```json
   {"message":"Hello, Sam"}
   ```

3. Give it a value, and call it again.

   ```sh
   echo "Good morning" | npx fnporch@next set hello GREETING
   curl "$FUNCTIONS_URL/f/hello?name=Sam" -H "authorization: Bearer $FUNCTIONS_CALL_KEY"
   ```

4. Run it every minute too, and read what it printed.

   ```sh
   npx fnporch@next deploy examples/hello.ts --cron "* * * * *"
   npx fnporch@next run hello
   npx fnporch@next logs hello
   ```

`docker compose down --volumes` removes everything the quickstart made.

## A function

```ts
import type { FunctionModule } from "fnporch";

export default {
  async fetch(request, env, ctx) {
    return Response.json({ path: new URL(request.url).pathname });
  },

  async scheduled({ cron, scheduledTime }, env, ctx) {
    console.log("due at", new Date(scheduledTime).toISOString());
  },
} satisfies FunctionModule;
```

Export one handler or both. A function as the default export answers calls.

- The path has no `/f/<name>` in front: `/f/hello/a/b` is `/a/b` to the function.
- `env` holds the function's values, all of them text.
- `console.log` and errors go to the run's log.
- `ctx.waitUntil(promise)` keeps work going after the answer. Nobody waits for it, and it ends when the process does.
- There is no disk. What a function keeps in memory is gone whenever its process stops.
- There are no WebSockets.

## Who may call a function

| Access | Who | What the function gets |
|---|---|---|
| `key` (at first) | Whoever has `FUNCTIONS_CALL_KEY` or the admin key | The request without that key |
| `user` | Whoever has a valid user token (JWT), checked with `FUNCTIONS_JWT_SECRET` or `FUNCTIONS_JWKS_URL` | The token, and its `sub` in `x-fnporch-user`. A `sub` that is not plain ASCII text is refused |
| `public` | Anyone | The request as it came. Webhooks go here: check their signature in the function |

```sh
npx fnporch@next deploy hello.ts --access public
```

A caller's own `x-fnporch-` headers are dropped, so a function can rely on them.

## Schedules

```sh
npx fnporch@next deploy report.ts --cron "0 9 * * 1-5" --time-zone Asia/Dubai
```

- Five fields, down to the minute, in the time zone you name, or UTC.
- **Each time is run at most once**, with any number of servers. The run is written down before it starts, so a server that dies in the middle leaves a run marked `lost`, and does not repeat it.
- After an outage, the times that were missed become one late run. Its `scheduledTime` is the first time that was missed, not the last one and not now.
- When every process of the server that took the run is at work, or its function has as many calls as it may, the run waits up to 60 seconds (`FUNCTIONS_SCHEDULE_WAIT_SECONDS`), then runs the version that is deployed by then. If no place comes free, the run is marked `stopped`, its log says why, and the server logs a warning with how many that makes since it started. That time is not tried again.
- A run that is still going does not hold back the next one.
- There are no retries. When work must continue after a crash, start a workflow in [durarun](https://github.com/anbturki/durarun), or whatever you use, from the function.

## Isolation

Each function has its own workerd process. This is what was built, and what each part is for:

| What | Default | When it is reached |
|---|---|---|
| Time for a whole answer | 30 s | The call ends with `504`. A function that holds its thread loses its process |
| Memory | 128 MB | The run ends with `500` and the function starts afresh |
| Calls at once, per function | 50 | `429` |
| Function processes | 10 | The one idle the longest stops. `503` when all are at work. A scheduled run waits |
| Request, answer | 10 MB, 50 MB | `413`, and an answer cut off |
| Outbound addresses | Public ones only | `fetch` and sockets fail for private, loopback, link-local and cloud metadata addresses, whatever name or redirect led there |

What it is not:

- **It is not a sandbox for hostile code.** workerd's own authors say that it is [not a hardened sandbox](https://github.com/cloudflare/workerd#readme). Function processes run as the same system user as the server, in the same container. Whoever breaks out of workerd can read the server's admin key, encryption key and database login.
- **CPU is shared.** Between its calls a function may keep one core busy until its process stops. `cpus` in `compose.yaml` bounds them all together.
- **Outbound calls are not counted or limited**, and your server's own public address is a public address. Add it, and any other you want closed, to `FUNCTIONS_OUTBOUND_DENY`.
- **All functions share one web address.** A page one function serves can read the cookies and the browser storage of another's. Do not keep sign-in cookies here.
- A process that is stopped by force loses the log lines of the run it was in, and a run that is ended for memory has none.

Whoever holds the admin key can run code on this server. Guard it like a login to the machine.

## Secrets

- `set` reads the value from standard input, so it stays out of your shell's history. It is a secret unless you add `--plain`.
- A secret is sealed with `FUNCTIONS_ENCRYPTION_KEY` before it reaches Postgres, bound to its function and name, and the API never gives it back. **Without that key the secrets are lost.** Keep a copy away from the database's backups.
- While a secret is stored, the server does not start with any other key. To change the key, delete the secrets first, restart, and set them again.
- Your functions' code is stored as it is. Keep secrets out of it.
- Logs show `[redacted]` in place of a secret of 4 characters or more, as it was written, and as JSON or a URL writes it. A secret the code changes in another way, such as to base64, is not found.
- A changed value starts the function afresh at its next call.

To keep all your secrets in one place, let a script copy them here from there, for example with [askseal](https://github.com/anbturki/askseal).

## Client

The command and a small TypeScript client are one package: `npm install --save-dev fnporch@next`.

```ts
import { createFunctionsAdmin } from "fnporch";

const functions = createFunctionsAdmin({
  url: "https://functions.example.com",
  key: process.env.FUNCTIONS_ADMIN_KEY ?? "",
});

await functions.deploy("hello", {
  code: `export default () => new Response("Hello")`,
});
const { data } = await functions.runs({ function: "hello", outcome: "error" });
```

It holds the admin key, so use it in scripts and on servers only. To call a function you need no client: use `fetch`.

## Running it

- The server is the image `ghcr.io/anbturki/fnporch:next`, for amd64 and arm64. Keep the limits that `compose.yaml` sets: a read-only disk, no capabilities, and bounds on memory, processes and CPU.
- It needs PostgreSQL 14 or later, and a login that may create a schema. It keeps everything in the schema `functions`, and sets that up at each start. Give it a database of its own, and a login that is not a superuser.
- Put TLS in front of the server. It speaks plain HTTP itself. The client refuses an address that is not https, but for this machine; `FUNCTIONS_ALLOW_HTTP=true` allows one.
- Keep `/v1/` closed to the internet: let your proxy pass on `/f/` alone, and reach `/v1/` from your own network. Whoever gets in there with the admin key runs code on this server.
- Give it a host name of its own, such as `functions.example.com`, away from the site your users sign in to.
- There is no rate limit. Set one in your proxy before you open a public function to the internet.
- Several servers can share one database. Limits count per server.
- `/healthz` answers when the process is up, `/readyz` when Postgres answers.
- When it is told to stop, it takes no more calls and gives the ones that are running 8 seconds, whatever `FUNCTIONS_TIMEOUT_SECONDS` allows. Then it ends them.
- Runs are written just after they end. A server that is killed loses the last moment of them.

## When to use something else

- [Supabase Edge Runtime](https://github.com/supabase/edge-runtime) (MIT) runs Deno functions, each call in a worker with limits of its own. You bring the deploying, the keys and the schedules. Its authors call it beta.
- [OpenFaaS](https://github.com/openfaas/faas) runs any container as a function. Its community edition is not licensed for commercial use beyond a trial.
- [Knative](https://github.com/knative/serving) (Apache-2.0) and [Nuclio](https://github.com/nuclio/nuclio) (Apache-2.0) run containers as functions, for teams who run Kubernetes. Containers are also a stronger wall between functions.
- [Windmill](https://github.com/windmill-labs/windmill) (AGPL-3.0, with a commercial edition) is a complete platform: scripts in many languages, workflows and an editor in the browser.
- A hosted service, such as Cloudflare Workers, when you do not want to run a server, or when the code is not yours.

This one fits when you have one server and Postgres, write TypeScript, and want a few webhooks, small endpoints and nightly jobs without building an image for each.

## More

- [Settings](docs/settings.md)
- [HTTP API](docs/http-api.md)
- [Security](SECURITY.md) and [contributing](CONTRIBUTING.md)

## Development

You need [Bun](https://bun.com), Node.js 20.19 or later, and Docker.

```sh
bun install --ignore-scripts
bun run typecheck
bun run lint
bun run test      # builds the image, and starts and removes its own containers on ports 3996 to 3999
bun run build     # builds the client into client/dist
bun run licenses  # writes THIRD_PARTY_LICENSES again, after a dependency changed
```

fnporch is part of Duraton, a family of open source backend modules.

## License

[Apache-2.0](LICENSE). The image holds other people's work: see [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES).
