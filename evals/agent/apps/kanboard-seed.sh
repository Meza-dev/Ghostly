#!/bin/bash
# Creates the starting data of the third reserved app. usage: kanboard-seed.sh <folder that holds the source of Kanboard in "app">
# Source: https://github.com/kanboard/kanboard/archive/refs/tags/v1.2.47.tar.gz (needs PHP 8 with SQLite)
set -e
cd "$1"
printf '#!/bin/bash\nexec php -S 127.0.0.1:$PORT -t "$(dirname "$0")/app"\n' > kanboard; chmod +x kanboard
mkdir seed; export DATA_DIR=$PWD/seed PORT=3920 no_proxy=127.0.0.1
./kanboard > /dev/null 2>&1 & P=$!
K=admin:admin; a() { curl -s -u $K -H content-type:application/json http://127.0.0.1:3920/jsonrpc.php -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}" | cut -c1-100; echo; }
until a getVersion '{}' | grep -q result; do sleep .3; done
# The key with which the exam reads the data and does each task by itself.
php -r '(new PDO("sqlite:seed/db.sqlite"))->exec("UPDATE settings SET value=\"local-exam-only\" WHERE option=\"api_token\"");'
K=jsonrpc:local-exam-only
a createUser '{"username":"demo","password":"demo-pass-1","name":"Demo","role":"app-admin"}'
a createProject '{"name":"Website"}'
a createProject '{"name":"Office"}'
a addProjectUser '{"project_id":1,"user_id":2,"role":"project-manager"}'
a addProjectUser '{"project_id":2,"user_id":2,"role":"project-manager"}'
a createCategory '{"project_id":1,"name":"Design"}'
a createCategory '{"project_id":1,"name":"Content"}'
a createTask '{"project_id":1,"title":"Write the homepage","description":"Two short paragraphs","column_id":2}'
a createTask '{"project_id":1,"title":"Fix the contact form","description":"The button does nothing","priority":2}'
a createTask '{"project_id":1,"title":"Choose a logo","column_id":3}'
a createTask '{"project_id":1,"title":"Publish the blog"}'
a createTask '{"project_id":2,"title":"Order the chairs"}'
a createSubtask '{"task_id":1,"title":"Draft the title"}'
a createComment '{"task_id":3,"user_id":2,"content":"Blue or green?"}'
kill $P; wait $P 2>/dev/null || true
ls seed
