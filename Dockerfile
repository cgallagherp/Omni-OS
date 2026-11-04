# One image, two processes: the web app (`web`) and the autonomous runtime (`runtime`).
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
COPY . .
RUN npx next build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
# Hosts such as Railway set PORT; 3000 otherwise.
ENV PORT=3000
COPY --from=build /app /app
RUN useradd -r -u 10001 omni && chown -R omni /app
USER omni
EXPOSE 3000
CMD ["npx", "next", "start"]
