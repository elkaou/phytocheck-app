# Stock partagé — serveur

- **Accès** : chaque membre reçoit un jeton secret à son arrivée. La base n'en garde que l'empreinte.
- **Responsable** : seul abonné. Sa preuve d'achat est toujours vérifiée, même sans `PREMIUM_VERIFICATION=enforce`.
- **Invités** : un code à usage unique, valable 24 heures. Cinq personnes au plus, responsable compris.
- **Mouvements** : les téléphones envoient des ajouts et des retraits, jamais une quantité finale. Un mouvement renvoyé n'est compté qu'une fois.
- **Fin d'abonnement** : le partage passe en pause (`paused`). Rien n'est effacé et les téléphones gardent leurs mouvements en attente.
- **Prolongation** : elle se fait quand le responsable ouvre l'application, avec environ 16 jours de marge après l'échéance.
- **Téléphone changé** : `recover` rend le partage au responsable grâce à l'abonnement restauré, sur le même store.
- **Arrêt** : le départ du responsable supprime toutes les données du partage.

Les tables sont créées au démarrage par `ensureSharedStockSchema`.

## Tests

`__tests__/shared-stock.test.ts` vide les tables du stock partagé. Ne jamais lui donner la base de production :

    TEST_DATABASE_URL=postgres://… npx vitest run __tests__/shared-stock.test.ts

## Côté application

- `lib/store.ts` : toute modification du stock passe par un verrou et ajoute un mouvement à envoyer quand un partage est actif.
- `lib/shared-stock-state.ts` : stock affiché = dernier état du serveur + mouvements en attente.
- `lib/shared-stock-context.tsx` : échanges avec le serveur (ouverture, retour dans l'application, modification, puis chaque minute).
- `app/shared-stock.tsx` : création, arrivée d'un invité, équipe et arrêt du partage.

Le serveur doit être déployé avant l'application qui l'utilise.
