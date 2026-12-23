# fnporch client

The command and the TypeScript client for [fnporch](https://github.com/anbturki/fnporch), a server that runs small HTTP and scheduled functions on your own machine. It needs Node.js 20.19 or later.

```sh
npm install --save-dev fnporch@next
```

Set `FUNCTIONS_URL` and `FUNCTIONS_ADMIN_KEY`, then:

```sh
npx fnporch deploy hello.ts
npx fnporch deploy report.ts --cron "0 9 * * 1-5" --time-zone Asia/Dubai
echo "$MAIL_KEY" | npx fnporch set hello MAIL_KEY
npx fnporch logs hello
npx fnporch --help
```

The same from code:

```ts
import { createFunctionsAdmin } from "fnporch";

const functions = createFunctionsAdmin({
  url: "https://functions.example.com",
  key: process.env.FUNCTIONS_ADMIN_KEY ?? "",
});
await functions.deploy("hello", {
  code: `export default () => new Response("Hello")`,
});
```

A refusal is a `FnporchError` with a stable `code`, and a `reason` when your code did not start.

Functions are for code you trust: read [Isolation](https://github.com/anbturki/fnporch#isolation) first.

Alpha: anything may change between versions.
