#!/usr/bin/env bash
# Расписание загрузки объектов (запускать от root): одна полная загрузка каждую ночь в 02:00 по Москве.
# Вместо прежних «каждые 30 минут + 04:00». Включать/выключать — в админке (блок «Обновление объектов»):
# при выключении скрипт по расписанию (--cron) сам пропускает запуск, crontab трогать не нужно.
set -euo pipefail
# Node: свой у пользователя stay (/home/stay/node) или системный; в cron PATH короткий, поэтому полный путь.
NODE=/home/stay/node/bin/node; [ -x "$NODE" ] || NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Не найден node" >&2; exit 1; }
SYNC="cd /home/stay/app && $NODE --env-file=/home/stay/stay.env scripts/portfolio-sync.mjs --full --cron >> /home/stay/logs/portfolio-sync.log 2>&1"
mkdir -p /home/stay/logs && chown stay:stay /home/stay/logs
echo "Было:"; crontab -u stay -l 2>/dev/null || true
( crontab -u stay -l 2>/dev/null | grep -v 'portfolio-sync' | grep -v '^CRON_TZ=' ; echo 'CRON_TZ=Europe/Moscow'; echo "0 2 * * * $SYNC" ) | crontab -u stay -
echo "Стало:"; crontab -u stay -l
