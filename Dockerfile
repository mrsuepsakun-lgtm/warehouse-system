# One container for free hosting (Render, Koyeb, Fly.io...): the API and the web app on one port.
# The database lives outside (for example a free Neon PostgreSQL): set DATABASE_URL.
FROM python:3.12-slim
WORKDIR /srv/backend
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY docs/MANUAL.md ./app/MANUAL.md
COPY frontend /srv/frontend
# the web app talks to this same server
RUN printf "window.APP_CONFIG = { mode: 'api', apiBase: '/api/v1' };\n" > /srv/frontend/config.js
ENV PYTHONUNBUFFERED=1 TZ=Asia/Bangkok APP_ENV=production PORT=8000
EXPOSE 8000
CMD ["sh", "-c", "python -m app.bootstrap && exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
