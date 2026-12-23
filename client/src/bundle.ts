import { builtinModules } from "node:module";
import { rolldown } from "rolldown";

const PROVIDED = [/^node:/, /^cloudflare:/, ...builtinModules];

/** One file and everything it imports, as one module. What the runtime has itself stays an import. */
export async function bundled(file: string): Promise<string> {
  const build = await rolldown({
    input: file,
    platform: "neutral",
    external: PROVIDED,
    resolve: {
      conditionNames: ["workerd", "worker", "import", "module", "default"],
      mainFields: ["module", "main"],
    },
    onLog(level, log, report) {
      if (log.code === "UNRESOLVED_IMPORT") throw new Error(log.message);
      report(level, log);
    },
  });
  try {
    const { output } = await build.generate({
      format: "esm",
      codeSplitting: false,
    });
    const [chunk, ...others] = output;
    if (others.length) {
      throw new Error("The function must fit in one file of JavaScript.");
    }
    return chunk.code;
  } finally {
    await build.close();
  }
}
