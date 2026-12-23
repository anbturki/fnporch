import type { Outcome } from "./closed-sets.js";
import { type ConnectionOptions, createTransport } from "./transport.js";
import type {
  Deployment,
  FunctionDetail,
  FunctionSummary,
  NewValue,
  Page,
  Run,
  RunDetail,
} from "./types.js";

export interface RunsOptions {
  readonly function?: string;
  readonly outcome?: Outcome;
  readonly limit?: number;
  readonly cursor?: string;
}

const encoded = encodeURIComponent;

function queryOf(options: RunsOptions): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined) query.set(name, String(value));
  }
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

/** For your own tools, with the admin key. Calling a function needs only `fetch`. */
export function createFunctionsAdmin(options: ConnectionOptions) {
  const { read, change } = createTransport(options);
  const pathOf = (name: string) => `/v1/functions/${encoded(name)}`;
  const valuePathOf = (name: string, value: string) =>
    `${pathOf(name)}/values/${encoded(value)}`;

  return {
    list: async (): Promise<readonly FunctionSummary[]> =>
      (await read<{ data: FunctionSummary[] }>("/v1/functions")).data,

    get: (name: string) => read<FunctionDetail>(pathOf(name)),

    /** Starts the code once to check it, then puts it in place of the version before. */
    deploy: (name: string, deployment: Deployment) =>
      read<FunctionDetail>(pathOf(name), { method: "PUT", body: deployment }),

    /** Changes who may call it, or when it runs. */
    change: (name: string, change: Pick<Deployment, "access" | "schedule">) =>
      read<FunctionDetail>(pathOf(name), { method: "PATCH", body: change }),

    rollBack: (name: string, version: number) =>
      read<FunctionDetail>(`${pathOf(name)}/rollback`, {
        method: "POST",
        body: { version },
      }),

    delete: (name: string) => change(pathOf(name), { method: "DELETE" }),

    setValue: (name: string, value: string, body: NewValue) =>
      change(valuePathOf(name, value), { method: "PUT", body }),

    deleteValue: (name: string, value: string) =>
      change(valuePathOf(name, value), { method: "DELETE" }),

    /** Runs the scheduled handler now, and gives the run's id. */
    run: async (name: string): Promise<string> =>
      (
        await read<{ id: string }>(`${pathOf(name)}/runs`, {
          method: "POST",
          body: {},
        })
      ).id,

    runs: (options: RunsOptions = {}) =>
      read<Page<Run>>(`/v1/runs${queryOf(options)}`),

    getRun: (id: string) => read<RunDetail>(`/v1/runs/${encoded(id)}`),
  };
}

export type FunctionsAdmin = ReturnType<typeof createFunctionsAdmin>;
