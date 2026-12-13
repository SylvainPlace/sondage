# 17 — Migrer la boîte à idées vers les comptes

**What to build:** déplacer la boîte à idées sur une page dédiée et sécuriser
la propriété des idées et votes avec l’identité de session plutôt qu’un email
fourni par le client.

**Blocked by:** 03 — Activer et connecter un alumni.

**Status:** done

- [x] La boîte à idées est accessible depuis une page dédiée de la navigation
      authentifiée.
- [x] La création d’une idée utilise l’identifiant du compte courant et ignore
      toute identité de propriétaire fournie par le client.
- [x] Un compte ne peut voter qu’une fois par idée et peut retirer son vote.
- [x] Seul l’auteur peut modifier ou supprimer son idée selon les règles
      fonctionnelles conservées.
- [x] Les idées et votes existants sont associés aux comptes par email
      normalisé lorsque la correspondance est fiable.
- [x] Les adresses sans correspondance sont consignées dans le rapport de
      migration sans création silencieuse de compte.
- [x] Une idée dont l’auteur est supprimé affiche « Ancien membre » sans
      conserver son email.
- [x] Les tests HTTP couvrent propriété, vote concurrent, visibilité et
      migration idempotente.
