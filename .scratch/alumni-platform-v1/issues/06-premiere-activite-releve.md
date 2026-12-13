# 06 — Saisir une première activité et son relevé

**What to build:** offrir un premier parcours complet permettant à l’alumni de
décrire une activité professionnelle et ses conditions actuelles en euros à
temps plein.

**Blocked by:** 05 — Compléter le profil alumni.

**Status:** done

- [x] L’alumni peut créer une activité avec relation de travail, domaine
      professionnel, métier, intitulé de poste, secteur d’activité, pays
      d’emploi et date de début facultative.
- [x] Le premier relevé enregistre une date d’observation modifiable,
      initialisée au jour de la saisie.
- [x] Le premier relevé accepte un salaire fixe, un variable connu ou inconnu
      et les conditions minimales d’un temps plein en euros.
- [x] Le cockpit ou l’espace de contribution restitue immédiatement l’activité
      et son relevé après création.
- [x] L’alumni peut corriger puis supprimer uniquement ses propres données.
- [x] Les champs non pertinents pour une relation de travail ne sont pas rendus
      artificiellement obligatoires.
- [x] Les entrées inconnues sont refusées et aucune propriété de compte fournie
      par le client n’est utilisée comme autorité.
- [x] Les tests HTTP couvrent le parcours heureux, les validations et les
      tentatives de lecture ou modification par un autre compte.
