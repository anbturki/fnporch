import type { FunctionModule } from "fnporch";

export default {
  async fetch(request, env) {
    const { pathname, searchParams } = new URL(request.url);
    console.log("asked for", pathname);
    return Response.json({
      message: `${env.GREETING ?? "Hello"}, ${searchParams.get("name") ?? "you"}`,
    });
  },

  async scheduled({ scheduledTime }) {
    console.log("due at", new Date(scheduledTime).toISOString());
  },
} satisfies FunctionModule;
