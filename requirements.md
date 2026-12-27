# Exigences PhytoCheck

PhytoCheck est une application Expo Router Android/iOS de recherche de produits phytosanitaires et de gestion de stock. Les recherches par nom ou AMM, les statuts réglementaires, les délais d’utilisation, les logos Abeille et Serre et leurs interactions doivent être conservés.

L’offre Gratuite inclut 50 recherches manuelles mensuelles et un stock de 50 produits. Les recherches par culture/intervention ou matière active, la reconnaissance photo, l’ajout multiple, les exports, les filtres avancés et les alertes sont protégés par les droits Premium centralisés. Cette correction ne modifie ni les quotas, ni le compteur, ni les données E-PHY, ni les textes légaux.

## Achats intégrés et restauration

- La restauration automatique d’un abonnement au démarrage est silencieuse : aucune alerte « Abonnement activé ».
- La confirmation d’activation est réservée à un nouvel achat du produit demandé depuis l’écran Premium, avec une transaction récente correspondant à cette demande. Une transaction historique ou de renouvellement ne doit pas déclencher cette confirmation.
- Les notifications répétées d’une transaction sont dédupliquées par son identifiant. Les transactions distinctes restent traitées individuellement.
- La finalisation réussie d’une transaction n’est effectuée qu’une fois dans la session. Des notifications simultanées partagent le traitement en cours. Si la finalisation échoue, une notification ultérieure peut la retenter : une erreur ne doit pas bloquer définitivement la transaction.
- Une seule alerte IAP peut être ouverte à la fois. La fermeture réautorise une future alerte pertinente.
- La restauration manuelle conserve son message unique de résultat. Elle ne crée pas une demande de nouvel achat.
- La mise à jour locale du statut Premium et sa propagation à AppProvider/device.sync sont conservées. Les abonnements sans transaction identifiable ne sont pas acquittés arbitrairement.
- La déconnexion du provider doit retirer ses écouteurs, y compris si l’initialisation native était encore en cours.
- Un ancien chargement du cache ou résultat de restauration ne peut pas écraser un statut Premium plus récent ; cette protection s’applique aussi après une sauvegarde locale asynchrone.
- Une annulation d’achat reconnue par expo-iap, y compris le code `user-cancelled`, remet l’intention et l’état d’achat en attente à zéro sans afficher d’erreur.

## Livraison de ce correctif

Conserver la version applicative 1.4.1 et le SDK Expo 54. Valider TypeScript et les tests ciblés. Aucun build natif, aucune soumission store et aucune écriture de test dans la base de production. La validation finale des événements StoreKit reste à effectuer sur TestFlight après synchronisation des fichiers dans le dépôt Windows et nouveau build.
