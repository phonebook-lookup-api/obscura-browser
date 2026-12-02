FROM node:24-slim
WORKDIR /app
# Obscura binary
ADD https://github.com/h4ckf0r0day/obscura/releases/latest/download/obscura-x86_64-linux.tar.gz /tmp/obscura.tar.gz
RUN tar xzf /tmp/obscura.tar.gz -C /app && chmod +x /app/obscura && rm /tmp/obscura.tar.gz
COPY public/ ./public/
COPY server.js package.json ./
# Railway injects PORT at runtime — do not hard-code it here
ENV OBSCURA_BIN=/app/obscura
EXPOSE 3000
CMD ["node", "server.js"]
