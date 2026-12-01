#!/usr/bin/env bash
# Сверка adminer с Portfolio на сервере: только чтение, рабочий сайт не трогает.
# Загрузка идёт в отдельную папку /home/stay/adminer-test2. Запускается из zapusk-adminer-sverka.bat:
#   curl -fsS <raw>/deploy/adminer-sverka.sh | bash -s <ветка>
set -e
REF="${1:-claude/project-thread-d0843k}"
NODE=$(command -v node || ls -d /home/stay/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)
[ -n "$NODE" ] || { echo "node not found"; exit 1; }
# Остановить прошлые пробы/сверки (рабочая синхронизация идёт без --test/--probe).
pkill -f "adminer-sync.mjs --(test|probe)" 2>/dev/null || true; sleep 2
D=/home/stay/adminer-test2; rm -rf $D; mkdir -p $D/scripts; cd $D
B="https://raw.githubusercontent.com/restvip7-lang/stay.com.tr/$REF/scripts"
for f in adminer-sync.mjs img-cache-clean.mjs sync-guard.mjs; do curl -fsS -m 60 -o "scripts/$f" "$B/$f"; done
echo "=== 1/2 PROBA (20 obektov) ==="
STAY_DATA_DIR=$D/probe "$NODE" --env-file=/home/stay/stay.env scripts/adminer-sync.mjs --probe > proba.txt 2>&1 || true
tail -c 6000 proba.txt
echo "=== 2/2 POLNAYA ZAGRUZKA V OTDELNUYU PAPKU I SVERKA S PORTFOLIO (5-10 min, sait ne trogaem) ==="
STAY_DATA_DIR=$D/data "$NODE" --env-file=/home/stay/stay.env scripts/adminer-sync.mjs --test --compare=/home/stay/data/portfolio > sverka-log.txt 2>&1 || true
tail -45 sverka-log.txt
cd $D/data/portfolio 2>/dev/null && tar czf $D/adminer-snimok.tgz sale.json rental.json projects.json meta.json id-map.json sverka.txt 2>/dev/null || true
