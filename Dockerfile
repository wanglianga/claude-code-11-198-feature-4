# syntax=docker/dockerfile:1

# ---- 构建阶段：安装依赖并按指定策略生成公开目录 ----
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# 同一 Dockerfile 可产出两种发行：
#   初版：docker build --build-arg CAPTION_POLICY=materials/policy.json
#   更正：docker build --build-arg CAPTION_POLICY=materials/policy-next.json（默认）
ARG CAPTION_POLICY=materials/policy-next.json
ENV CAPTION_POLICY=${CAPTION_POLICY}
RUN npm run build

# ---- 运行阶段：纯静态托管，发布版不依赖 Node ----
FROM nginx:1.27-alpine AS serve
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
CMD ["nginx", "-g", "daemon off;"]
