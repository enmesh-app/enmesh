# Build Enmesh Capture for Firefox

Use Node.js 26.15.0 and pnpm 12.29.0. Extract the source ZIP and open a terminal in its root folder.

```sh
pnpm install --frozen-lockfile
pnpm --filter @enmesh/shared build
pnpm --filter @enmesh/extension exec vite build --mode firefox
```

Compare the files in `apps/extension/dist/firefox` with the files in the add-on ZIP.
Vite bundles the extension and shared schemas. The Firefox build uses the Zod interpreter to avoid dynamic code.

When you click its icon, Capture reads the active page. You choose a Hub server and grant access to it.
Capture sends your workspace key to that server. It can send the source URL, page details, files, and guide excerpts to Hub.
Capture asks for access to a download host before it requests a file.
