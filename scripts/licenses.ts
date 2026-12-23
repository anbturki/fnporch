import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $, Glob } from "bun";

const ROOT = join(import.meta.dir, "..");
const MANIFESTS = [
  "package.json",
  "bun.lock",
  "client/package.json",
  "server/package.json",
];
const NO_FILE = "No license file is published with this package.";
const RAW = "https://raw.githubusercontent.com";

/** Linked into the workerd program, which is published without their notices. From its build/deps at the pinned version. */
const LINKED_INTO_WORKERD = {
  V8: "v8/v8/HEAD/LICENSE",
  "V8 (own code)": "v8/v8/HEAD/LICENSE.v8",
  "V8 (fdlibm)": "v8/v8/HEAD/LICENSE.fdlibm",
  "V8 (Strongtalk assembler)": "v8/v8/HEAD/LICENSE.strongtalk",
  ICU: "unicode-org/icu/HEAD/LICENSE",
  BoringSSL: "google/boringssl/HEAD/LICENSE",
  "Cap'n Proto": "capnproto/capnproto/HEAD/LICENSE",
  Abseil: "abseil/abseil-cpp/HEAD/LICENSE",
  tcmalloc: "google/tcmalloc/HEAD/LICENSE",
  "LLVM libc": "llvm/llvm-project/HEAD/libc/LICENSE.TXT",
  Ada: "ada-url/ada/HEAD/LICENSE-MIT",
  Brotli: "google/brotli/HEAD/LICENSE",
  Zstandard: "facebook/zstd/HEAD/LICENSE",
  "zlib (Chromium's copy)": "chromium/chromium/HEAD/third_party/zlib/LICENSE",
  Dragonbox: "jk-jeon/dragonbox/HEAD/LICENSE-Apache2-LLVM",
  fast_float: "fastfloat/fast_float/HEAD/LICENSE-MIT",
  FP16: "Maratyszcza/FP16/HEAD/LICENSE",
  Highway: "google/highway/HEAD/LICENSE",
  nbytes: "nodejs/nbytes/HEAD/LICENSE",
  ncrypto: "nodejs/ncrypto/HEAD/LICENSE",
  Perfetto: "google/perfetto/HEAD/LICENSE",
  simdutf: "simdutf/simdutf/HEAD/LICENSE-MIT",
  "LOL HTML": "cloudflare/lol-html/HEAD/LICENSE",
} as const;

interface Manifest {
  readonly name: string;
  readonly version: string;
  readonly license: string;
}

interface CrateLock {
  readonly crates: Readonly<
    Record<string, { name: string; version: string; license: string | null }>
  >;
}

async function fetched(path: string): Promise<Response> {
  const response = await fetch(`${RAW}/${path}`);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response;
}

/** Some packages print their license only at the end of their README. */
async function licenseTextIn(home: string): Promise<string> {
  const [file] = new Glob("{license,LICENSE,LICENCE}*").scanSync(home);
  if (file) return Bun.file(join(home, file)).text();
  const [readme] = new Glob("{README,readme}*").scanSync(home);
  if (!readme) return NO_FILE;
  const text = await Bun.file(join(home, readme)).text();
  return text.match(/^#+ *licen[sc]e[\s\S]*/im)?.[0] ?? NO_FILE;
}

async function linkedIntoWorkerd(version: string): Promise<string[]> {
  const source = `cloudflare/workerd/v${version}`;
  const parts = Object.entries(LINKED_INTO_WORKERD).map(
    async ([name, path]) => {
      const text = await (await fetched(path)).text();
      return `${name}, linked into workerd\n\n${text.trim()}\n`;
    },
  );
  const own = await (await fetched(`${source}/LICENSE`)).text();
  const lock = await fetched(`${source}/deps/rust/cargo-bazel-lock.json`);
  const { crates } = (await lock.json()) as CrateLock;
  const lines = Object.values(crates).map(
    (crate) => `${crate.name} ${crate.version} (${crate.license ?? "unknown"})`,
  );
  return [
    `workerd ${version}, the program (Apache-2.0)\n\n${own.trim()}\n`,
    ...(await Promise.all(parts)),
    `SQLite, linked into workerd, is in the public domain: https://sqlite.org/copyright.html\n`,
    `Rust crates workerd is built with. Each is published with its license text at https://crates.io\n\n${lines.sort().join("\n")}\n`,
  ];
}

const folder = await mkdtemp(join(tmpdir(), "licenses-"));
try {
  for (const path of MANIFESTS) await cp(join(ROOT, path), join(folder, path));
  await $`bun install --frozen-lockfile --production --ignore-scripts --filter fnporch-server --os linux --cpu x64 --linker hoisted`
    .cwd(folder)
    .quiet();
  const paths = ["*", "@*/*"].flatMap((name) => [
    ...new Glob(`node_modules/${name}/package.json`).scanSync(folder),
  ]);
  const texts: string[] = [];
  let workerdVersion = "";
  for (const path of paths.sort()) {
    const { name, version, license }: Manifest = await Bun.file(
      join(folder, path),
    ).json();
    if (name === "workerd") workerdVersion = version;
    const home = join(folder, path, "..");
    const text = await licenseTextIn(home);
    texts.push(`${name} ${version} (${license})\n\n${text.trim()}\n`);
  }
  if (!workerdVersion) throw new Error("workerd was not installed");
  texts.push(...(await linkedIntoWorkerd(workerdVersion)));
  const rule = `\n${"=".repeat(72)}\n\n`;
  await Bun.write(join(ROOT, "THIRD_PARTY_LICENSES"), texts.join(rule));
} finally {
  await rm(folder, { recursive: true });
}
