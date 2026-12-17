import type { CaptureCandidates, GuideSource } from "@enmesh/shared";
import type { PatreonPage } from "./extractors/patreon.js";

interface ExtensionStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
  setAccessLevel?(options: { accessLevel: "TRUSTED_CONTEXTS" }): Promise<void>;
}

export interface SourcePage {
  patreon?: PatreonPage;
  guide?: GuideSource;
  sections?: GuideSource[];
  title?: string;
  url?: string;
  creator?: string;
  cover?: string;
  thumbnail?: string;
  download?: string;
  downloads?: string[];
  fileHints?: Array<{ name?: string; size?: string }>;
  usesPageDownload?: boolean;
  licenses?: string[];
  merchantLabels?: string[];
  candidates?: Pick<CaptureCandidates, "titles" | "creators">;
}

export const browser = (
  globalThis as unknown as {
    chrome: {
      action: {
        onClicked: {
          addListener(listener: (tab: { id?: number; url?: string; title?: string }) => void): void;
        };
      };
      runtime: { getURL(path: string): string };
      tabs: { create(options: { url: string }): Promise<unknown> };
      permissions: { request(options: { origins: string[] }): Promise<boolean> };
      scripting: {
        executeScript<T, A>(options: {
          target: { tabId: number };
          func: (arg: A) => T;
          args: [A];
        }): Promise<Array<{ result?: T }>>;
      };
      storage: { local: ExtensionStorage; session: ExtensionStorage };
    };
  }
).chrome;

export function webUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Enter a valid HTTP or HTTPS URL.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Use an HTTP or HTTPS URL without a username or password.");
  }
  return url;
}

export function hostPermission(url: URL) {
  return `${url.protocol}//${url.hostname}/*`;
}
