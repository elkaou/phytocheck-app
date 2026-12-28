# Vérification des abonnements Premium

Le serveur contrôle la preuve d'achat remise par le store au lieu de croire la
déclaration de l'application.

- **iOS** : la transaction StoreKit 2 est signée par Apple. La signature et la
  chaîne de certificats sont vérifiées sur place, sans clé ni appel réseau.
  Limite : un remboursement en cours de période n'est vu que lorsque l'app
  transmet une transaction plus récente.
- **Android** : le jeton d'achat est contrôlé auprès de l'API Google Play.

## Variables d'environnement

| Variable | Rôle |
|---|---|
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Contenu du fichier JSON du compte de service Google. Secret : uniquement dans Render, jamais dans Git. |
| `PREMIUM_VERIFICATION` | `enforce` active les refus. Absente : le serveur observe et journalise sans rien refuser. |

## Mise en service

1. Déployer sans `PREMIUM_VERIFICATION`. Les plafonds d'analyse de photos
   s'appliquent aussitôt ; toutes les versions de l'app continuent de marcher.
2. Publier la version de l'app qui transmet la preuve (1.5.0).
3. Surveiller les lignes `[Premium]` des journaux. `active` : abonnement confirmé. `inactive` : preuve refusée
   par le store. `unavailable` : contrôle impossible, à corriger d'abord
   (`google_not_configured`, `google_401`, `google_403`…).
4. Quand presque tous les abonnés ont la nouvelle version, définir
   `PREMIUM_VERIFICATION=enforce`. Les anciennes versions perdent alors
   l'analyse de photos, faute de preuve. Supprimer la variable annule l'effet.

Une panne de Google ou une erreur de configuration ne retire jamais Premium.
Aucune migration de base n'est nécessaire. Les plafonds sont en mémoire et
repartent de zéro au redémarrage ; ils supposent une seule instance du serveur.
