import { defineConfig } from "vitest/config";

// The application has a development database fallback. Integration tests run
// migrations and must never discover a database through that fallback.
if (process.env.ENMESH_REQUIRE_DB_TESTS === "1" && !process.env.DATABASE_URL?.trim()) {
  throw new Error("Set DATABASE_URL to an isolated test database before running integration tests.");
}

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    fileParallelism: false,
  },
});
