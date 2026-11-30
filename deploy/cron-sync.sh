#!/usr/bin/env bash
# Расписание загрузки объектов (запускать от root): одна полная загрузка каждую ночь в 02:00 по Москве.
# Вместо прежних «каждые 30 минут + 04:00». Включать/выключать — в админке (блок «Обновление объектов»):
# при выключении скрипт по расписанию (--cron) сам пропускает запуск, crontab трогать не нужно.
set -euo pipefail
SYNC='cd /home/stay/app && node --env-file=/home/stay/stay.env scripts/portfolio-sync.mjs --full --cron >> /home/stay/logs/portfolio-sync.log 2>&1'
mkdir -p /home/stay/logs && chown stay:stay /home/stay/logs
( crontab -u stay -l 2>/dev/null | grep -v 'portfolio-sync' | grep -v '^CRON_TZ=' ; echo 'CRON_TZ=Europe/Moscow'; echo "0 2 * * * $SYNC" ) | crontab -u stay -
crontab -u stay -l
