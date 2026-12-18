FROM python:3.14-slim

WORKDIR /app
COPY server.py app.js index.html styles.css quotes.js trivia.js manifest.json sw.js icon.svg ./

ENV HOST=0.0.0.0
ENV DATA_DIR=/data

RUN mkdir -p /data
EXPOSE 8080

CMD ["python", "-u", "server.py"]
