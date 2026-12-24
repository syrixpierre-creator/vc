# Mode hub : passage progressif, sans perdre de session

Les sessions restent dans `instances/<numéro>/session/`. Le mode hub n'en déplace et n'en
supprime aucune ; revenir en arrière = remettre `HUB_MODE=0` et relancer.

**Ne pas lancer `npm install`** pour cette mise à jour : aucune dépendance n'a changé, et une
installation neuve du Baileys de `vendor/` ne démarre pas (chemins d'import ESM incorrects).

## Pourquoi l'ancien hub perdait les connexions

libsignal garde une seule file de travail par contact pour tout le processus. Quand deux bots
recevaient un message du même contact, le travail du bot B s'exécutait « en tant que » bot A :
les clés de B étaient lues et écrites dans la session de A. Corrigé dans `lib/botContext.js`
(une file par bot) et `lib/authState.js` (chaque session a un dossier fixe). Test : `node test-hub.js`.

## Relancer (à chaque étape)

```bash
cd ~/vc && pm2 stop queen-akuma && while [ -f manager.pid ] && kill -0 $(cat manager.pid) 2>/dev/null; do sleep 2; done; rm -f manager.pid && pm2 start queen-akuma
```

## Étapes (dans `.env`)

1. `HUB_MODE=0` : la mise à jour seule.
2. `HUB_MODE=1` + `HUB_ONLY=numéro1,numéro2,numéro3` : 3 vrais bots, pendant quelques heures.
3. Retirer `HUB_ONLY`, mettre `HUB_PERCENT=10`, puis 30, puis 100.

À chaque étape, attendre la fin du démarrage (1,5 s par bot, environ 12 min pour 467) puis :

```bash
curl -s localhost:5000/health/hub
```

Comparer `hub` et `own_process` : `connected` doit être proche de `running`, et
`drops_408_10min` rapporté au nombre de bots ne doit pas être plus élevé dans `hub`.
Sinon, revenir à l'étape précédente. `max_freeze_ms` = plus long blocage d'un worker sur 10 s.

Un bot qui n'arrive pas à rester connecté dans le hub repart tout seul dans son propre
processus (`back_to_own_process`).

## Réglages

| Variable | Défaut | Rôle |
|---|---|---|
| `HUB_BOTS_PER_WORKER` | 8 | bots par processus |
| `HUB_WORKER_HEAP_MB` | 1024 | mémoire JavaScript maximum d'un worker (2048 au plus) |
| `HUB_WORKER_RSS_MB` | 1500 | au-delà pendant 90 s, le worker est relancé |

`HUB_WORKERS` n'est plus utilisé : le nombre de workers dépend du nombre de bots.
