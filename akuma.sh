#!/bin/bash
# QUEEN AKUMA : mise à jour, essai du hub, retour à l'ancienne version.
#   bash ~/akuma.sh maj                 installe la nouvelle version (hub éteint)
#   bash ~/akuma.sh essai num1,num2     hub pour ces bots seulement
#   bash ~/akuma.sh hub 10              hub pour 10 % des bots (30, 100... ; 0 = éteint)
#   bash ~/akuma.sh etat                résultats, avant / maintenant
#   bash ~/akuma.sh menage              montre ce que gardent les numéros déconnectés (menage go : allège)
#   bash ~/akuma.sh retour              URGENCE : ancienne version, hub éteint
# Ne supprime aucune session et aucun réglage. Garder ce fichier hors de ~/vc : il doit
# rester disponible quelle que soit la version installée.
DIR="${AKUMA_DIR:-$HOME/vc}"; APP="${AKUMA_APP:-queen-akuma}"; SAVE="${AKUMA_SAVE:-$HOME/akuma-sauvegardes}"
BRANCH="${AKUMA_BRANCH:-claude/quirky-tesla-9pnjqr}"
OLD_SHA=8d556a2   # dernière version avant la mise à jour, si rien n'a été noté

say() { echo; echo "▶ $*"; }
die() { echo; echo "❌ $*"; exit 1; }
pm2() { command pm2 "$@" 9>&-; }   # pm2 ne doit pas garder le verrou de ce script
is_new() { [ -f lib/authState.js ]; }
port() { local p; p=$(grep -E '^[[:space:]]*PORT=' .env 2>/dev/null | tail -1 | cut -d= -f2 | tr -dc 0-9); echo "${p:-5000}"; }
active() { curl -s -m 10 "localhost:$(port)/pair/stats" | grep -oE '"active":[0-9]+' | cut -d: -f2; }
ram() { free -m | awk '/^Mem/{print $3}'; }

# set_env NOM valeur : change une seule ligne du .env (valeur vide = retire la ligne)
set_env() {
  local t; t=$(mktemp) || return 1
  { [ -f .env ] && grep -vE "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" .env; [ -n "$2" ] && echo "$1=$2"; } > "$t"
  [ -f .env ] || { : > .env; chmod 600 .env; }
  cat "$t" > .env; rm -f "$t"
}
fix_newline() { [ -s .env ] && [ -n "$(tail -c1 .env)" ] && echo >> .env; true; }

stop_bots() {
  say "Arrêt des bots ($APP)"
  pm2 stop "$APP" >/dev/null || die "pm2 stop a échoué, rien n'a été changé."
  for _ in $(seq 60); do
    if [ -f manager.pid ] && kill -0 "$(cat manager.pid)" 2>/dev/null; then sleep 1; else break; fi
  done
  if [ -f manager.pid ] && kill -0 "$(cat manager.pid)" 2>/dev/null; then die "Le manager ne s'arrête pas. Rien n'a été changé. Relance : pm2 start $APP"; fi
  rm -f manager.pid
  sleep 3
}
start_bots() {
  # variables HUB gardées par pm2 : elles passeraient avant le .env
  if pm2 jlist 2>/dev/null | grep -q '"HUB_MODE":'; then
    HUB_MODE=$(grep -E '^HUB_MODE=' .env | cut -d= -f2) HUB_PERCENT=$(grep -E '^HUB_PERCENT=' .env | cut -d= -f2) \
    HUB_ONLY=$(grep -E '^HUB_ONLY=' .env | cut -d= -f2) pm2 start "$APP" --update-env >/dev/null
  else pm2 start "$APP" >/dev/null; fi || die "pm2 start a échoué. Essaie : pm2 start $APP"
  echo "✅ Relancé. Les bots reviennent un par un (environ 12 minutes pour 467)."
}

# Lecture seule : sessions lisibles, au bon numéro, sans identité en double.
check_sessions() { node - "$DIR/instances" "$1" "$2" <<'JS'
const fs = require('fs'), path = require('path'); const [, , root, ref, fix] = process.argv;
const read = (f) => { try { const c = JSON.parse(fs.readFileSync(f, 'utf8')); return c && c.noiseKey && c.signedIdentityKey ? c : null; } catch (_) { return null; } };
const id = (c) => JSON.stringify(c.signedIdentityKey.public); const seen = new Map();
let ok = 0, relinked = 0; const bad = [], wrong = [], twice = [], back = [];
let dirs = []; try { dirs = fs.readdirSync(root); } catch (_) {}
for (const n of dirs) {
  const f = path.join(root, n, 'session', 'creds.json'); const old = ref && path.join(ref, n, 'session', 'creds.json');
  if (!fs.existsSync(f)) { if (old && read(old)) bad.push(n + ' (absente)'); continue; }
  let c = read(f); const o = old && read(old);
  if (!c && o && fix === 'fix') { const t = f + '.tmp-akuma'; fs.copyFileSync(old, t); fs.renameSync(t, f); c = o; back.push(n); } // coupée pendant l'arrêt, copie faite juste avant
  if (!c) { bad.push(n); continue; }
  const num = String((c.me && c.me.id) || '').split(/[:@]/)[0]; if (num && num !== n) wrong.push(n + '→' + num);
  if (seen.has(id(c))) twice.push(n + '=' + seen.get(id(c))); seen.set(id(c), n);
  if (o && id(o) !== id(c)) relinked++; ok++;
}
const list = (a) => a.length + (a.length ? ' : ' + a.slice(0, 15).join(', ') : '');
console.log(`Sessions lisibles : ${ok}\nAbîmées ou absentes : ${list(bad)}\nNuméro différent du dossier : ${list(wrong)}\nIdentité en double : ${list(twice)}`);
if (ref) console.log(`Identité changée depuis la sauvegarde (compte relié de nouveau) : ${relinked}`);
if (back.length) console.log(`Remises depuis la copie faite juste avant l'arrêt : ${list(back)}`);
JS
}

backup() {
  B="$SAVE/$(date +%Y%m%d-%H%M%S)"; mkdir -p "$B" || die "Impossible de créer $B"; chmod 700 "$SAVE" "$B"
  say "Copie de secours dans $B"
  # Les bots tournent encore : un fichier peut disparaître pendant la copie (déconnexion), ce n'est
  # pas une erreur. Seulement sessions et réglages des bots reliés : la mise à jour ne touche à rien d'autre.
  linked > "$B/numeros"; local n; n=$(wc -l < "$B/numeros"); echo "$n bots avec une session"
  copy_creds "$B" 2>/dev/null
  local got; got=$(cd "$B" && linked | wc -l)
  [ "$got" -ge $(( n - n / 20 - 1 )) ] || die "La copie des sessions a échoué ($got sur $n). Rien n'a été changé."
  echo "✅ $got sessions copiées, réglages en cours..."
  { sed 's|.*|instances/&/data|' "$B/numeros" | tr '\n' '\0' | xargs -0 -r sh -c 'find "$@" -maxdepth 1 -type f -name "*.json" -size -512k' sh
    sed 's|.*|instances/&/.env|' "$B/numeros" | while read -r f; do [ -f "$f" ] && echo "$f"; done
    ls .env bots.json; } > "$B/liste" 2>/dev/null
  local free_; free_=$(df -Pm "$SAVE" | awk 'NR==2{print $4}')
  [ "${free_:-0}" -gt 2000 ] || die "Pas assez de place : $free_ Mo libres, il faut 2 Go. Rien n'a été changé."
  tar cf - -T "$B/liste" 2>"$B/erreurs" | gzip -1 > "$B/reglages.tar.gz"
  local kept; kept=$(tar tzf "$B/reglages.tar.gz" 2>/dev/null | wc -l); n=$(wc -l < "$B/liste")
  [ "$kept" -ge $(( n - n / 20 - 1 )) ] || { tail -3 "$B/erreurs"; die "La copie des réglages a échoué ($kept sur $n). Rien n'a été changé."; }
  echo "✅ $kept fichiers de réglages copiés"
}
linked() { local f; for f in instances/*/session/creds.json; do [ -f "$f" ] && { f=${f#instances/}; echo "${f%%/*}"; }; done; }
copy_creds() { linked | sed 's|.*|instances/&/session/creds.json|' | tr '\n' '\0' | xargs -0 -r cp --parents -p -t "$1"; }

maj() {
  say "Téléchargement (les bots tournent encore)"
  git fetch -q origin "$BRANCH" || die "Téléchargement impossible. Rien n'a été changé."
  local new; new=$(git rev-parse FETCH_HEAD)
  [ "$(git rev-parse HEAD)" = "$new" ] && die "Cette version est déjà installée."
  git show-ref -q --verify "refs/heads/$BRANCH" && ! git merge-base --is-ancestor "$BRANCH" "$new" && die "La branche $BRANCH contient d'autres changements. Rien n'a été changé."
  local clash; clash=$( { git diff --name-only HEAD; git diff --name-only HEAD "$new"; } | sort | uniq -d)
  [ -z "$clash" ] || die "Fichiers modifiés sur ce serveur : $clash. Rien n'a été changé."

  say "Test de la nouvelle version, à part"
  local T; T=$(mktemp -d); git archive "$new" | tar x -C "$T" && ln -s "$DIR/node_modules" "$T/node_modules"
  if ! (cd "$T" && timeout 120 node test-hub.js); then rm -rf "${T:?}"; die "Le test a échoué. Rien n'a été changé, les bots tournent toujours. Envoie-moi ce résultat."; fi
  rm -rf "${T:?}"

  backup
  if ! is_new; then
    { echo "SHA=$(git rev-parse HEAD)"; echo "REF=$(git symbolic-ref -q --short HEAD)"; echo "ACTIFS=$(active)"; echo "RAM=$(ram)"; echo "CHARGE=$(cut -d' ' -f2 /proc/loadavg)"; } > "$SAVE/version-avant"
  fi
  local first=1; is_new && [ -f "$SAVE/version-avant" ] && first=0
  copy_creds "$B" 2>/dev/null   # la plus récente possible, juste avant l'arrêt
  stop_bots
  check_sessions "$B/instances" fix
  if ! git checkout -q -B "$BRANCH" "$new"; then start_bots; die "Installation refusée par git : l'ancienne version a été relancée."; fi
  [ $first = 1 ] && { fix_newline; set_env HUB_MODE 0; }
  start_bots
  echo "Ensuite : bash ~/akuma.sh etat"; echo "En cas de problème : bash ~/akuma.sh retour"
}

retour() {
  local SHA="" REF=""; [ -f "$SAVE/version-avant" ] && { SHA=$(grep ^SHA= "$SAVE/version-avant" | cut -d= -f2); REF=$(grep ^REF= "$SAVE/version-avant" | cut -d= -f2); }
  [ -n "$SHA" ] || { SHA=$(git rev-parse -q --verify "$OLD_SHA^{commit}"); REF=main; }
  [ -n "$SHA" ] || die "Ancienne version introuvable."
  is_new || echo "(L'ancienne version est déjà là : je coupe le hub et je relance.)"
  stop_bots
  # l'ancien hub mélangeait les sessions : il reste toujours éteint
  fix_newline; set_env HUB_MODE 0
  if is_new; then
    # la branche d'origine si elle n'a pas bougé, sinon la version exacte
    local to="$SHA"; [ -n "$REF" ] && [ "$(git rev-parse -q --verify "refs/heads/$REF")" = "$SHA" ] && to="$REF"
    if ! git checkout -q "$to"; then start_bots; die "git a refusé l'ancienne version. Les bots sont relancés avec le hub éteint. Envoie-moi ce message."; fi
  fi
  check_sessions
  start_bots
  echo "Ancienne version : $(git log -1 --format='%h %s' | cut -c1-70)"
}

hub() { # $1 = pourcentage, $2 = liste
  is_new || die "Installe d'abord la nouvelle version : bash ~/akuma.sh maj"
  if [ -n "$2" ]; then
    local n; for n in ${2//,/ }; do [ -f "instances/$n/session/creds.json" ] || die "Pas de session pour « $n ». Écris les numéros sans + ni espace, séparés par des virgules."; done
  fi
  stop_bots; fix_newline
  if [ "$1" = 0 ]; then set_env HUB_MODE 0; else set_env HUB_MODE 1; fi
  set_env HUB_ONLY "$2"; set_env HUB_PERCENT "$1"
  start_bots
}

etat() {
  is_new && echo "Version : nouvelle" || echo "Version : ancienne"
  echo "Réglage : $(grep -E '^HUB_(MODE|ONLY|PERCENT)=' .env | tr '\n' ' ')"
  [ -f "$SAVE/version-avant" ] && echo "Avant       : $(grep ^ACTIFS= "$SAVE/version-avant" | cut -d= -f2) bots actifs, $(grep ^RAM= "$SAVE/version-avant" | cut -d= -f2) Mo de RAM, charge $(grep ^CHARGE= "$SAVE/version-avant" | cut -d= -f2)"
  echo "Maintenant  : $(active) bots actifs, $(ram) Mo de RAM, charge $(cut -d' ' -f2 /proc/loadavg)"
  is_new && { curl -s -m 10 "localhost:$(port)/health/hub"; echo; }
  check_sessions
}

# Dossiers des numéros déconnectés. Sans « go » : montre seulement. Avec « go » : retire ce que le
# bot recrée tout seul en se reconnectant (liens vers le code, fichiers temporaires, bot.log).
# Gardés : réglages (data/), base du bot, plugins ajoutés, .env, et toute session.
menage() { node - "$DIR/instances" "$1" <<'JS'
const fs = require('fs'), path = require('path'); const [, , root, go] = process.argv; const DAY = 86400000, MIN = 7;
const ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return []; } };
const mt = (f) => { try { return fs.lstatSync(f).mtimeMs; } catch (_) { return 0; } };
const used = (d) => { let k = 0; for (const e of ls(d)) { const p = path.join(d, e.name); if (e.isDirectory()) k += used(p); else try { k += fs.lstatSync(p).blocks * 512; } catch (_) {} } try { k += fs.lstatSync(d).blocks * 512; } catch (_) {} return k; };
const running = new Set(); for (const p of ls('/proc')) if (/^\d+$/.test(p.name)) try { const c = fs.readlinkSync(`/proc/${p.name}/cwd`); if (c.startsWith(root + '/')) running.add(c.slice(root.length + 1).split('/')[0]); } catch (_) {}
let linked = 0, off = 0, recent = 0, old30 = 0, links = 0, tmp = 0, data = 0, sess = 0, done = 0; const mb = (x) => Math.round(x / 1048576) + ' Mo';
for (const e of ls(root)) {
  if (!e.isDirectory() || !/^\d{10,15}$/.test(e.name)) continue;
  const d = path.join(root, e.name), S = path.join(d, 'session');
  if (['creds.json', 'creds.json.bak'].some((f) => fs.existsSync(path.join(S, f))) || running.has(e.name)) { linked++; continue; }
  off++; const top = ls(d);
  const last = Math.max(mt(path.join(d, 'bot.log')), mt(S), mt(path.join(d, 'data')), ...ls(path.join(d, 'data')).map((x) => mt(path.join(d, 'data', x.name))), ...top.filter((x) => x.name.startsWith('session.')).map((x) => mt(path.join(d, x.name))));
  const age = (Date.now() - last) / DAY; if (age > 30) old30++;
  const kill = [];
  for (const x of top) {
    const p = path.join(d, x.name);
    if (x.isSymbolicLink()) kill.push(p);
    else if (['command', 'store-plugins', 'assets'].includes(x.name)) for (const y of ls(p)) { if (y.isSymbolicLink()) kill.push(path.join(p, y.name)); }
    else if (x.name === 'temp' || x.name === 'tmp') { tmp += used(p); if (go === 'go' && age >= MIN) for (const y of ls(p)) fs.rmSync(path.join(p, y.name), { recursive: true, force: true }); }
    else if (x.name === 'bot.log') { tmp += used(p) || fs.lstatSync(p).size; kill.push(p); }
    else if (x.name === 'data' || x.name.startsWith('baileys_store')) data += x.isDirectory() ? used(p) : fs.lstatSync(p).size;
    else if (x.name.startsWith('session')) sess += used(p);
  }
  links += kill.length;
  if (age < MIN) { recent++; continue; }
  if (go === 'go') {
    for (const p of kill) fs.unlinkSync(p);
    for (const x of ['command', 'store-plugins', 'assets']) try { fs.rmdirSync(path.join(d, x)); } catch (_) {} // seulement s'il est vide
    done++;
  }
}
console.log(`Bots avec une session (jamais touchés) : ${linked}\nNuméros déconnectés : ${off} (dont ${old30} depuis plus de 30 jours, ${recent} depuis moins de ${MIN} jours, pas touchés)`);
console.log(`Chez les déconnectés : ${links} petits fichiers et liens inutiles, ${mb(tmp)} de temporaire, ${mb(data)} de réglages et bases, ${mb(sess)} d'anciennes sessions`);
console.log(go === 'go' ? `✅ ${done} dossiers allégés. Réglages et sessions gardés.` : 'Rien n\'a été supprimé. Pour alléger : bash ~/akuma.sh menage go');
JS
  df -hP "$DIR" | awk 'NR==2{print "Disque : " $3 " utilisés, " $4 " libres (" $5 ")"}'; df -iP "$DIR" | awk 'NR==2{print "Nombre de fichiers : " $3 " sur " $2 " possibles (" $5 ")"}'
}

main() {
  cd "$DIR" 2>/dev/null || die "Dossier $DIR introuvable."
  [ -f manager.js ] && [ -d .git ] || die "$DIR n'est pas le dossier du bot."
  command -v pm2 >/dev/null || die "pm2 introuvable."
  mkdir -p "$SAVE" && chmod 700 "$SAVE"
  # si la connexion coupe, la commande va jusqu'au bout ; tout est noté dans journal.txt
  case "$1" in maj|retour|essai|hub) trap '' HUP; exec > >(tee -a "$SAVE/journal.txt") 2>&1; trap 'sleep 0.3' EXIT;; esac
  case "$1" in maj|retour|essai|hub|menage) exec 9>"$SAVE/.verrou"; flock -n 9 || die "Une autre commande akuma.sh est en cours.";; esac
  case "$1" in
    maj) maj ;;
    retour) retour ;;
    etat) etat ;;
    menage) menage "$2" ;;
    essai) [ -n "$2" ] || die "Exemple : bash ~/akuma.sh essai 2250700000001,2250700000002"; hub 100 "$2" ;;
    hub) [[ "$2" =~ ^[0-9]+$ ]] && [ "$2" -le 100 ] || die "Exemple : bash ~/akuma.sh hub 10"; hub "$2" "" ;;
    *) echo "Commandes : maj | essai num1,num2 | hub 10 | etat | menage | retour" ;;
  esac
}
main "$@"; exit
