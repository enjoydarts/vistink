import { readBounded } from "./body.ts";
import { frameApp } from "./routes/frame.ts";
import { height, width } from "./render/dashboard.ts";
import { kvFrames } from "./storage/frames.ts";

export default {
  fetch(request: Request, env: VistinkWorkerEnv) {
    const fixtureEnabled = env.VISTINK_DATA_MODE === "fixture";
    return frameApp.fetch(request, {
      deviceTokens: fixtureEnabled
        ? env.VISTINK_DEVICE_TOKEN_SHA256S
        : undefined,
      now: () => new Date(),
      allowed: async (id) =>
        (await env.VISTINK_FRAME_LIMIT.limit({ key: id })).success,
      ...kvFrames(env.VISTINK_KV),
      async render(html) {
        if (!fixtureEnabled || !env.VISTINK_RENDERER_TOKEN)
          throw new Error("Renderer unavailable");
        const port = Number(env.VISTINK_RENDERER_PORT);
        if (!Number.isInteger(port) || port < 1024 || port > 65535)
          throw new Error("Invalid renderer port");
        const response = await fetch(`http://127.0.0.1:${port}/render`, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + env.VISTINK_RENDERER_TOKEN,
            "Content-Type": "text/html; charset=utf-8",
          },
          body: html,
          redirect: "manual",
          signal: AbortSignal.timeout(15_000),
        });
        if (
          response.status !== 200 ||
          response.headers.get("content-type") !== "application/octet-stream"
        ) {
          await response.body?.cancel();
          throw new Error("Renderer unavailable");
        }
        return readBounded(response.body, width * height);
      },
    });
  },
};
