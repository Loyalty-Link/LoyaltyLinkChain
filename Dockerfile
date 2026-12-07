FROM node:24.11.1-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY hardhat.config.js ./
COPY contracts contracts
COPY scripts scripts
RUN npm run build:contract
ENV LOYALTY_CHAIN_HOST=0.0.0.0
ENV LOYALTY_CONFIG_FILE=/runtime/loyalty.json
CMD ["node", "scripts/start-chain.mjs"]
