# Nutrition: one small container. Build it from this folder with the SDK folder as a second build context:
#   docker build --build-context sdk=../../packages/sdk -t ownwing-nutrition .
# (compose.yaml does the same with `additional_contexts`). Once @ownwing/sdk comes from npm (and the web
# renderer from a release), drop the `sdk` lines and the package.json `preinstall`.

# the web renderer: OwnWing's prebuilt React app that draws the screens (packages/sdk/react); Nutrition has no web code
FROM node:24.22.3-alpine AS web
COPY --from=sdk typescript/src/ui /src/packages/sdk/typescript/src/ui
WORKDIR /src/packages/sdk/react
COPY --from=sdk react/package.json react/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=sdk react/index.html react/tsconfig.json react/vite.config.ts ./
COPY --from=sdk react/src ./src
RUN npx vite build

# the food catalog: USDA FoodData Central's public-domain bulk files (SR Legacy, Foundation, FNDDS), downloaded here at
# image build time and turned into catalog.db (scripts/build-catalog.ts); a rebuild with the layer cache keeps the same one
FROM node:24.22.3-alpine AS catalog
COPY --from=sdk typescript/package.json typescript/package-lock.json typescript/tsconfig.json /src/packages/sdk/typescript/
COPY --from=sdk typescript/src /src/packages/sdk/typescript/src
WORKDIR /src/extensions/nutrition
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src/foods.ts src/nutrients.ts ./src/
COPY scripts/build-catalog.ts ./scripts/build-catalog.ts
RUN npm run catalog -- --out /catalog.db

FROM node:24.22.3-alpine AS build
# the SDK, where package.json's "file:../../packages/sdk/typescript" expects it
COPY --from=sdk typescript/package.json typescript/package-lock.json typescript/tsconfig.json /src/packages/sdk/typescript/
COPY --from=sdk typescript/src /src/packages/sdk/typescript/src
WORKDIR /src/extensions/nutrition
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json icon.svg ownwing-extension.json ./
COPY src ./src
# one bundled file: no node_modules in the image we run
RUN npm run build

FROM node:24.22.3-alpine
WORKDIR /app
COPY --from=build /src/extensions/nutrition/dist/server.js ./dist/server.js
COPY --from=build /src/extensions/nutrition/dist/zxing_reader.wasm ./dist/zxing_reader.wasm
COPY --from=catalog /catalog.db ./catalog.db
COPY --from=web /src/packages/sdk/react/dist ./web
COPY icon.svg ./icon.svg
ENV NODE_ENV=production PORT=3000
# runs as the image's own unprivileged user (uid 1000); /data and /users are mounted by compose
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "dist/server.js"]
