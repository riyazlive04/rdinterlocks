# Self-hosted (VPS) image. Chromium renders the quotation PDFs.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium openssl ca-certificates fonts-noto-core \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci
COPY . .
RUN npm run build
ENV NODE_ENV=production CHROME_EXECUTABLE_PATH=/usr/bin/chromium CHROME_NO_SANDBOX=1 TZ=Asia/Kolkata
EXPOSE 3000
CMD ["npx", "next", "start", "-p", "3000"]
