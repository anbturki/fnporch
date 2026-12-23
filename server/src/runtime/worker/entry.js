import * as deployed from "./function.js";

const exported = deployed.default;
const handler =
  typeof exported === "function" ? { fetch: exported } : (exported ?? {});

export default {
  fetch(request, env, ctx) {
    return handler.fetch(request, env, ctx);
  },
};

export const schedule = {
  async fetch(request, env, ctx) {
    await handler.scheduled(await request.json(), env, ctx);
    return new Response(null, { status: 204 });
  },
};

export const inspect = {
  fetch() {
    return Response.json({
      fetch: typeof handler.fetch === "function",
      scheduled: typeof handler.scheduled === "function",
    });
  },
};
