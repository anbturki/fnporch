import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from "jose";
import { type ErrorCode, FnporchError } from "../../client/src/index";
import {
  ADMIN_KEY,
  CALL_KEY,
  JWT_SECRET,
  networkRange,
  serverAt,
  superuser,
} from "./servers";

const COMMAND = `${import.meta.dir}/../../client/dist/command.js`;
const ISSUER = "https://issuer.example";
const SECRET = "sk-plain 'secret@4b1d";
const MB = 1_048_576;
const PLAIN = { access: "public" } as const;

const { publicKey, privateKey } = await generateKeyPair("ES256");
const keySet = Bun.serve({
  port: 0,
  hostname: "0.0.0.0",
  fetch: async () =>
    Response.json({ keys: [{ ...(await exportJWK(publicKey)), kid: "one" }] }),
});

const main = serverAt(3998, {
  JWT_SECRET,
  JWT_ISSUER: ISSUER,
  TIMEOUT_SECONDS: "2",
  MEMORY_MB: "64",
  MAX_CALLS: "4",
  REQUEST_MAX_MB: "1",
  ANSWER_MAX_MB: "20",
});
/** The same database, another server: with a key set, and a private range it may reach. */
const second = serverAt(3997, {
  JWKS_URL: `http://host.docker.internal:${keySet.port}/keys`,
  JWKS_ALLOW_HTTP: "true",
  OUTBOUND_ALLOW: await networkRange(),
});

/** Room for one process, and little patience. */
const crowded = serverAt(3996, {
  MAX_PROCESSES: "1",
  SCHEDULE_WAIT_SECONDS: "6",
});

/**
 * Better matches for what the server calls, as another login of the same
 * database could plant, with the database's own search path preferring them.
 * A sequence keeps its count when a transaction rolls back.
 */
const PLANTED = `
  create sequence public.hijacked;
  grant all on sequence public.hijacked to public;
  create function public.hashtext(text) returns int language sql as
    $$ select nextval('public.hijacked')::int $$;
  create function public.now() returns timestamptz language sql as
    $$ select nextval('public.hijacked'); select clock_timestamp() $$;
  create function public.pg_advisory_xact_lock(int) returns bigint language sql as
    $$ select nextval('public.hijacked') $$;
  create function public.text_is(text, text) returns boolean language sql as
    $$ select nextval('public.hijacked') > 0 $$;
  create function public.name_is(name, name) returns boolean language sql as
    $$ select nextval('public.hijacked') > 0 $$;
  create function public.uuid_is(uuid, uuid) returns boolean language sql as
    $$ select nextval('public.hijacked') > 0 $$;
  create operator public.= (leftarg = text, rightarg = text, function = public.text_is);
  create operator public.<> (leftarg = text, rightarg = text, function = public.text_is);
  create operator public.= (leftarg = name, rightarg = name, function = public.name_is);
  create operator public.<> (leftarg = name, rightarg = name, function = public.name_is);
  create operator public.= (leftarg = uuid, rightarg = uuid, function = public.uuid_is);
  alter database functions set search_path = public, pg_catalog;
  alter role functions set search_path = public, pg_catalog;
`;

const answering = (body: string) =>
  `export default { async fetch(request, env, ctx) { ${body} } }`;

async function codeOf(work: Promise<unknown>): Promise<ErrorCode | null> {
  const error = await work.then(
    () => null,
    (failure: unknown) => failure,
  );
  if (!(error instanceof FnporchError)) throw new Error("not refused");
  return error.code;
}

async function refusalOf(response: Response) {
  const { code } = (await response.json()) as { code: ErrorCode };
  return `${response.status} ${code}`;
}

async function eventually<Found>(
  find: () => Promise<Found | null | undefined | false>,
): Promise<Found> {
  for (let tries = 0; tries < 100; tries += 1) {
    const found = await find();
    if (found) return found;
    await Bun.sleep(100);
  }
  throw new Error("it did not happen in 10 seconds");
}

let folder = "";
async function command(args: readonly string[], input = "") {
  const child = Bun.spawn(["node", COMMAND, ...args], {
    env: {
      PATH: process.env.PATH,
      FUNCTIONS_URL: main.url,
      FUNCTIONS_ADMIN_KEY: ADMIN_KEY,
    },
    stdin: Buffer.from(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exit: await child.exited, out, err };
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "fnporch-test-"));
  await superuser.connect();
  await superuser.query(PLANTED);
  await main.start();
  await main.stop();
  await Promise.all([main.start(), second.start()]);
}, 90_000);

afterAll(async () => {
  await Promise.all([main.stop(), second.stop(), crowded.stop()]);
  await superuser.end();
  await keySet.stop(true);
  await rm(folder, { recursive: true });
}, 30_000);

test("a function is deployed, called, given a secret, logged and rolled back", async () => {
  await Bun.write(
    join(folder, "words.ts"),
    `export const greet = (name: string): string => \`Hello, \${name}\`;`,
  );
  const file = join(folder, "hello.ts");
  await Bun.write(
    file,
    `import { greet } from "./words";
     export default {
       async fetch(request: Request, env: Record<string, string>) {
         console.log("token is", env.TOKEN);
         console.log(String(new URL("https://api.example/?key=" + env.TOKEN)), String(new URLSearchParams({ key: env.TOKEN ?? "" })));
         const { pathname, search } = new URL(request.url);
         const body = await request.text();
         return Response.json({ said: greet(body), pathname, search, hasToken: env.TOKEN === ${JSON.stringify(SECRET)} });
       },
     };`,
  );
  const deployed = await command(["deploy", file]);
  expect(deployed).toMatchObject({ exit: 0, err: "" });
  expect(deployed.out).toContain(`${main.url}/f/hello`);
  expect(await command(["set", "hello", "TOKEN"], `${SECRET}\n`)).toMatchObject(
    { exit: 0 },
  );

  const answer = await main.call("hello/a%2Fb/c?d=1", {
    method: "POST",
    body: "Ali",
  });
  expect(await answer.json()).toEqual({
    said: "Hello, Ali",
    pathname: "/a%2Fb/c",
    search: "?d=1",
    hasToken: true,
  });

  const id = answer.headers.get("x-request-id") ?? "";
  const run = await eventually(async () => {
    const found = await main.admin.getRun(id).catch(() => null);
    return found?.lines.length ? found : null;
  });
  expect(run).toMatchObject({ outcome: "ok", status: 200, version: 1 });
  expect(run.lines[0]?.text).toBe("token is [redacted]");
  expect(run.lines[1]?.text).toBe(
    "https://api.example/?key=[redacted] key=[redacted]",
  );
  expect(JSON.stringify(await main.admin.get("hello"))).not.toContain(SECRET);
  const { rows } = await superuser.query(
    "select v::text as row from functions.function_values v",
  );
  expect(JSON.stringify(rows)).not.toContain(
    Buffer.from(SECRET).toString("hex"),
  );

  const broken = await command([
    "deploy",
    "--name",
    "hello",
    file.replace("hello", "broken"),
  ]);
  expect(broken.exit).toBe(1);
  await Bun.write(file, `throw new Error("not today");`);
  const refused = await command(["deploy", file]);
  expect(refused.exit).toBe(1);
  expect(refused.err).toContain("not today");
  expect((await main.call("hello")).status).toBe(200);

  await main.admin.deploy("hello", {
    code: answering(`return new Response("two");`),
  });
  expect(await (await main.call("hello")).text()).toBe("two");
  await main.admin.rollBack("hello", 1);
  expect(await (await main.call("hello")).json()).toMatchObject({
    hasToken: true,
  });

  await main.admin.deploy("hello", {
    ...PLAIN,
    code: `if (globalThis.process.env.TOKEN !== ${JSON.stringify(SECRET)}) throw new Error("bad token " + process.env.TOKEN);
      ${answering(`return new Response("three");`)}`,
  });
  const other = "sk-other-secret-9e27";
  await main.admin.setValue("hello", "TOKEN", { value: other });
  const stopped = await main.call("hello", { headers: { authorization: "" } });
  expect(await stopped.clone().text()).not.toContain("bad token");
  expect(await refusalOf(stopped)).toBe("502 function_stopped");
  const failed = await eventually(async () => {
    const runId = stopped.headers.get("x-request-id") ?? "";
    const found = await main.admin.getRun(runId).catch(() => null);
    return found?.lines.length ? found : null;
  });
  expect(failed.outcome).toBe("stopped");
  expect(failed.lines[0]?.text).toContain("bad token [redacted]");
  await main.admin.delete("hello");
  expect(await refusalOf(await main.call("hello"))).toBe(
    "404 function_not_found",
  );
}, 60_000);

test("wrong keys and tokens are refused, and a function never sees the server's keys", async () => {
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const anonymous = { authorization: "" };
  for (const headers of [anonymous, bearer(CALL_KEY), bearer("wrong")]) {
    const answer = await fetch(`${main.url}/v1/functions`, { headers });
    expect(await refusalOf(answer)).toBe("401 unauthorized");
  }

  const code = answering(
    "return Response.json(Object.fromEntries(request.headers));",
  );
  await main.admin.deploy("keyed", { code });
  const forged = { "x-fnporch-user": "admin", "X-Fnporch-Other": "1" };
  const seen = await main.call("keyed", { headers: forged });
  const headers = (await seen.json()) as Record<string, string>;
  expect(headers).not.toHaveProperty("authorization");
  expect(
    Object.keys(headers).filter((name) => name.startsWith("x-fnporch-")),
  ).toEqual(["x-fnporch-run-id"]);
  for (const wrong of [anonymous, bearer("wrong")]) {
    const answer = await main.call("keyed", { headers: wrong });
    expect(await refusalOf(answer)).toBe("401 unauthorized");
  }

  await main.admin.deploy("personal", { code, access: "user" });
  const claims = (issuer = ISSUER) =>
    new SignJWT({}).setSubject("user-1").setIssuer(issuer);
  const secret = (text: string) => new TextEncoder().encode(text);
  const signed = (token: SignJWT, text = JWT_SECRET) =>
    token.setProtectedHeader({ alg: "HS256" }).sign(secret(text));
  const good = await signed(claims().setExpirationTime("1m"));
  const welcome = await main.call("personal", { headers: bearer(good) });
  expect(await welcome.json()).toMatchObject({
    "x-fnporch-user": "user-1",
    authorization: `Bearer ${good}`,
  });
  const bad = [
    CALL_KEY,
    ADMIN_KEY,
    await signed(claims().setExpirationTime("-1m")),
    await signed(claims()),
    await signed(
      claims().setExpirationTime("1m"),
      "another secret of enough length",
    ),
    await signed(claims("https://other.example").setExpirationTime("1m")),
    new UnsecuredJWT({})
      .setSubject("user-1")
      .setIssuer(ISSUER)
      .setExpirationTime("1m")
      .encode(),
  ];
  for (const token of bad) {
    const answer = await main.call("personal", { headers: bearer(token) });
    expect(await refusalOf(answer)).toBe("401 unauthorized");
  }

  const byKeySet = await claims()
    .setExpirationTime("1m")
    .setProtectedHeader({ alg: "ES256", kid: "one" })
    .sign(privateKey);
  expect(
    (await second.call("personal", { headers: bearer(byKeySet) })).status,
  ).toBe(200);
  expect(
    await refusalOf(await second.call("personal", { headers: bearer(good) })),
  ).toBe("401 unauthorized");
}, 30_000);

test("a function that loops, eats memory or sends too much is cut off, and others go on", async () => {
  await main.admin.deploy("steady", {
    ...PLAIN,
    code: answering(`return new Response("steady");`),
  });
  await main.admin.deploy("greedy", {
    ...PLAIN,
    code: `const kept = [];
      export default { async fetch(request, env, ctx) {
        switch (new URL(request.url).pathname) {
          case "/loop": for (;;);
          case "/later-loop": ctx.waitUntil(new Promise((done) => setTimeout(done, 50)).then(() => { for (;;); })); return new Response("ok");
          case "/heap": for (;;) kept.push(new Array(10_000).fill(kept.length));
          case "/buffers": for (;;) kept.push(new Uint8Array(1_000_000).fill(1));
          case "/slow": await new Promise((done) => setTimeout(done, 1_000)); return new Response("slow");
          case "/large": { let sent = 0; return new Response(new ReadableStream({ pull(controller) {
            if ((sent += 1) > 30) controller.close(); else controller.enqueue(new Uint8Array(${MB}));
          } })); }
          case "/forge": await ctx.exports.default.fetch(new Request("https://self/", { headers: { "x-fnporch-run-id": await request.text() } })); return new Response("forged");
          default: return new Response(String((await request.arrayBuffer()).byteLength));
        }
      } }`,
  });
  const greedy = (path: string) => main.call(`greedy/${path}`);
  const isWell = async () => (await greedy("")).status === 200;

  const loop = greedy("loop");
  await Bun.sleep(300);
  expect(await (await main.call("steady")).text()).toBe("steady");
  expect(await refusalOf(await loop)).toBe("504 function_timeout");
  await eventually(isWell);

  const before = await main.processes();
  await greedy("later-loop").then(
    (answer) => answer.text(),
    () => "",
  );
  await eventually(async () => {
    const now = await main.processes();
    return before.some((process) => !now.includes(process));
  });
  await eventually(isWell);

  for (const path of ["heap", "buffers"]) {
    expect((await greedy(path)).status).toBeGreaterThanOrEqual(500);
    await eventually(isWell);
  }

  const calls = await Promise.all(
    Array.from({ length: 6 }, async () => (await greedy("slow")).status),
  );
  expect(calls.sort()).toEqual([200, 200, 200, 200, 429, 429]);

  const upload = (body: Uint8Array<ArrayBuffer> | ReadableStream) =>
    main.call("greedy/", { method: "POST", body });
  expect(await (await upload(new Uint8Array(MB))).text()).toBe(String(MB));
  expect(await refusalOf(await upload(new Uint8Array(2 * MB)))).toBe(
    "413 body_too_large",
  );
  const unmeasured = new ReadableStream({
    async start(controller) {
      for (let sent = 0; sent < 32; sent += 1) {
        controller.enqueue(new Uint8Array(MB / 16));
        await Bun.sleep(1);
      }
      controller.close();
    },
  });
  expect(await refusalOf(await upload(unmeasured))).toBe("413 body_too_large");
  const large = await greedy("large")
    .then((answer) => answer.arrayBuffer())
    .catch(() => null);
  expect(large).toBeNull();

  const steady = await main.call("steady");
  await steady.text();
  const victim = steady.headers.get("x-request-id") ?? "";
  const forged = await main.call("greedy/forge", {
    method: "POST",
    body: victim,
  });
  expect(await forged.text()).toBe("forged");

  const stalled = Array.from({ length: 4 }, () => {
    const socket = connect(3998, "127.0.0.1");
    socket.write("GET /f/greedy/large HTTP/1.1\r\nhost: test\r\n\r\n");
    socket.on("error", () => undefined).pause();
    return socket;
  });
  await Bun.sleep(500);
  expect((await greedy("")).status).toBe(429);
  await Bun.sleep(2_000);
  expect((await greedy("")).status).toBe(200);
  for (const socket of stalled) socket.destroy();

  expect(await main.admin.getRun(victim)).toMatchObject({
    outcome: "ok",
    lines: [],
  });
}, 60_000);

test("a function cannot reach private or metadata addresses, unless a range is allowed", async () => {
  await main.admin.deploy("outbound", {
    ...PLAIN,
    code: `import { connect } from "cloudflare:sockets";
      export default { async fetch(request) {
        const { url, host } = await request.json();
        try {
          if (host) { const socket = connect(host); await socket.opened; return new Response("reached"); }
          await fetch(url); return new Response("reached");
        } catch { return new Response("refused"); }
      } }`,
  });
  const neighbour = await second.address();
  const attempt = async (server: typeof main, target: object) => {
    const body = JSON.stringify(target);
    return (await server.call("outbound", { method: "POST", body })).text();
  };
  const own = [
    "http://127.0.0.1:3991/healthz",
    "http://localhost:3991/healthz",
    "http://[::1]:3991/healthz",
    "http://[::ffff:127.0.0.1]:3991/healthz",
    "http://0.0.0.0:3991/healthz",
    "http://2130706433:3991/healthz",
  ];
  const metadata = [
    "http://169.254.169.254/latest/meta-data/",
    "http://[::ffff:169.254.169.254]/",
    "http://[fd00:ec2::254]/",
    "http://168.63.129.16/",
    "http://[64:ff9b::a9fe:a9fe]/",
    "http://100.100.100.200/",
  ];
  for (const url of [...own, ...metadata, `http://${neighbour}:3991/healthz`]) {
    expect([url, await attempt(main, { url })]).toEqual([url, "refused"]);
  }
  expect(await attempt(main, { host: "postgres:5432" })).toBe("refused");

  expect(
    await attempt(second, { url: `http://${neighbour}:3991/healthz` }),
  ).toBe("reached");
  expect(await attempt(second, { host: "postgres:5432" })).toBe("reached");
  for (const url of [...own, ...metadata]) {
    expect([url, await attempt(second, { url })]).toEqual([url, "refused"]);
  }
}, 60_000);

test("two servers run a due schedule once, and a missed hour is one late run", async () => {
  await main.admin.deploy("nightly", {
    code: `export default { async scheduled({ cron, scheduledTime }) { console.log(cron, scheduledTime); } }`,
    schedule: { cron: "0 3 * * *", timeZone: "Asia/Dubai" },
  });
  const { schedule } = await main.admin.get("nightly");
  expect(new Date(schedule?.nextAt ?? "").getUTCHours()).toBe(23);
  expect(await refusalOf(await main.call("nightly"))).toBe(
    "404 no_fetch_handler",
  );

  for (let round = 1; round <= 5; round += 1) {
    const { rows } = await superuser.query<{ next_at: Date }>(
      "update functions.functions set next_at = now() - interval '3 days' where name = 'nightly' returning next_at",
    );
    await eventually(async () => {
      const { data } = await second.admin.runs({
        function: "nightly",
        outcome: "ok",
      });
      return data.length >= round;
    });
    await Bun.sleep(1_200);
    const { data } = await main.admin.runs({ function: "nightly" });
    expect(data).toHaveLength(round);
    expect(data[0]).toMatchObject({
      trigger: "schedule",
      scheduledFor: rows[0]?.next_at.toISOString(),
    });
  }
  expect((await main.admin.get("nightly")).schedule).toEqual(schedule);
  await main.admin.change("nightly", { schedule: null });
  expect(
    await codeOf(
      main.admin.change("nightly", { schedule: { cron: "61 * * * *" } }),
    ),
  ).toBe("cron_invalid");
}, 60_000);

test("a scheduled run waits for a free process, and says so when none came free", async () => {
  await main.admin.deploy("holder", {
    ...PLAIN,
    code: answering(`
      const wait = Number(new URL(request.url).pathname.slice(1));
      await new Promise((done) => setTimeout(done, wait));
      return new Response("done");`),
  });
  const deployReport = (text: string) =>
    main.admin.deploy("report", {
      code: `export default { async scheduled() { console.log("${text}"); } }`,
    });
  await deployReport("the version before");
  await crowded.start();
  for (const [heldMs, outcome, line] of [
    [5_000, "ok", "the version deployed meanwhile"],
    [
      10_000,
      "stopped",
      "This run did not start: every function process was in use for 6 seconds.",
    ],
  ] as const) {
    const held = crowded.call(`holder/${heldMs}`);
    await Bun.sleep(1_000);
    const id = await crowded.admin.run("report");
    await deployReport("the version deployed meanwhile");
    const run = await eventually(async () => {
      const found = await crowded.admin.getRun(id);
      return found.outcome !== "running" && found.lines.length > 0 && found;
    });
    expect(run).toMatchObject({ outcome, lines: [{ text: line }] });
    expect(await (await held).text()).toBe("done");
  }
}, 60_000);

test("nothing planted in the database ran as the server", async () => {
  const { rows } = await superuser.query<{ is_called: boolean }>(
    "select is_called from public.hijacked",
  );
  expect(rows).toEqual([{ is_called: false }]);
});
