FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web .
RUN npm run build

FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY linewalk linewalk
COPY demo_factory demo_factory
COPY factories factories
COPY --from=web /web/dist web/dist
RUN useradd linewalk && mkdir /data && chown linewalk /data
USER linewalk
EXPOSE 8000
CMD ["uvicorn", "linewalk.main:app", "--host", "0.0.0.0", "--port", "8000"]
