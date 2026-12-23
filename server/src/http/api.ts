import type { Functions } from "../application/functions";
import type { Runs } from "../application/runs";
import type { Schedules } from "../application/schedules";
import { PAGE_SIZE } from "../constants";
import { AppError } from "../errors";
import { type Call, type Endpoints, noContent } from "./endpoint";
import { bodyOf, models, parsed } from "./models";

export interface ApiDeps {
  readonly functions: Functions;
  readonly runs: Runs;
  readonly schedules: Schedules;
}

function nameOf({ param }: Call): string {
  const result = models.functionName.safeParse(param("name"));
  if (!result.success) {
    throw new AppError("unprocessable", { pointer: "#/name" });
  }
  return result.data;
}

const placeOf = (call: Call) => ({
  function: nameOf(call),
  name: parsed(models.valueName, call.param("value")),
});

function functionEndpoints({ functions, schedules }: ApiDeps): Endpoints {
  return {
    "/v1/functions": {
      GET: async () => Response.json({ data: await functions.list() }),
    },
    "/v1/functions/:name": {
      GET: async (call) => Response.json(await functions.get(nameOf(call))),
      async PUT(call) {
        const input = await bodyOf(call.request, models.deployment);
        return Response.json(await functions.deploy(nameOf(call), input));
      },
      async PATCH(call) {
        const input = await bodyOf(call.request, models.change);
        return Response.json(await functions.change(nameOf(call), input));
      },
      async DELETE(call) {
        await functions.delete(nameOf(call));
        return noContent();
      },
    },
    "/v1/functions/:name/rollback": {
      async POST(call) {
        const { version } = await bodyOf(call.request, models.rollback);
        return Response.json(await functions.rollBack(nameOf(call), version));
      },
    },
    "/v1/functions/:name/runs": {
      async POST(call) {
        const id = await schedules.runNow(nameOf(call));
        return Response.json({ id }, { status: 202 });
      },
    },
    "/v1/functions/:name/values/:value": {
      async PUT(call) {
        const input = await bodyOf(call.request, models.value);
        await functions.setValue(placeOf(call), input);
        return noContent();
      },
      async DELETE(call) {
        await functions.deleteValue(placeOf(call));
        return noContent();
      },
    },
  };
}

function runEndpoints({ runs }: ApiDeps): Endpoints {
  return {
    "/v1/runs": {
      async GET({ url }) {
        const query = url.searchParams;
        const filter = parsed(models.runQuery, {
          function: query.get("function"),
          outcome: query.get("outcome"),
          before: query.get("cursor"),
          limit: query.get("limit") ?? PAGE_SIZE.default,
        });
        return Response.json(await runs.list(filter));
      },
    },
    "/v1/runs/:id": {
      async GET({ param }) {
        const id = models.runId.safeParse(param("id"));
        if (!id.success) throw new AppError("run_not_found");
        return Response.json(await runs.get(id.data));
      },
    },
  };
}

export const createApi = (deps: ApiDeps): Endpoints => ({
  ...functionEndpoints(deps),
  ...runEndpoints(deps),
});
