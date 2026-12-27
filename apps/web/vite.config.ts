import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { defineConfig } from "vite";

const sha = process.env.LABTRACK_BUILD_SHA ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (!/^[0-9a-f]{40}$/.test(sha)) {
  throw new Error("LABTRACK_BUILD_SHA 必须为完整 Git 提交 SHA");
}

// 调试工具也须留在回环测试端口；端口冲突由调用方重新分配。
const localListener = { host: "127.0.0.1", port: 15102, strictPort: true };

const compressBrotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);

export default defineConfig({
  server: localListener,
  preview: localListener,
  plugins: [tanstackRouter({ target: "react" }), {
    name: "labtrack-build-sha",
    transformIndexHtml() {
      return [{ tag: "meta", attrs: { name: "labtrack-build-sha", content: sha }, injectTo: "head" }];
    },
  }, {
    name: "labtrack-precompress",
    apply: "build",
    async writeBundle({ dir }, bundle) {
      if (!dir) return;
      await Promise.all(Object.values(bundle).map(async (asset) => {
        if (!asset.fileName.startsWith("assets/") || !/\.(js|css)$/.test(asset.fileName)) return;
        const content = asset.type === "chunk" ? asset.code : asset.source;
        const path = resolve(dir, asset.fileName);
        const [brotli, gzipped] = await Promise.all([
          compressBrotli(content, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }),
          compressGzip(content, { level: 9 }),
        ]);
        await Promise.all([writeFile(path + ".br", brotli), writeFile(path + ".gz", gzipped)]);
      }));
    },
  }],
});
