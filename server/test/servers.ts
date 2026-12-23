import { randomBytes } from "node:crypto";
import { $ } from "bun";
import { Client } from "pg";
import { createFunctionsAdmin } from "../../client/src/index";

const NAME = process.env.TEST_NAME ?? "";
const IMAGE = process.env.TEST_IMAGE ?? "";
const POSTGRES_PORT = process.env.TEST_POSTGRES_PORT ?? "";
const PASSWORD = process.env.FUNCTIONS_DB_PASSWORD ?? "";
if (!NAME || !IMAGE) throw new Error("run these tests with: bun run test");

const key = () => randomBytes(32).toString("hex");
export const ADMIN_KEY = key();
export const CALL_KEY = key();
export const JWT_SECRET = key();
const ENCRYPTION_KEY = key();

export const superuser = new Client({
  connectionString: `postgres://postgres:test-only@127.0.0.1:${POSTGRES_PORT}/functions`,
});

/** One server from the image, under the limits compose.yaml sets. */
export function serverAt(port: number, settings: Record<string, string>) {
  const name = `${NAME}-${port}`;
  const url = `http://127.0.0.1:${port}`;
  const environment = {
    DATABASE_URL: `postgres://functions:${PASSWORD}@postgres:5432/functions`,
    ADMIN_KEY,
    CALL_KEY,
    ENCRYPTION_KEY,
    LOG_LEVEL: "warn",
    ...settings,
  };

  async function start(): Promise<void> {
    const flags = Object.entries(environment).flatMap(([setting, value]) => [
      "-e",
      `FUNCTIONS_${setting}=${value}`,
    ]);
    await $`docker run -d --name ${name} --label fnporch-test=${NAME} --network ${NAME} \
      --add-host host.docker.internal:host-gateway -p 127.0.0.1:${port}:3991 \
      --read-only --tmpfs /tmp:size=128m,mode=1777 --cap-drop ALL \
      --security-opt no-new-privileges:true --memory 2304m --memory-swap 2304m --pids-limit 512 \
      ${flags} ${IMAGE}`.quiet();
    for (let tries = 0; tries < 150; tries += 1) {
      const isReady = await fetch(`${url}/readyz`).then(
        ({ ok }) => ok,
        () => false,
      );
      if (isReady) return;
      await Bun.sleep(100);
    }
    throw new Error(await $`docker logs ${name} 2>&1`.text());
  }

  return {
    url,
    start,
    admin: createFunctionsAdmin({ url, key: ADMIN_KEY }),
    async stop() {
      await $`docker rm -f ${name}`.quiet();
    },
    async address() {
      const format = "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}";
      return (await $`docker inspect -f ${format} ${name}`.text()).trim();
    },
    async processes() {
      const listing = await $`docker top ${name} -o pid,args`.text();
      return listing
        .split("\n")
        .filter((line) => line.includes("workerd serve"));
    },
    call(path: string, init: RequestInit = {}) {
      return fetch(`${url}/f/${path}`, {
        ...init,
        headers: { authorization: `Bearer ${CALL_KEY}`, ...init.headers },
      });
    },
  };
}

export async function networkRange(): Promise<string> {
  const format = "{{range .IPAM.Config}}{{.Subnet}} {{end}}";
  const ranges = await $`docker network inspect -f ${format} ${NAME}`.text();
  const range = ranges.split(" ").find((one) => one.includes("."));
  if (range === undefined) throw new Error("the test network has no range");
  return range.trim();
}
