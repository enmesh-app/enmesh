import path from "node:path";

export interface AppConfig {
  nodeEnv: string;
  port: number;
  appOrigin: string;
  webOrigin: string;
  serveWebDist: boolean;
  databaseUrl: string;
  betterAuthSecret: string;
  betterAuthUrl: string;
  trustedProxyHeaders: boolean;
  trustedProxyUserHeader: string;
  trustedProxyNameHeader: string;
  trustedProxySecret: string | undefined;
  dataDir: string;
  derivativesDir: string;
  allowedLibraryRoots: string[];
  printerOrigins: string;
  dispatchOrigins: string;
  bambuOrigins: string;
  spoolmanOrigins: string;
  s3: {
    endpoint?: string;
    region: string;
    bucket?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    forcePathStyle: boolean;
  };
  companionUrls: {
    studio?: string;
    printbuddy?: string;
  };
  ollamaBaseUrl: string;
  typesafe: {
    apiKey?: string;
    baseUrl: string;
    model: string;
    rerankEnabled: boolean;
    licenseTriageEnabled: boolean;
    captureSelectionEnabled: boolean;
  };
}

export function loadConfig(): AppConfig {
  const rootsRaw = process.env.ENMESH_LIBRARY_ROOTS ?? "./data/library";
  const allowedLibraryRoots = rootsRaw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => path.resolve(p));

  return {
    nodeEnv: process.env.NODE_ENV ?? "development",
    port: Number(process.env.PORT ?? 3000),
    appOrigin: process.env.APP_ORIGIN ?? "http://localhost:3000",
    webOrigin: process.env.WEB_ORIGIN ?? "http://localhost:5173",
    serveWebDist: process.env.SERVE_WEB_DIST === "true",
    databaseUrl:
      process.env.DATABASE_URL ?? "postgres://enmesh:enmesh_dev_password@localhost:5432/enmesh",
    betterAuthSecret:
      process.env.BETTER_AUTH_SECRET ?? "enmesh-dev-secret-change-in-production-32bytes",
    betterAuthUrl: process.env.BETTER_AUTH_URL ?? process.env.APP_ORIGIN ?? "http://localhost:3000",
    trustedProxyHeaders: process.env.TRUSTED_PROXY_HEADERS === "true",
    trustedProxyUserHeader: (process.env.TRUSTED_PROXY_USER_HEADER ?? "Remote-Email").toLowerCase(),
    trustedProxyNameHeader: (process.env.TRUSTED_PROXY_NAME_HEADER ?? "Remote-Name").toLowerCase(),
    trustedProxySecret: process.env.TRUSTED_PROXY_SECRET || undefined,
    dataDir: path.resolve(process.env.ENMESH_DATA_DIR ?? "./data/inbox"),
    derivativesDir: path.resolve(process.env.ENMESH_DERIVATIVES_DIR ?? "./data/derivatives"),
    allowedLibraryRoots,
    printerOrigins: process.env.ENMESH_PRINTER_ORIGINS ?? "",
    dispatchOrigins: process.env.ENMESH_DISPATCH_ORIGINS ?? "",
    bambuOrigins: process.env.ENMESH_BAMBU_ORIGINS ?? "",
    spoolmanOrigins: process.env.ENMESH_SPOOLMAN_ORIGINS ?? "",
    s3: {
      endpoint: process.env.S3_ENDPOINT || undefined,
      region: process.env.S3_REGION ?? "auto",
      bucket: process.env.S3_BUCKET || undefined,
      accessKeyId: process.env.S3_ACCESS_KEY_ID || undefined,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || undefined,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
    },
    companionUrls: {
      studio: process.env.ENMESH_STUDIO_URL || undefined,
      printbuddy: process.env.PRINTBUDDY_URL || undefined,
    },
    ollamaBaseUrl: process.env.ENMESH_OLLAMA_BASE_URL?.trim() || "http://localhost:11434",
    typesafe: {
      apiKey: process.env.TYPESAFE_API_KEY?.trim() || undefined,
      baseUrl: (process.env.TYPESAFE_BASE_URL ?? "https://api.typesafe.ai").trim().replace(/\/+$/, ""),
      model: (process.env.TYPESAFE_MODEL ?? "jev-latest").trim() || "jev-latest",
      rerankEnabled: Boolean(
        process.env.TYPESAFE_API_KEY?.trim() && process.env.ENMESH_TYPESAFE_RERANK === "true",
      ),
      licenseTriageEnabled: Boolean(
        process.env.TYPESAFE_API_KEY?.trim() &&
          process.env.ENMESH_TYPESAFE_LICENSE_TRIAGE === "true",
      ),
      captureSelectionEnabled: Boolean(
        process.env.TYPESAFE_API_KEY?.trim() &&
          process.env.ENMESH_TYPESAFE_CAPTURE_SELECTION === "true",
      ),
    },
  };
}

export const config = loadConfig();
