FROM node:24.16.0-bookworm
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate
COPY . .
ENV HUSKY=0
RUN pnpm --filter @moonshot-ai/monorepo --filter @moonshot-ai/klient... --filter @moonshot-ai/scenarios... install --frozen-lockfile
ENV KIMI_SERVER_E2E_REPORT_DIR=/reports
CMD ["sh", "-ec", "pnpm -C packages/klient test && pnpm -C packages/klient test:v1"]
