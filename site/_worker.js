const UPSTREAM = "https://model-price-collector-settings-api.10440180706719.workers.dev";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const target = new URL(UPSTREAM + url.pathname + url.search);
      const headers = new Headers(request.headers);
      headers.set("Origin", "https://zzzmodule.xhxh.indevs.in");
      return fetch(new Request(target, {
        method: request.method,
        headers,
        body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
        redirect: "follow"
      }));
    }
    return env.ASSETS.fetch(request);
  }
};
