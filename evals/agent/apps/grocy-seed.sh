#!/bin/bash
# Creates the starting data of the fourth reserved app. usage: grocy-seed.sh <folder that holds the release of Grocy in "app">
# Release: https://github.com/grocy/grocy/releases/download/v4.5.0/grocy_4.5.0.zip (needs PHP 8 with SQLite)
set -e
cd "$1"
printf '#!/bin/bash\nexec php -S 127.0.0.1:$PORT -t "$(dirname "$0")/app/public"\n' > grocy; chmod +x grocy
mkdir -p seed/viewcache; cp app/config-dist.php seed/config.php
export GROCY_DATAPATH=$PWD/seed PORT=3930 no_proxy=127.0.0.1
./grocy > /dev/null 2>&1 & P=$!
until curl -s -L -o /dev/null http://127.0.0.1:3930/; do sleep .3; done
# The key with which the exam reads the data and does each task by itself.
php -r '(new PDO("sqlite:seed/grocy.db"))->exec("INSERT INTO api_keys (api_key, user_id, expires, key_type) VALUES (\"local-exam-only\", 1, \"2999-12-31 23:59:59\", \"default\")");'
a() { curl -s -X "$1" -H "GROCY-API-KEY: local-exam-only" -H content-type:application/json "http://127.0.0.1:3930/api$2" -d "$3" -w " $1 $2 %{http_code}\n" | tail -c 120; }
a POST /users '{"username":"demo","password":"demo-pass-1","first_name":"Demo","last_name":"User"}'
a POST /objects/locations '{"name":"Cellar"}'
a POST /objects/product_groups '{"name":"Dairy"}'
a POST /objects/product_groups '{"name":"Sweets"}'
for p in Milk Rice Coffee Chocolate; do a POST /objects/products "{\"name\":\"$p\",\"location_id\":2,\"qu_id_purchase\":2,\"qu_id_stock\":2,\"qu_id_consume\":2,\"qu_id_price\":2}"; done
a POST /stock/products/1/add '{"amount":4,"best_before_date":"2999-12-31","price":"1.5","transaction_type":"purchase"}'
a POST /stock/products/2/add '{"amount":2,"best_before_date":"2999-12-31","price":"3","transaction_type":"purchase"}'
a POST /objects/task_categories '{"name":"Home"}'
a POST /objects/tasks '{"name":"Call the dentist"}'
a POST /objects/tasks '{"name":"Pay the rent","description":"Before the tenth"}'
a POST /objects/tasks '{"name":"Clean the oven"}'
a POST /objects/batteries '{"name":"Smoke alarm","description":"Hallway"}'
a POST /objects/equipment '{"name":"Drill"}'
a POST /objects/equipment '{"name":"Ladder"}'
a POST /objects/chores '{"name":"Water the plants","period_type":"manually"}'
a POST /objects/shopping_list '{"note":"Birthday candles","amount":1,"shopping_list_id":1}'
a GET /objects/locations; a GET /objects/quantity_units; a GET /objects/recipes
kill $P; wait $P 2>/dev/null || true; ls seed
