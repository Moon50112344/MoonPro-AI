# Written by blitz.cloud for this project. It is yours now: blitz.cloud
# builds from it as it is, and you can change it like any other file.
FROM oven/bun:1.4-slim
WORKDIR /app
RUN chown bun:bun /app
USER bun
COPY --chown=bun:bun . .
RUN bun install --frozen-lockfile
RUN bun run build
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0
EXPOSE 8080
CMD ["bun", "run", "start"]
