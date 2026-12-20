import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { configFromEnv } from "./config.js";

const config = configFromEnv();
const app = createApp(config);

serve({ fetch: app.fetch, port: config.port }, () => {
  console.log(`[nutrition] listening on :${config.port} as ${config.publicUrl} (client id ${config.signIn.clientId})`);
});
