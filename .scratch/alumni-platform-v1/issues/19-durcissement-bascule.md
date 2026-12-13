# 19 — Durcir et basculer la V1

**What to build:** transformer les tranches validées en une version déployable,
observable et réversible qui remplace réellement l’application historique.

**Blocked by:** 11 — Importer le sondage historique ; 13 — Construire le cockpit
personnel ; 14 — Construire l’explorateur ; 15 — Automatiser invitations et
rappels ; 16 — Administrer et reclasser les taxonomies ; 17 — Migrer la boîte à
idées vers les comptes ; 18 — Supprimer et anonymiser un compte.

**Status:** in-progress

- [ ] Les parcours navigateur validés couvrent activation et connexion,
      contribution et confirmation, cockpit et explorateur, confidentialité et
      opérations administratives essentielles.
- [x] Les limites de débit, protections CSRF, en-têtes de sécurité, réponses
      neutres et journaux d’événements sensibles sont revus avant bascule.
- [ ] Le build OpenNext expose le gestionnaire HTTP et le traitement planifié
      dans l’environnement de préproduction.
- [ ] Un export de sauvegarde est réalisé avant toute migration de production
      et la procédure de restauration est testée.
- [ ] Les distributions et agrégats importés sont comparés à la référence et
      le rapport de reprise est approuvé.
- [ ] Une courte recette de double lecture confirme les résultats sans fusion
      silencieuse des sources.
- [x] Le mot de passe collectif, les JWT du navigateur et la lecture Google
      Sheets sont retirés après validation de la bascule.
- [ ] Les anciennes sources restent en lecture seule pendant la période de
      retour arrière convenue.
- [x] Aucun secret réel ni identifiant de ressource inventé n’est stocké dans
      le dépôt.
- [ ] Lint, types, tests, formatage, migrations, build Cloudflare et contrôle
      visuel passent sur la version candidate.

## Avancement local

- Rate limit D1 pseudonymisé sur les six routes d’authentification sensibles,
  avec purge planifiée, tests d’intégration et migration `0008`.
- En-têtes HTTP durcis, logs structurés revus et traces Workers activées.
- `npm run check` : 35 fichiers et 166 tests passent.
- Build OpenNext et dry-run Wrangler passent ; le bundle contient bien les
  gestionnaires HTTP et planifié.
- Contrôle navigateur local effectué sur les surfaces contribution,
  explorateur et administration. La recette authentifiée complète reste à
  exécuter en préproduction avec des comptes de recette.
- La procédure de sauvegarde, restauration, comparaison, double lecture et
  retour arrière est documentée dans `docs/RELEASE_V1.md`.

## Restant avant clôture

- configurer et déployer une préproduction distincte, puis exécuter la recette
  navigateur authentifiée complète ;
- juste avant la bascule, exporter la D1 de production et tester l’import de
  cet export dans une base temporaire ;
- faire approuver le rapport de reprise et la double lecture ;
- appliquer les migrations et déployer uniquement après cette approbation.
