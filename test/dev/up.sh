#!/bin/sh
# Starts (or restarts) the development servers the browser tests use, each with the settings it
# needs, and waits until each answers without a build error.
#   sh test/dev/up.sh            all of them
#   sh test/dev/up.sh mail id    only those
# Ports (page, back end): id 4877/4878, mail 4883/4884, carrier 4885/4886, vault 4871/4872,
# store 4881/4882, chat 4873/4874 (its OpenRouter stand-in, test/chat/openrouter-standin.mjs, 4889),
# code 4875/4876, climb 4879/4880, messenger 4897/4898.
# Secrets: test/dev/secrets.env (development only). Data: test/dev/data/<app> (delete to start empty).
# The mail page has the development operator key compiled in (apps/mail/keys.json): it is the
# public half of OPERATOR_SEED in secrets.env. If the seed is changed, change that too.
# Log of each: test/dev/data/<app>.log.   The carrier's IN_SECRET for tests: IN_SECRET_FILE=test/dev/data/insecret
cd "$(dirname "$0")/../.." || exit 1
set -a; . test/dev/secrets.env; set +a
mkdir -p test/dev/data
printf %s "$IN_SECRET" > test/dev/data/insecret
apps="$*"; [ -z "$apps" ] && apps="id mail carrier store vault chat code climb messenger"
up() { # app, port, then its settings as VAR=value
  app=$1; port=$2; shift 2
  pkill -f "mote dev apps/$app/app.mote" 2>/dev/null
  for p in $port $((port + 1)); do for pid in $(lsof -tiTCP:$p -sTCP:LISTEN 2>/dev/null); do kill "$pid"; done; done
  sleep 1
  (env "$@" MOTE_DATA="$PWD/test/dev/data/$app" mote dev "apps/$app/app.mote" --port "$port" > "test/dev/data/$app.log" 2>&1 &)
  i=0; while [ $i -lt 90 ]; do
    if lsof -tiTCP:$((port + 1)) -sTCP:LISTEN >/dev/null 2>&1 && ! grep -q 'error\[H' "test/dev/data/$app.log"; then echo "$app up on $port"; return 0; fi
    i=$((i + 1)); sleep 1
  done
  echo "$app did not come up:"; grep 'error\[H' "test/dev/data/$app.log" | head -5; return 1
}
for a in $apps; do case $a in
  id) up id 4877 DEV_FAKE_DNS=on ID_RP_ID=localhost "ID_ORIGINS=http://localhost:4877,http://localhost:4883,http://localhost:4871,http://localhost:4873,http://localhost:4875,http://localhost:4879,http://localhost:4897" SIGNUP_POW_BITS=12 "FAKE_SECRET=$FAKE_SECRET" "OPERATOR_SEED=$OPERATOR_SEED";;
  mail) up mail 4883 ID_BACKEND=http://localhost:4878 CARRIER_BACKEND=http://localhost:4886 "OPERATOR_PK=$OPERATOR_PK";;
  carrier) up carrier 4885 ID_BACKEND=http://localhost:4878 MAIL_BACKEND=http://localhost:4884 "OPERATOR_PK=$OPERATOR_PK" "IN_SECRET=$IN_SECRET";;
  store) up store 4881 POW_BITS=10 "APP_ORIGINS=http://localhost:4871";;
  vault) up vault 4871 ID_BACKEND=http://localhost:4878;;
  messenger) up messenger 4897 ID_BACKEND=http://localhost:4878;;
  code) up code 4875 ID_BACKEND=http://localhost:4878;;
  climb) up climb 4879 ID_BACKEND=http://localhost:4878;;
  chat) up chat 4873 ID_BACKEND=http://localhost:4878
    pkill -f openrouter-standin.mjs 2>/dev/null; (node test/chat/openrouter-standin.mjs > test/dev/data/standin.log 2>&1 &);;
  *) echo "no app called $a";;
esac; done
