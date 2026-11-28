# Politique de sécurité

## Versions maintenues

| Version | Correctifs de sécurité |
|---|---|
| 1.12.x, 1.11.x, 1.10.x | ✅ |
| < 1.10.1 | ❌ — mettre à jour (voir [CHANGELOG.md](CHANGELOG.md)) |

## Signaler une faille

**Ne pas ouvrir de ticket public.** Utiliser le signalement privé de GitHub :
onglet **Security** du dépôt → **Report a vulnerability**.

Merci d'indiquer : la version (`/status` la donne), la configuration utile (base de données,
fédération, reverse proxy), les étapes pour reproduire et l'impact. Une première réponse est visée
sous 7 jours ; la correction est publiée dans une version corrective, avec mention de la personne
qui a signalé (si elle le souhaite).

## Ce qui est dans le périmètre
- le serveur (`server/`) : authentification, droits (administration, rôles, salons), XMPP,
  fédération, HTTP, stockage ;
- l'application web (`client/`) : injection de code (XSS), chiffrement OMEMO, stockage local.

Hors périmètre : déni de service par volume brut (à traiter en amont : pare-feu, reverse proxy),
failles d'un client XMPP tiers, configuration manifestement non sûre (ex. `-federation-insecure`
en production).

## Recommandations de déploiement
- HTTPS obligatoire (option `-acme` ou reverse proxy) ;
- reverse proxy : transmettre `X-Forwarded-For`, `X-Real-IP` et `X-Forwarded-Proto` ;
- créer le compte administrateur avant d'ouvrir les inscriptions (le premier compte l'est), ou
  utiliser `-admins` ;
- activer la double authentification obligatoire pour les administrateurs
  (Administration → Sécurité et anti-abus) ;
- ne pas exposer MariaDB sur Internet ; sauvegarder `data/` (dont `vapid.pem`) ;
- suivre les versions (bouton **Watch → Custom → Releases** sur GitHub).

Dernier audit : [docs/AUDIT-SECURITE.md](docs/AUDIT-SECURITE.md).
