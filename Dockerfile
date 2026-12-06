FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY keywords.json tg_cleanup.py tg_cleanup_bot.py /app/
COPY templates/ /app/templates/

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

CMD ["python", "tg_cleanup.py", "scan"]
