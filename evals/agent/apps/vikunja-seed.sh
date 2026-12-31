#!/bin/bash
# Creates the starting data of the second reserved app. usage: vikunja-seed.sh <folder that holds the "vikunja" binary>
# Binary: https://github.com/go-vikunja/vikunja/releases, "full" file for linux-amd64 (measured with 2.9.1)
set -e
cd "$1"; mkdir seed; cd seed
export VIKUNJA_SERVICE_INTERFACE=127.0.0.1:3910 VIKUNJA_SERVICE_SECRET=local-exam-only VIKUNJA_DATABASE_PATH=$PWD/v.db VIKUNJA_FILES_BASEPATH=$PWD/files VIKUNJA_SERVICE_ROOTPATH=$PWD VIKUNJA_SERVICE_PUBLICURL=http://127.0.0.1:3910/
../vikunja user create -u demo -e demo@vikunja.test -p demo-pass-1 > /dev/null 2>&1
../vikunja web > /dev/null 2>&1 & P=$!
export no_proxy=127.0.0.1; C="curl -s -H content-type:application/json"; A=http://127.0.0.1:3910/api/v1
until TOKEN=$($C $A/login -d '{"username":"demo","password":"demo-pass-1"}' | grep -oE '"token":"[^"]+"' | cut -d'"' -f4) && [ -n "$TOKEN" ]; do sleep .3; done
a() { $C -X "$1" -H "authorization: Bearer $TOKEN" "$A$2" -d "$3" -o /dev/null -w "$1 $2 %{http_code}\n"; }
a PUT /projects '{"title":"House"}'
a PUT /projects '{"title":"Garden"}'
a PUT /projects/2/tasks '{"title":"Paint the fence"}'
a PUT /projects/2/tasks '{"title":"Buy light bulbs","priority":3}'
a PUT /projects/2/tasks '{"title":"Fix the tap"}'
a PUT /projects/2/tasks '{"title":"Call the plumber"}'
a PUT /projects/3/tasks '{"title":"Water the plants"}'
a PUT /labels '{"title":"urgent"}'
a PUT /labels '{"title":"later"}'
kill $P; wait $P 2>/dev/null || true; ls
