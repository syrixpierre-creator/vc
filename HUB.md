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

## Commandes

Ne pas faire `git pull` / `git checkout` à la main pendant que les bots tournent : l'ancienne version
recharge `index.js` toute seule et ouvre une deuxième connexion sur la même session.
`akuma.sh` arrête les bots avant de changer de version. L'installer hors du dossier du bot :

```bash
cd ~/vc && git fetch origin claude/quirky-tesla-9pnjqr && git show FETCH_HEAD:akuma.sh > ~/akuma.sh
```

| Commande | Effet |
|---|---|
| `bash ~/akuma.sh maj` | teste la nouvelle version à part, copie de secours, puis installe (hub éteint) |
| `bash ~/akuma.sh essai num1,num2` | hub pour ces bots seulement |
| `bash ~/akuma.sh hub 10` | hub pour 10 % des bots, puis 30, puis 100 (0 = éteint) |
| `bash ~/akuma.sh etat` | bots actifs, RAM, charge avant / maintenant, contrôle des sessions |
| `bash ~/akuma.sh menage` | montre ce que gardent les numéros déconnectés ; `menage go` retire les liens et fichiers temporaires (déconnectés depuis 7 jours), garde réglages et sessions |
| `bash ~/akuma.sh retour` | **urgence** : ancienne version, hub éteint |

Le retour garde les sessions actuelles : remettre d'anciennes clés Signal casserait le chiffrement.
Copies de secours : `~/akuma-sauvegardes/` (contient des sessions : ne jamais la partager).

## Vérifier à chaque étape

Attendre la fin du démarrage (1,5 s par bot, environ 12 min pour 467), puis `bash ~/akuma.sh etat`.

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
