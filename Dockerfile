FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY src ./src
COPY tsconfig.json ./
RUN npm install
RUN npm run build

FROM node:24-alpine AS runtime
WORKDIR /app
COPY --from=build /app/package*.json ./
COPY --from=build /app/dist ./dist
RUN npm install --production
CMD ["node", "dist/index.js"]
