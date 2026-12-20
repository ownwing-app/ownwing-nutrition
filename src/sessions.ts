import { randomBytes } from "node:crypto";
import type { OwnWingTheme } from "@ownwing/sdk";

/**
 * Our own sessions. OwnWing signs people in; after that the app keeps its own session (a random
 * id in a cookie). Kept in memory: a restart signs everyone out, and they come back silently because
 * OwnWing still knows them. A bigger app would keep these in its database.
 */

export type Session = {
  sub: string; // the person at OwnWing ("owner" or "u_…")
  usr: string; // their username: the name of their folder under /users
  name: string;
  roles: string[]; // the token's scope words: "use"
  theme: OwnWingTheme;
  /** their language from OwnWing (a BCP 47 tag), null = automatic: the browser's Accept-Language */
  locale: string | null;
  /** the phone that signed in (/api/auth/phone's deviceName); absent for a browser */
  device?: string | null;
  until: number; // ms; at most a day, so we re-check with OwnWing daily (packages/contracts/auth § Events)
};

export const SESSION_COOKIE = "nutrition_session";
export const SESSION_SECONDS = 24 * 60 * 60;

export class Sessions {
  private byId = new Map<string, Session>();

  start(s: Omit<Session, "until">, now = Date.now()): string {
    const id = randomBytes(32).toString("base64url");
    this.byId.set(id, { ...s, until: now + SESSION_SECONDS * 1000 });
    return id;
  }

  get(id: string | undefined, now = Date.now()): Session | null {
    const s = id ? this.byId.get(id) : undefined;
    if (!s) return null;
    if (s.until <= now) {
      this.byId.delete(id!);
      return null;
    }
    return s;
  }

  end(id: string | undefined) {
    if (id) this.byId.delete(id);
  }

  /** The `revoke` event: every session of this person ends. */
  endAll(sub: string) {
    for (const [id, s] of this.byId) if (s.sub === sub) this.byId.delete(id);
  }

  /** The `prefs` event: their light or dark, and their language when OwnWing says it
   * (undefined: an older OwnWing that doesn't), in every session of theirs. */
  setPrefs(sub: string, theme: OwnWingTheme, locale?: string | null) {
    for (const s of this.byId.values()) {
      if (s.sub !== sub) continue;
      s.theme = theme;
      if (locale !== undefined) s.locale = locale;
    }
  }
}
