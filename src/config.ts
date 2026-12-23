import { fileURLToPath } from "node:url";
import { configFromEnv as signInFromEnv, type SignInConfig } from "@ownwing/sdk";
import { languages } from "./i18n.js";
import manifest from "../ownwing-extension.json" with { type: "json" };

/**
 * Everything Nutrition knows about the machine comes from the environment (the stack sets it from
 * `.env`; tools/agent/design/ownwing.md § The configuration contract). No default names anyone's server.
 */
export type Config = {
  port: number;
  /** our own address, as browsers see it: https://nutrition.<domain> */
  publicUrl: string;
  /** the app's own folder (OWNWING_DATA/extensions/nutrition in the stack): the products Open Food Facts answered
   * (`products.db`, shared); every person's diary is in their own folder */
  dataDir: string;
  /** the generic foods (USDA), built into the image (`npm run catalog` in a checkout); missing: only products and people's own */
  catalogFile: string;
  /** Open Food Facts, for barcodes and packaged foods (`NUTRITION_OPEN_FOOD_FACTS=off` turns it off: nothing leaves the server) */
  off: { enabled: boolean; baseUrl: string; userAgent: string };
  /** everyone's own folders: <usersDir>/<username>/Nutrition (OWNWING_USERS in the stack) */
  usersDir: string;
  /** where the MCP server answers: the manifest's `mcp.path` (OwnWing tells the gateway); keep the two the same */
  mcpPath: string;
  /** the web renderer's build (`packages/sdk/react`'s dist; `/app/web` in the image): Nutrition serves it at its root, it has no web code of its own */
  webDir: string;
  /** the built-in recipes' pictures and credits.json */
  ideasDir: string;
  /** the first screen: the manifest's `ui.entry` */
  uiEntry: string;
  /** the manifest's `ui.accessory`, when it has one (README § 2.1) */
  uiAccessory?: string;
  /** the manifest's `ui.live`: the live document the platforms show outside the app (README § 2.2) */
  uiLive?: string;
  /** it posts notifications (the manifest's `notifications`): the renderer draws its Notifications place */
  notifications: boolean;
  /** OwnWing's service address, where notifications go (`OWNWING_ID_INTERNAL_URL`; the SDK's default `http://id:3000`) */
  ownwingInternal?: string;
  /** the app as the renderer shows it: the manifest's name and colour */
  app: { id: string; name: string; color: string; languages?: readonly string[] };
  /** OwnWing: where it is, who we are to it, its public key */
  signIn: SignInConfig;
};

export function configFromEnv(env: Record<string, string | undefined> = process.env): Config {
  const domain = env.OWNWING_DOMAIN?.trim() || "ownwing.localhost";
  const publicUrl = (env.NUTRITION_PUBLIC_URL?.trim() || `https://nutrition.${domain}`).replace(/\/+$/, "");
  const ui = manifest.ui as { entry: string; accessory?: string; live?: string };
  return {
    port: Number(env.PORT) || 3000,
    publicUrl,
    dataDir: env.NUTRITION_DATA?.trim() || "/data",
    catalogFile: env.NUTRITION_CATALOG?.trim() || fileURLToPath(new URL("../catalog.db", import.meta.url)),
    off: {
      enabled: (env.NUTRITION_OPEN_FOOD_FACTS?.trim() || "on") !== "off",
      baseUrl: (env.NUTRITION_OPEN_FOOD_FACTS_URL?.trim() || "https://world.openfoodfacts.org").replace(/\/+$/, ""),
      // Open Food Facts asks every app to name itself; a contact is the install's own choice (never a default)
      userAgent: `OwnWing-Nutrition/${manifest.version}${env.NUTRITION_OPEN_FOOD_FACTS_CONTACT?.trim() ? ` (${env.NUTRITION_OPEN_FOOD_FACTS_CONTACT.trim()})` : " (self-hosted; https://ownwing.app)"}`,
    },
    usersDir: env.NUTRITION_USERS?.trim() || "/users",
    // OWNWING_ID_ISSUER, OWNWING_ID_URL, OWNWING_ID_TOKEN_URL, OWNWING_ID_PUBLIC_KEY; our client id is the manifest's `id`
    mcpPath: "/mcp",
    webDir: env.NUTRITION_WEB?.trim() || fileURLToPath(new URL("../web", import.meta.url)),
    ideasDir: fileURLToPath(new URL("../ideas", import.meta.url)),
    uiEntry: ui.entry,
    uiAccessory: ui.accessory,
    uiLive: ui.live,
    notifications: "notifications" in manifest,
    ownwingInternal: env.OWNWING_ID_INTERNAL_URL?.trim() || undefined,
    app: { id: manifest.id, name: manifest.name, color: manifest.launcher.color, languages },
    signIn: signInFromEnv(env, { clientId: env.NUTRITION_CLIENT_ID?.trim() || "nutrition", publicUrl }),
  };
}
