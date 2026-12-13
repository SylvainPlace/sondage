# 08 — Historiser les activités et confirmer la situation actuelle

**What to build:** représenter un parcours longitudinal avec plusieurs
activités, plusieurs relevés et une confirmation de situation sans duplication.

**Blocked by:** 06 — Saisir une première activité et son relevé.

**Status:** done

- [x] L’alumni peut ouvrir plusieurs activités simultanées.
- [x] Au plus une activité ouverte est marquée principale et le changement est
      transactionnel.
- [x] Une évolution de conditions ajoute un relevé à l’activité existante.
- [x] Un changement de métier ou d’organisation employeuse clôture l’activité
      précédente et permet d’en ouvrir une nouvelle.
- [x] Une confirmation « rien n’a changé » met à jour la fraîcheur sans créer
      de relevé supplémentaire.
- [x] La situation actuelle est dérivée du dernier relevé ou de la dernière
      confirmation d’une activité ouverte.
- [x] Les états récent, « à confirmer » et historique respectent exactement les
      seuils de douze et trente-six mois.
- [x] Les tests couvrent activités simultanées, concurrence sur l’activité
      principale, relevés successifs et confirmation répétée.
