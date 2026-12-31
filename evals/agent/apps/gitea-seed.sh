#!/bin/bash
# Creates the starting data of the reserved app. usage: gitea-seed.sh <folder that holds the "gitea" binary>
# Binary: https://github.com/go-gitea/gitea/releases (measured with 29.0.0)
set -e
cd "$1"; mkdir seed; mkdir -p seed/custom/conf
cat > seed/custom/conf/app.ini <<I
APP_NAME = Gitea
RUN_MODE = prod
[database]
DB_TYPE = sqlite3
PATH = data/gitea.db
[security]
INSTALL_LOCK = true
SECRET_KEY = local-exam-only
[server]
HTTP_ADDR = 127.0.0.1
HTTP_PORT = 3900
ROOT_URL = http://127.0.0.1:3900/
DISABLE_SSH = true
OFFLINE_MODE = true
[service]
DISABLE_REGISTRATION = true
[log]
LEVEL = Error
[cron]
ENABLED = false
[update_checker]
ENABLED = false
I
export GITEA_I_AM_BEING_UNSAFE_RUNNING_AS_ROOT=true I_AM_BEING_UNSAFE_RUNNING_AS_ROOT=true GITEA_WORK_DIR=$PWD/seed HOME=$PWD/seed
(cd seed; ../gitea migrate >/dev/null 2>&1; ../gitea admin user create --admin --username demo --password demo-pass-1 --email demo@gitea.test --must-change-password=false)
(cd seed; exec ../gitea web > ../web.log 2>&1) & P=$!
for i in $(seq 60); do curl -s --noproxy '*' -o /dev/null http://127.0.0.1:3900/api/healthz && break; sleep .5; done
A() { curl -s --noproxy '*' -u demo:demo-pass-1 -H 'content-type: application/json' -X "$1" "http://127.0.0.1:3900/api/v1$2" -d "$3" -o /dev/null -w "$1 $2 %{http_code}\n"; }
A POST /user/repos '{"name":"webshop","description":"Online shop","auto_init":true}'
R=/repos/demo/webshop
A POST $R/labels '{"name":"bug","color":"#d73a4a"}'
A POST $R/labels '{"name":"docs","color":"#0075ca"}'
A POST $R/labels '{"name":"wontfix","color":"#cccccc"}'
A POST $R/milestones '{"title":"v1.0","description":"First release"}'
A POST $R/milestones '{"title":"v0.9","description":"Beta"}'
A POST $R/issues '{"title":"Checkout fails with empty cart","body":"Error 500 on checkout","labels":[1],"milestone":1}'
A POST $R/issues '{"title":"Login button misaligned","body":"On small screens"}'
A POST $R/issues '{"title":"Add dark mode","body":"Requested by users"}'
A POST $R/issues '{"title":"Update install guide","body":"Outdated steps","labels":[2]}'
A POST /user/repos '{"name":"old-site","description":"Legacy website","auto_init":true}'
kill $P; wait $P 2>/dev/null || true; du -sh seed | cut -f1
